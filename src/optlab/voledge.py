"""Are options cheap or expensive? Two readings, saved and graded the way the signal scorecard is.

IV vs RV (options priced against how much the stock actually moves)
    IV: CBOE's 30-day implied volatility, or the at-the-money IV of the expiration nearest 30 days (Tastytrade).
    RV: realised volatility of the last 20 (and 60) finished sessions, as a yearly rate, like IV.
    CHEAP when IV < 1.0 × RV20, PRICEY when IV > 1.4 × RV20 (IV is usually a little above RV), else NORMAL.
    Saved once per ticker per session (the first reading after 09:45). Graded 5 sessions later: did the stock move more
    than the options priced? The priced move for 5 sessions is what an at-the-money straddle would cost,
    about 0.8 × price × IV × sqrt(5 / 252). A bigger move means the options were cheap, a smaller one pricey.
    Readings with earnings inside the 5 sessions are kept apart: IV is high before a report for a reason.

The earnings move (priced against past reports)
    Priced: the at-the-money straddle (call + put, at the mid) of the first expiration after the report, over the price.
    Past: the stock's reaction to its last reports (Nasdaq gives 4 dates): the bigger of the report day's and the next
    day's close-to-close move, since past reports don't say whether they came before the open or after the close.
    RICH when priced ≥ 1.25 × the past average, CHEAP when ≤ 0.8 ×, else NORMAL.
    Saved before the report (updated until it starts: 09:30 on the day, or 16:00 for one after the close) and graded
    once the reaction is in: did the stock move more than priced?
The baseline in both is every reading together: options are usually priced a little high, so a reading is worth
something only if its group does better than all of them.
"""
from __future__ import annotations

import json
import math
import os
import tempfile
import threading
from datetime import date, datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from .market import MarketError, clean_symbol

NY = ZoneInfo("America/New_York")
CHEAP, PRICEY = 1.0, 1.4                  # IV / RV20
RICH, LOW = 1.25, 0.8                     # priced earnings move / past average
DAYS = 5                                  # sessions an IV vs RV reading is graded over
STRADDLE = math.sqrt(2 / math.pi)         # an at-the-money straddle costs about 0.8 × the 1-sigma move
MAX_RECORDS = 5000


def realized(bars: list[dict], n: int) -> float | None:
    """Yearly realised volatility of the last n close-to-close moves (bars oldest first, finished sessions only)."""
    if len(bars) < n + 1:
        return None
    c = [b["c"] for b in bars[-(n + 1):]]
    r = [math.log(b / a) for a, b in zip(c, c[1:]) if a > 0 and b > 0]
    if len(r) < 2:
        return None
    m = sum(r) / len(r)
    return math.sqrt(sum((x - m) ** 2 for x in r) / (len(r) - 1) * 252)


def atm(exp: dict, price: float) -> dict | None:
    """The at-the-money strike of one expiration: {strike, iv, straddle} (straddle None without both mids)."""
    calls = {r["strike"]: r for r in exp.get("calls") or []}
    puts = {r["strike"]: r for r in exp.get("puts") or []}
    both = sorted(set(calls) & set(puts), key=lambda k: abs(k - price))
    if not both:
        return None
    k = both[0]
    c, p = calls[k], puts[k]
    ivs = [x["iv"] for x in (c, p) if x.get("iv")]
    mids = [x.get("mid") for x in (c, p)]
    return {"strike": k, "iv": sum(ivs) / len(ivs) if ivs else None,
            "straddle": round(mids[0] + mids[1], 4) if all(m and m > 0 for m in mids) else None}


def reaction(daily: list[dict], day: str) -> dict | None:
    """The stock's move on a report: the bigger of the report day's and the next day's close-to-close moves, in %.
    None when either day isn't in the bars (yet)."""
    idx = {b["d"]: i for i, b in enumerate(daily)}
    i = idx.get(day)
    if i is None or i < 1 or i + 1 >= len(daily):
        return None
    a = 100 * (daily[i]["c"] / daily[i - 1]["c"] - 1)
    b = 100 * (daily[i + 1]["c"] / daily[i]["c"] - 1)
    return {"date": day, "move": round(a if abs(a) >= abs(b) else b, 2), "day": "report day" if abs(a) >= abs(b) else "next day"}


