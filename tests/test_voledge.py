"""Are options cheap or expensive: IV against realised volatility, the priced earnings move against past reports,
what's saved when, and how each is graded."""
import math
from datetime import date, datetime, timedelta

import pytest

from optlab import voledge as ve

NY = ve.NY


def days(n, start=date(2026, 9, 1), step=lambda i: 100.0):
    out, d, i = [], start, 0
    while len(out) < n:
        if d.weekday() < 5:
            c = step(i)
            out.append({"d": d.isoformat(), "o": c, "h": c, "l": c, "c": c, "v": 1})
            i += 1
        d += timedelta(days=1)
    return out


def test_realized_volatility():
    flat = days(30)
    assert ve.realized(flat, 20) == 0
    zig = days(30, step=lambda i: 100 * (1.01 if i % 2 else 1.0))       # ±1% a day
    assert ve.realized(zig, 20) == pytest.approx(0.01 * math.sqrt(252), rel=0.05)
    assert ve.realized(flat[:5], 20) is None


def test_atm_and_straddle():
    exp = {"date": "2026-12-18", "calls": [{"strike": 95, "iv": 0.3, "mid": 6}, {"strike": 100, "iv": 0.28, "mid": 3.1}],
           "puts": [{"strike": 100, "iv": 0.32, "mid": 2.9}, {"strike": 105, "iv": 0.3, "mid": 6}]}
    a = ve.atm(exp, 101)
    assert a["strike"] == 100 and a["iv"] == pytest.approx(0.30) and a["straddle"] == 6.0


def test_reaction_takes_the_bigger_day():
    b = days(10)
    b[5]["c"], b[6]["c"] = 102.0, 94.86      # +2% on the report day, -7% the next
    r = ve.reaction(b, b[5]["d"])
    assert r["move"] == pytest.approx(-7.0, abs=0.01) and r["day"] == "next day"
    assert ve.reaction(b, b[-1]["d"]) is None                     # the next day isn't in yet


def test_words():
    assert [ve.ivrv_word(x) for x in (0.9, 1.2, 1.5)] == ["cheap", "normal", "pricey"]
    assert [ve.earn_word(*x) for x in ((6, 4), (4, 4), (3, 4))] == ["rich", "normal", "cheap"]


def reading(**kw):
    now = kw.pop("now", datetime(2026, 12, 1, 10, 30, tzinfo=NY))
    daily = days(80, start=date(2026, 8, 1), step=lambda i: 100 * (1.01 if i % 2 else 1.0))
    exp = {"date": "2026-12-04", "calls": [{"strike": 100, "iv": 0.4, "mid": 5}], "puts": [{"strike": 100, "iv": 0.4, "mid": 5}]}
    return ve.read("XYZ", 100.0, daily, 0.32, "30-day IV", now, kw.get("report"), exp if kw.get("report") else None,
                   kw.get("past", []))


def test_read_and_record_rules(tmp_path):
    r = reading(report={"date": "2026-12-03", "when": "amc"}, past=[])
    assert r["word"] == "pricey" and r["ratio"] == pytest.approx(0.32 / r["rv20"], abs=0.01)
    assert r["expected"] == pytest.approx(0.798 * 100 * 0.32 * math.sqrt(5 / 252), abs=0.02)
    assert r["earnings"]["implied"] == 10.0 and r["earnings"]["word"] is None      # no past reports: no verdict
    clock = [datetime(2026, 12, 1, 9, 35, tzinfo=NY)]
    s = ve.Edges(tmp_path / "e.json", now=lambda: clock[0])
    assert s.record(r) == []                                            # before 09:45: not saved
    clock[0] = datetime(2026, 12, 1, 10, 0, tzinfo=NY)
    assert s.record(r) == ["ivrv|XYZ|2026-12-01"]
    assert s.record(r) == []                                            # once a session
    assert s.open()[0]["earnings_soon"] is True


def test_earnings_reading_locks_when_the_report_starts(tmp_path):
    b = days(80, start=date(2026, 8, 1))
    past = [b[40]["d"]]
    b[40]["c"] = 104.0                                                  # a 4% reaction last time
    r = ve.read("XYZ", 100.0, b, 0.3, "30-day IV", datetime(2026, 12, 2, 11, 0, tzinfo=NY), {"date": "2026-12-03", "when": "amc"},
                {"date": "2026-12-04", "calls": [{"strike": 100, "iv": 0.5, "mid": 3.5}], "puts": [{"strike": 100, "iv": 0.5, "mid": 3.5}]}, past)
    e = r["earnings"]
    assert e["implied"] == 7.0 and e["past_avg"] == 4.0 and e["word"] == "rich" and e["beat"] == 0
    clock = [datetime(2026, 12, 2, 11, 0, tzinfo=NY)]
    s = ve.Edges(tmp_path / "e.json", now=lambda: clock[0])
    assert "earn|XYZ|2026-12-03" in s.record(r)
    clock[0] = datetime(2026, 12, 3, 16, 5, tzinfo=NY)                  # after the close on report day: locked
    assert "earn|XYZ|2026-12-03" not in s.record(r)


def test_grading(tmp_path):
    clock = datetime(2026, 12, 1, 10, 0, tzinfo=NY)
    s = ve.Edges(tmp_path / "e.json", now=lambda: clock)
    s.data["records"] = [
        {"id": "ivrv|XYZ|2026-12-01", "kind": "ivrv", "sym": "XYZ", "day": "2026-12-01", "price": 100.0, "expected": 3.0,
         "word": "cheap", "earnings_soon": False},
        {"id": "earn|XYZ|2026-12-03", "kind": "earn", "sym": "XYZ", "day": "2026-12-03", "price": 100.0, "implied": 5.0,
         "past_avg": 4.0, "word": "rich"},
    ]
    b = days(12, start=date(2026, 11, 30))                              # Nov 30 .. Dec 15
    for x in b:
        if x["d"] >= "2026-12-04":
            x["c"] = 106.0                                              # +6% the day after the report, and stays
    assert ve.grade_open(s, lambda sym: b, now=datetime(2026, 12, 8, 17, 0, tzinfo=NY)) == 2
    g = {r["id"]: r["result"] for r in s.data["records"]}
    assert g["ivrv|XYZ|2026-12-01"]["more"] is True and g["ivrv|XYZ|2026-12-01"]["ratio"] == 2.0     # moved $6, priced $3
    assert g["earn|XYZ|2026-12-03"]["more"] is True and g["earn|XYZ|2026-12-03"]["day"] == "next day"
    rows = {r["word"]: r for r in s.summary()["ivrv"]}
    assert rows["cheap"]["n"] == 1 and rows["cheap"]["more"] == 1 and rows["all"]["n"] == 1


def test_not_graded_before_the_sessions_are_over(tmp_path):
    s = ve.Edges(tmp_path / "e.json")
    s.data["records"] = [{"id": "ivrv|XYZ|2026-12-01", "kind": "ivrv", "sym": "XYZ", "day": "2026-12-01", "price": 100.0,
                          "expected": 3.0, "word": "cheap", "earnings_soon": False}]
    b = days(12, start=date(2026, 11, 30))
    assert ve.grade_open(s, lambda sym: b, now=datetime(2026, 12, 8, 15, 0, tzinfo=NY)) == 0     # Dec 8 still trading
