"""The prediction center's store: calls lock when their slot starts, results are saved once the slot is over and
never change, hits are worked out on the server, and only optlab's own page can write."""
import json
from datetime import datetime

import pytest
from fastapi.testclient import TestClient

from optlab import predictions as pred
from optlab.api import create_app

NY = pred.NY


class Clock:
    def __init__(self, *a):
        self.t = datetime(*a, tzinfo=NY)

    def __call__(self):
        return self.t


def test_slot_bounds():
    s, e = pred.bounds("W:2026-11-30")
    assert (s.isoformat(), e.isoformat()) == ("2026-11-30T09:30:00-05:00", "2026-12-04T16:00:00-05:00")
    s, e = pred.bounds("H:2026-12-01T15:30")
    assert (s.hour, s.minute, e.hour, e.minute) == (15, 30, 16, 0)
    s, e = pred.bounds("T:2026-12-01T10:40")
    assert (e.hour, e.minute) == (10, 50)
    for bad in ["W:2026-12-01", "D:2026-11-29", "H:2026-12-01T10:00", "T:2026-12-01T10:45", "T:2026-12-01T16:00", "X:1", ""]:
        with pytest.raises(pred.SlotError):
            pred.bounds(bad)


def test_calls_lock_at_the_start_and_results_are_final(tmp_path):
    clock = Clock(2026, 12, 1, 10, 0)
    st = pred.Store(tmp_path / "p.json", now=clock)
    st.set_call("spy", "T:2026-12-01T10:40", "breakout", "above VWAP")
    st.set_call("SPY", "T:2026-12-01T10:40", "chop")
    entry = st.all()["tickers"]["SPY"]["T:2026-12-01T10:40"]
    assert entry["call"] == "chop" and entry["history"][0]["call"] == "breakout"
    with pytest.raises(pred.SlotError, match="isn't one of"):
        st.set_call("SPY", "T:2026-12-01T10:50", "moon")
    with pytest.raises(pred.SlotError, match="has started"):
        st.set_call("SPY", "D:2026-12-01", "chop")
    with pytest.raises(pred.SlotError, match="isn't over"):
        st.set_result("SPY", "T:2026-12-01T10:40", {"outcome": ["chop"]})
    clock.t = datetime(2026, 12, 1, 10, 45, tzinfo=NY)
    with pytest.raises(pred.SlotError, match="has started"):
        st.set_call("SPY", "T:2026-12-01T10:40", "breakout")
    clock.t = datetime(2026, 12, 1, 10, 50, tzinfo=NY)
    # the page says hit: false and slips in an extra field; the server decides the hit and drops the rest
    e = st.set_result("SPY", "T:2026-12-01T10:40", {"outcome": ["chop", "nonsense"], "hit": False, "chance": 0.41,
                                                    "optlab": {"call": "breakout", "p": 0.2, "hit": True}, "evil": 1})
    r = e["result"]
    assert r["outcome"] == ["chop"] and r["hit"] is True and r["optlab"]["hit"] is False and "evil" not in r
    st.set_result("SPY", "T:2026-12-01T10:40", {"outcome": ["breakout"]})
    assert st.all()["tickers"]["SPY"]["T:2026-12-01T10:40"]["result"]["outcome"] == ["chop"], "the first result stands"
    # saved to disk, and read back by a new store
    assert json.loads((tmp_path / "p.json").read_text())["tickers"]["SPY"]["T:2026-12-01T10:40"]["result"]["hit"] is True
    assert pred.Store(tmp_path / "p.json", now=clock).all() == st.all()


def test_clearing_and_a_broken_file(tmp_path):
    clock = Clock(2026, 11, 29, 12, 0)
    st = pred.Store(tmp_path / "p.json", now=clock)
    st.set_call("IWM", "W:2026-11-30", "bounce")
    st.set_call("IWM", "W:2026-11-30", None)
    assert st.all() == {"tickers": {}, "drawings": {}}
    (tmp_path / "bad.json").write_text("{not json")
    fresh = pred.Store(tmp_path / "bad.json", now=clock)
    assert fresh.all() == {"tickers": {}, "drawings": {}} and (tmp_path / "bad.unreadable.json").exists()