def ivrv_word(ratio: float | None) -> str | None:
    if ratio is None:
        return None
    return "cheap" if ratio < CHEAP else "pricey" if ratio > PRICEY else "normal"


def earn_word(implied: float | None, past_avg: float | None) -> str | None:
    if not implied or not past_avg:
        return None
    x = implied / past_avg
    return "rich" if x >= RICH else "cheap" if x <= LOW else "normal"


def finished(daily: list[dict], now: datetime) -> list[dict]:
    """Daily bars of sessions that are over (today's only after 16:00 New York)."""
    today = now.astimezone(NY).date().isoformat()
    over = now.astimezone(NY).hour * 60 + now.astimezone(NY).minute >= 960
    return [b for b in daily if b["d"] < today or (b["d"] == today and over)]


def report_starts(day: str, when: str) -> datetime:
    d = date.fromisoformat(day)
    hh, mm = (16, 0) if when == "amc" else (9, 30)
    return datetime(d.year, d.month, d.day, hh, mm, tzinfo=NY)


def read(sym: str, price: float, daily: list[dict], iv: float | None, iv_source: str, now: datetime,
         next_report: dict | None = None, earn_exp: dict | None = None, past_dates: list[str] | None = None) -> dict:
    """Both readings for one ticker. earn_exp: the expiration chain the earnings straddle comes from."""
    done = finished(daily, now)
    rv20, rv60 = realized(done, 20), realized(done, 60)
    ratio = round(iv / rv20, 2) if iv and rv20 else None
    out = {"symbol": sym, "price": price, "iv": iv, "iv_source": iv_source, "rv20": rv20, "rv60": rv60, "ratio": ratio,
           "word": ivrv_word(ratio), "days": DAYS,
           "expected": round(STRADDLE * price * iv * math.sqrt(DAYS / 252), 2) if iv else None,
           "moved": round(STRADDLE * price * rv20 * math.sqrt(DAYS / 252), 2) if rv20 else None, "earnings": None}
    if next_report:
        past = [r for r in (reaction(daily, d) for d in (past_dates or [])) if r]
        avg = round(sum(abs(r["move"]) for r in past) / len(past), 2) if past else None
        a = atm(earn_exp, price) if earn_exp else None
        implied = round(100 * a["straddle"] / price, 2) if a and a["straddle"] else None
        out["earnings"] = {**next_report, "expiration": earn_exp["date"] if earn_exp else None,
                           "straddle": a["straddle"] if a else None, "strike": a["strike"] if a else None,
                           "implied": implied, "past": past, "past_avg": avg,
                           "beat": sum(abs(r["move"]) > implied for r in past) if implied and past else None,
                           "word": earn_word(implied, avg)}
    return out


