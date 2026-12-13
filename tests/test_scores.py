"""The signal scorecard: signals are saved only as they happen, graded one ATR each way on finer bars, and summed up."""
from datetime import datetime

import pytest
from fastapi.testclient import TestClient

from optlab import market
from optlab import scores as sc
from optlab.api import create_app

NY = sc.NY
T0 = datetime(2026, 12, 1, 10, 0, tzinfo=NY)          # a Tuesday, 10:00 New York
MS = int(T0.timestamp() * 1000)


def mins(start_min, closes, spread=0.2):
    """1-minute bars from 09:30 + start_min, one per close, high/low `spread` either side."""
    out = []
    for i, c in enumerate(closes):
        m = 570 + start_min + i
        out.append({"d": f"2026-12-01T{m // 60:02d}:{m % 60:02d}", "o": c, "h": c + spread, "l": c - spread, "c": c, "v": 1})
    return out


def sig(**kw):
    return {"t": MS, "sym": "SPY", "tf": "5m", "key": "vwap", "word": "GREEN", "dir": 1, "entry": 100.0, "atr": 1.0,
            "context": {"row": {"vwap": 0.4}}, **kw}


def stored(**kw):
    return {"id": "x", **sig(**kw)}


def test_target_first():
    bars = mins(0, [100] * 30 + [100.3, 100.6, 100.9, 100.5])       # 10:00 bar is the first one after the signal
    r = sc.grade(stored(), bars)
    assert r["outcome"] == "target" and r["r"] == 1 and r["first"] == "up" and r["bars"] == 3
    assert r["mfe"] == pytest.approx(1.1) and r["mae"] == 0
    assert sc.grade(stored(dir=-1), bars)["outcome"] == "stop"


def test_bars_before_the_signal_dont_count():
    bars = mins(0, [98] * 30 + [100] * 120)       # far below before 10:00, flat after
    r = sc.grade(stored(), bars)
    assert r["outcome"] == "timeout" and r["r"] == 0 and r["bars"] == 100     # 20 five-minute bars = 100 one-minute bars


def test_both_in_one_bar_is_a_stop():
    bars = mins(0, [100] * 30 + [100]) ; bars[-1].update(h=101.5, l=98.5)
    r = sc.grade(stored(), bars)
    assert r["outcome"] == "stop" and r["first"] == "both"


def test_open_until_the_horizon_and_lost_when_data_is_gone():
    assert sc.grade(stored(), mins(0, [100] * 60)) is None                    # 30 bars after: still open
    late = mins(40, [100] * 200)                                              # bars start after the signal
    assert sc.grade(stored(), late)["outcome"] == "lost"


def test_no_call_still_records_which_way_it_went():
    r = sc.grade(stored(dir=0), mins(0, [100] * 30 + [99.0]))
    assert r["outcome"] is None and r["first"] == "down"


def test_store_rules(tmp_path):
    now = [T0.timestamp()]
    s = sc.Scores(tmp_path / "s.json", now=lambda: now[0])
    out = s.add([sig(), sig(), sig(t=MS - 3600_000), sig(atr=0), sig(tf="2h"), sig(key="Bad Key"), sig(dir=2)])
    assert out["added"] == 1 and len(out["errors"]) == 5                    # repeat skipped, back-dated refused
    assert s.add([sig()])["added"] == 0
    assert sc.Scores(tmp_path / "s.json").open()[0]["id"] == "SPY|5m|vwap|1|" + str(MS // 60000)
    with pytest.raises(market.MarketError):
        s.add([sig()] * 51)


def test_grade_open_and_summary(tmp_path):
    s = sc.Scores(tmp_path / "s.json", now=lambda: T0.timestamp())
    s.add([sig(), sig(key="ema9", dir=-1), sig(key="level", dir=0, tf="1h")])
    up = mins(0, [100] * 30 + [101.5])
    asked = []
    n = sc.grade_open(s, lambda sym, tf: (asked.append(tf), up)[1])
    assert n == 3 and sorted(asked) == ["1m", "5m"]                          # one download per ticker and grading timeframe
    rows = {(r["key"], r["tf"]): r for r in s.summary()["rows"]}
    assert rows[("vwap", "5m")]["target"] == 1 and rows[("vwap", "all")]["n"] == 1
    assert rows[("ema9", "5m")]["stop"] == 1 and rows[("ema9", "5m")]["avg_r"] == -1
    assert rows[("level", "1h")]["n"] == 0 and rows[("level", "1h")]["nocall"] == 1 and rows[("level", "1h")]["up_first"] == 1
    assert sc.grade_open(s, lambda sym, tf: up) == 0                         # graded once


def test_routes(tmp_path, monkeypatch):
    monkeypatch.setattr(sc.time, "time", lambda: T0.timestamp())
    app = create_app(fetch_chain=lambda s: {}, fetch_bars=lambda s, tf="1d": mins(0, [100] * 30 + [101.5]),
                     scores_path=tmp_path / "s.json")
    c = TestClient(app, base_url="http://127.0.0.1:8600")
    assert c.put("/api/scores/signals", json={"signals": [sig()]}).status_code == 403     # only optlab's own page
    r = c.put("/api/scores/signals", json={"signals": [sig()]}, headers={"x-optlab": "1"})
    assert r.json()["added"] == 1
    assert app.state.grade_scores() == 1
    body = c.get("/api/scores").json()
    assert body["total"] == 1 and body["recent"][0]["result"]["outcome"] == "target"


def test_falls_back_to_the_signals_own_bars(tmp_path):
    s = sc.Scores(tmp_path / "s.json", now=lambda: T0.timestamp())
    s.add([sig()])
    five = [{"d": f"2026-12-01T{(570 + 5 * i) // 60:02d}:{(570 + 5 * i) % 60:02d}", "o": 100, "h": 100.2, "l": 99.8,
             "c": 100, "v": 1} for i in range(12)] + [{"d": "2026-12-01T10:30", "o": 100, "h": 101.2, "l": 99.9, "c": 101, "v": 1}]
    got = sc.grade_open(s, lambda sym, tf: mins(60, [100] * 10) if tf == "1m" else five)   # 1-minute bars start too late
    assert got == 1 and s.summary()["recent"][0]["result"]["outcome"] == "target"


def test_random_entries_are_graded_beside_each_signal(tmp_path):
    s = sc.Scores(tmp_path / "s.json", now=lambda: T0.timestamp())
    s.add([sig()])
    wave = [100 + 2 * ((i // 15) % 2) - 1 for i in range(400)]      # steps of ±2 every 15 minutes: every entry resolves
    bars = mins(0, [100] * 30 + [101.5] + wave)
    sc.grade_open(s, lambda sym, tf: bars)
    c = s.summary()["recent"][0]["result"]["control"]
    assert c["target"] + c["stop"] + c["timeout"] == sc.CONTROLS
    assert sc.controls(s.open() or s.summary()["recent"][0], bars) == c              # the same draws every time
    row = {(r["key"], r["tf"]): r for r in s.summary()["rows"]}[("vwap", "5m")]
    assert row["random"]["target"] == c["target"]