def test_routes_and_the_write_guard(tmp_path):
    app = create_app(fetch_chain=lambda s: {}, fetch_bars=lambda s, tf="1d": [], predictions_path=tmp_path / "p.json")
    c = TestClient(app, base_url="http://localhost")
    slot = "W:2030-01-07"
    ok = {"x-optlab": "1"}
    assert c.put(f"/api/predictions/SPY/{slot}", json={"call": "chop"}).status_code == 403, "no header: refused"
    assert c.put(f"/api/predictions/SPY/{slot}", json={"call": "chop"},
                 headers={**ok, "origin": "https://evil.example"}).status_code == 403, "another site: refused"
    r = c.put(f"/api/predictions/SPY/{slot}", json={"call": "chop", "note": "range"}, headers={**ok, "origin": "http://localhost"})
    assert r.status_code == 200 and r.json()["entry"]["call"] == "chop"
    assert c.get("/api/predictions").json()["tickers"]["SPY"][slot]["note"] == "range"
    r = c.put("/api/predictions/SPY/D:2020-01-02", json={"call": "chop"}, headers=ok)
    assert r.status_code == 409 and "started" in r.json()["error"]
    assert c.put(f"/api/predictions/SPY/{slot}/result", json={"outcome": ["chop"]}, headers=ok).status_code == 409


def test_batches_cascade_and_precedence(tmp_path):
    st = pred.Store(tmp_path / "p.json", now=Clock(2026, 12, 1, 10, 0))
    out = st.apply("SPY", [
        {"slot": "T:2026-12-01T11:00", "call": "breakout"},
        {"slot": "H:2026-12-01T10:30", "call": "breakout", "auto": True},
        {"slot": "D:2026-12-01", "call": "breakout", "auto": True},       # already started: refused, the rest stand
        {"slot": "W:2026-12-07", "call": "chop", "over": True},
        {"slot": "T:2026-12-01T11:10", "call": "chop", "over": True},     # a 10-minute slot has nothing under it
    ])
    assert set(out["entries"]) == {"T:2026-12-01T11:00", "H:2026-12-01T10:30", "W:2026-12-07", "T:2026-12-01T11:10"}
    assert "started" in out["errors"]["D:2026-12-01"]
    saved = st.all()["tickers"]["SPY"]
    assert saved["H:2026-12-01T10:30"]["auto"] is True and saved["W:2026-12-07"]["over"] is True
    assert saved["T:2026-12-01T11:10"]["over"] is False
    st.apply("SPY", [{"slot": "T:2026-12-01T11:00", "call": None}])
    assert "T:2026-12-01T11:00" not in st.all()["tickers"]["SPY"]
    with pytest.raises(pred.SlotError):
        st.apply("SPY", "nope")


def test_drawings_keep_their_past(tmp_path):
    clock = Clock(2026, 12, 1, 12, 0)                  # Tuesday 12:00: week time 390 + 150 = 540
    st = pred.Store(tmp_path / "p.json", now=clock)
    clock.t = datetime(2026, 11, 29, 12, 0, tzinfo=NY)  # Sunday: the whole week is ahead
    st.set_drawing("spy", "W:2026-11-30", [[0, 100], [300, 101], [600, 99], [900, 104]])
    clock.t = datetime(2026, 12, 1, 12, 0, tzinfo=NY)
    # a redraw from the start: the part before 540 stays, the rest is replaced; junk and backward points are dropped
    d = st.set_drawing("SPY", "W:2026-11-30", [[0, 50], [560, 98], [550, 97], [700, 96], [800, "x"], [2000, 1]])
    assert d["points"] == [[0, 100], [300, 101], [560, 98], [700, 96]]
    assert st.all()["drawings"]["SPY"]["W:2026-11-30"]["points"] == d["points"]
    assert st.set_drawing("SPY", "W:2026-11-30", []) == {"points": [[0, 100], [300, 101]], "at": d["at"]}, "erasing ahead keeps the past"
    with pytest.raises(pred.SlotError, match="over"):
        st.set_drawing("SPY", "W:2026-11-23", [[0, 1], [10, 2]])
    with pytest.raises(pred.SlotError):
        st.set_drawing("SPY", "D:2026-12-01", [])
    assert pred._week_minutes(datetime(2026, 11, 30, 9, 30, tzinfo=NY), datetime(2026, 12, 2, 20, 0, tzinfo=NY)) == 1170
    e = st.apply("SPY", [{"slot": "D:2026-12-03", "call": "breakout", "drawn": True}])
    assert e["entries"]["D:2026-12-03"]["drawn"] is True