class Edges:
    """The saved readings and their grades: {"records": [...]}, oldest first."""

    def __init__(self, path: Path, now=None):
        self.path, self.now = path, now or (lambda: datetime.now(NY))
        self.lock = threading.Lock()
        self.data = {"records": []}
        try:
            loaded = json.loads(path.read_text())
            if isinstance(loaded, dict) and isinstance(loaded.get("records"), list):
                self.data = loaded
        except FileNotFoundError:
            pass
        except (OSError, ValueError):
            try:
                path.rename(path.with_suffix(".unreadable.json"))
            except OSError:
                pass

    def _save(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=self.path.parent, prefix=".edges-")
        with os.fdopen(fd, "w") as f:
            json.dump(self.data, f, separators=(",", ":"))
        os.replace(tmp, self.path)

    def _find(self, rid):
        return next((r for r in self.data["records"] if r["id"] == rid), None)

    def record(self, r: dict) -> list[str]:
        """Save what a reading (read()) can be graded on. Returns the ids saved or updated."""
        now = self.now().astimezone(NY)
        sym, day, saved = clean_symbol(r["symbol"]), now.date().isoformat(), []
        minute = now.hour * 60 + now.minute
        with self.lock:
            # IV vs RV: the first reading of a session, once the open has settled
            if r.get("word") and r.get("expected") and now.weekday() < 5 and 585 <= minute < 960:
                rid = f"ivrv|{sym}|{day}"
                if not self._find(rid):
                    e = r.get("earnings")
                    soon = bool(e and e.get("date") and e["date"] <= _sessions_ahead(day, DAYS))
                    self.data["records"].append({"id": rid, "kind": "ivrv", "sym": sym, "day": day, "t": now.isoformat(timespec="seconds"),
                        "price": r["price"], "iv": round(r["iv"], 4), "rv20": round(r["rv20"], 4), "ratio": r["ratio"], "word": r["word"],
                        "expected": r["expected"], "earnings_soon": soon})
                    saved.append(rid)
            # the earnings move: kept up to date until the report starts, never after
            e = r.get("earnings")
            if e and e.get("implied") and e.get("past_avg") and now < report_starts(e["date"], e.get("when", "unknown")):
                rid = f"earn|{sym}|{e['date']}"
                rec = {"id": rid, "kind": "earn", "sym": sym, "day": e["date"], "when": e.get("when", "unknown"),
                       "t": now.isoformat(timespec="seconds"), "price": r["price"], "implied": e["implied"], "past_avg": e["past_avg"],
                       "word": e["word"], "expiration": e.get("expiration")}
                old = self._find(rid)
                if old is None:
                    self.data["records"].append(rec)
                elif "result" not in old:
                    old.update(rec)
                saved.append(rid)
            if saved:
                self.data["records"] = self.data["records"][-MAX_RECORDS:]
                self._save()
        return saved

    def open(self) -> list[dict]:
        with self.lock:
            return [dict(r) for r in self.data["records"] if "result" not in r]

    def resolve(self, results: dict):
        if not results:
            return
        with self.lock:
            for r in self.data["records"]:
                if r["id"] in results and "result" not in r:
                    r["result"] = results[r["id"]]
            self._save()

    def summary(self, recent: int = 40) -> dict:
        with self.lock:
            recs = json.loads(json.dumps(self.data["records"]))

        def rows(kind, words, split=None):
            out = []
            for w in [*words, "all"]:
                rs = [r for r in recs if r["kind"] == kind and (w == "all" or r["word"] == w) and (split is None or split(r))]
                done = [r for r in rs if "result" in r]
                out.append({"word": w, "n": len(done), "open": len(rs) - len(done),
                            "more": sum(r["result"]["more"] for r in done),
                            "ratio": round(sum(r["result"]["ratio"] for r in done) / len(done), 2) if done else None})
            return out
        return {"ivrv": rows("ivrv", ["cheap", "normal", "pricey"], lambda r: not r.get("earnings_soon")),
                "ivrv_earnings": rows("ivrv", [], lambda r: r.get("earnings_soon"))[-1],
                "earn": rows("earn", ["cheap", "normal", "rich"]),
                "recent": recs[-recent:][::-1], "rules": {"cheap": CHEAP, "pricey": PRICEY, "rich": RICH, "low": LOW, "days": DAYS}}


def _sessions_ahead(day: str, n: int) -> str:
    d = date.fromisoformat(day)
    while n > 0:
        d = date.fromordinal(d.toordinal() + 1)
        if d.weekday() < 5:
            n -= 1
    return d.isoformat()


def grade_open(store: Edges, daily_for, now: datetime | None = None) -> int:
    """Grade every saved reading whose outcome is in. daily_for(sym) -> daily bars, or raises MarketError."""
    now = now or datetime.now(NY)
    by: dict[str, list] = {}
    for r in store.open():
        by.setdefault(r["sym"], []).append(r)
    results = {}
    for sym, rs in by.items():
        try:
            done = finished(daily_for(sym), now)
        except MarketError:
            continue
        idx = {b["d"]: i for i, b in enumerate(done)}
        for r in rs:
            if r["kind"] == "ivrv":
                i = idx.get(r["day"])
                if i is None or i + DAYS >= len(done):
                    continue
                move = abs(done[i + DAYS]["c"] - r["price"])
                results[r["id"]] = {"move": round(move, 2), "ratio": round(move / r["expected"], 2), "more": move > r["expected"],
                                    "close": done[i + DAYS]["c"], "on": done[i + DAYS]["d"]}
            else:
                x = reaction(done, r["day"])
                if x is None:
                    continue
                results[r["id"]] = {"move": x["move"], "ratio": round(abs(x["move"]) / r["implied"], 2),
                                    "more": abs(x["move"]) > r["implied"], "day": x["day"]}
    store.resolve(results)
    return len(results)


def default_path() -> Path:
    return Path(os.environ.get("OPTLAB_DATA_DIR", "~/.local/share/optlab")).expanduser() / "edges.json"
