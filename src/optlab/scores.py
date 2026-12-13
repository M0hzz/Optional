"""The signal scorecard: every signal optlab makes, saved with the market around it, then graded automatically.

One JSON file (OPTLAB_DATA_DIR, default ~/.local/share/optlab/scores.json): {"signals": [signal, ...]}, oldest first,
the newest MAX_SIGNALS kept. A signal:
    {"id", "t" (epoch ms), "sym", "tf", "key" (vwap, ema9, level, ...), "word", "dir" (+1 up, -1 down, 0 no call),
     "entry" (the price then), "atr" (on the signal's timeframe), "context" {...}, "result" {...} or absent}

The grade, the same for every signal so they compare fairly:
  * target one ATR in the signal's direction, stop one ATR against it, both from the entry price;
  * watched on finer bars (GRADE) from the first bar that starts after the signal, for HORIZON bars of the signal's
    own timeframe (on its own bars when the finer ones no longer reach back that far);
  * a bar that reaches both counts as the stop (we can't tell which came first, so assume the worse);
  * nothing reached by the end: a timeout, scored by where price ended, in ATRs, between -1 and +1.
  result: {"outcome": target | stop | timeout | lost, "r", "mfe", "mae" (best and worst move, in ATRs), "bars",
           "first": up | down | both | none (which side of the bracket price reached first, whatever the signal said:
           the same moments' long-only score, to compare against),
           "control": {"target", "stop", "timeout", "r"} (CONTROLS random entries on the same ticker and bars, graded
           the same way: the baseline a signal must beat; random lands a little under 50% because a bar that reaches
           both counts as the stop)}
The server enforces honesty the same way predictions.py does: a signal is accepted only within a few minutes of
when it says it happened, so nothing can be back-dated once its outcome is known.
"""
from __future__ import annotations

import json
import math
import os
import random
import re
import tempfile
import threading
import time
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from .market import MarketError, clean_symbol

NY = ZoneInfo("America/New_York")
MAX_SIGNALS, MAX_BATCH, MAX_CONTEXT = 5000, 50, 2000
HORIZON = 20
TF_MIN = {"1m": 1, "5m": 5, "15m": 15, "30m": 30, "1h": 60, "1d": 390, "1w": 1950}
# signal timeframe -> (bars it is graded on, how many of those make one bar of the signal's timeframe)
GRADE = {"1m": ("1m", 1), "5m": ("1m", 5), "15m": ("5m", 3), "30m": ("5m", 6), "1h": ("5m", 12),
         "1d": ("1h", 7), "1w": ("1d", 5)}
KEY_RE = re.compile(r"^[a-z0-9_]{1,24}$")
EARLY_MS, LATE_MS = 15 * 60_000, 60_000          # how old (or how far ahead) a signal's time may be when it arrives


class ScoreError(MarketError):
    """A signal the store won't take."""


def bar_start(d: str) -> datetime:
    """A bar's start, New York time ("2026-12-01T09:35" intraday, "2026-12-01" for a day: 09:30 that day)."""
    if "T" in d:
        return datetime.strptime(d, "%Y-%m-%dT%H:%M").replace(tzinfo=NY)
    return datetime.strptime(d, "%Y-%m-%d").replace(hour=9, minute=30, tzinfo=NY)


def grade(sig: dict, bars: list[dict], per: int | None = None) -> dict | None:
    """The result for one signal from bars on its grading timeframe (oldest first), or None while it's still open.
    per: how many of these bars make one of the signal's (GRADE's figure unless given)."""
    when = datetime.fromtimestamp(sig["t"] / 1000, NY)
    entry, atr, d = sig["entry"], sig["atr"], sig["dir"]
    if not bars or bar_start(bars[0]["d"]) > when:
        return {"outcome": "lost", "r": None, "mfe": None, "mae": None, "bars": 0, "first": "none"}   # data no longer covers it
    after = [b for b in bars if bar_start(b["d"]) >= when]
    n = HORIZON * (per or GRADE[sig["tf"]][1])
    up_at, dn_at = entry + atr, entry - atr
    first, best, worst = "none", 0.0, 0.0
    for i, b in enumerate(after[:n]):
        up, dn = b["h"] >= up_at, b["l"] <= dn_at
        hi, lo = (b["h"] - entry) / atr, (b["l"] - entry) / atr
        fav, adv = (hi, lo) if d >= 0 else (-lo, -hi)
        best, worst = max(best, fav), min(worst, adv)
        if up or dn:
            first = "both" if up and dn else "up" if up else "down"
            if d == 0:
                outcome, r = None, None
            elif first == "both" or (first == "up") != (d > 0):
                outcome, r = "stop", -1.0
            else:
                outcome, r = "target", 1.0
            return {"outcome": outcome, "r": r, "mfe": round(best, 2), "mae": round(worst, 2), "bars": i + 1, "first": first}
    if len(after) < n:
        return None
    end = (after[n - 1]["c"] - entry) / atr
    r = max(-1.0, min(1.0, end * d)) if d else None
    return {"outcome": "timeout" if d else None, "r": None if r is None else round(r, 2), "mfe": round(best, 2),
            "mae": round(worst, 2), "bars": n, "first": "none"}


CONTROLS = 10          # random entries graded beside each signal


def controls(sig: dict, bars: list[dict], per: int | None = None, k: int = CONTROLS) -> dict | None:
    """The random-entry baseline for one signal: k entries at random bars of the same ticker and grading bars, in a
    random direction, graded by the same rule (ATR scaled to each entry's price). The same signal always gets the
    same draws. {"target", "stop", "timeout", "r" (sum)} or None when the bars are too short."""
    n = HORIZON * (per or GRADE[sig["tf"]][1])
    if len(bars) < n + 2:
        return None
    rng = random.Random(sig["id"])
    out = {"target": 0, "stop": 0, "timeout": 0, "r": 0.0}
    for _ in range(k):
        i = rng.randrange(0, len(bars) - n - 1)
        d, entry = rng.choice((1, -1)), bars[i]["c"]
        a = sig["atr"] * entry / sig["entry"]
        res, r = "timeout", None
        for b in bars[i + 1:i + 1 + n]:
            up, dn = b["h"] >= entry + a, b["l"] <= entry - a
            if up or dn:
                res = "stop" if (up and dn) or (up != (d > 0)) else "target"
                r = 1.0 if res == "target" else -1.0
                break
        if r is None:
            r = max(-1.0, min(1.0, (bars[i + n]["c"] - entry) / a * d))
        out[res] += 1
        out["r"] += r
    out["r"] = round(out["r"], 2)
    return out


def _num(x) -> float | None:
    return float(x) if isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x) else None


class Scores:
    def __init__(self, path: Path, now=None):
        self.path, self.now = path, now or (lambda: time.time())
        self.lock = threading.Lock()
        self.data = {"signals": []}
        try:
            loaded = json.loads(path.read_text())
            if isinstance(loaded, dict) and isinstance(loaded.get("signals"), list):
                self.data = loaded
        except FileNotFoundError:
            pass
        except (OSError, ValueError):
            try:
                path.rename(path.with_suffix(".unreadable.json"))
            except OSError:
                pass
        self.ids = {s["id"] for s in self.data["signals"]}

    def _save(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=self.path.parent, prefix=".scores-")
        with os.fdopen(fd, "w") as f:
            json.dump(self.data, f, separators=(",", ":"))
        os.replace(tmp, self.path)

    def _clean(self, s) -> dict:
        if not isinstance(s, dict):
            raise ScoreError("A signal must be an object.")
        sym = clean_symbol(str(s.get("sym", "")))
        tf, key = s.get("tf"), s.get("key")
        if tf not in TF_MIN:
            raise ScoreError("Unknown timeframe.")
        if not isinstance(key, str) or not KEY_RE.match(key):
            raise ScoreError("Unknown signal.")
        t, entry, atr = _num(s.get("t")), _num(s.get("entry")), _num(s.get("atr"))
        now = self.now() * 1000
        if t is None or not now - EARLY_MS <= t <= now + LATE_MS:
            raise ScoreError("A signal is saved only when it happens.")
        if entry is None or entry <= 0 or atr is None or not 0 < atr < entry:
            raise ScoreError("A signal needs its price and ATR.")
        d = s.get("dir")
        if d not in (-1, 0, 1) or isinstance(d, bool):
            raise ScoreError("Direction must be -1, 0 or 1.")
        ctx = s.get("context") if isinstance(s.get("context"), dict) else {}
        if len(json.dumps(ctx)) > MAX_CONTEXT:
            ctx = {}
        word = str(s.get("word", ""))[:60]
        t = int(t)
        return {"id": f"{sym}|{tf}|{key}|{d}|{t // 60000}", "t": t, "sym": sym, "tf": tf, "key": key, "word": word,
                "dir": d, "entry": round(entry, 4), "atr": round(atr, 4), "context": ctx}

    def add(self, signals: list) -> dict:
        """Save new signals: {"added": n, "errors": [why, ...]}. A repeat of one already saved is skipped."""
        if not isinstance(signals, list) or len(signals) > MAX_BATCH:
            raise ScoreError(f"Send up to {MAX_BATCH} signals at a time.")
        added, errors = 0, []
        with self.lock:
            for s in signals:
                try:
                    c = self._clean(s)
                except MarketError as exc:
                    errors.append(str(exc))
                    continue
                if c["id"] in self.ids:
                    continue
                self.data["signals"].append(c)
                self.ids.add(c["id"])
                added += 1
            if added:
                drop = self.data["signals"][:-MAX_SIGNALS]
                self.data["signals"] = self.data["signals"][-MAX_SIGNALS:]
                self.ids -= {s["id"] for s in drop}
                self._save()
        return {"added": added, "errors": errors}

    def open(self) -> list[dict]:
        with self.lock:
            return [dict(s) for s in self.data["signals"] if "result" not in s]

    def resolve(self, results: dict[str, dict]):
        if not results:
            return
        with self.lock:
            for s in self.data["signals"]:
                if s["id"] in results and "result" not in s:
                    s["result"] = results[s["id"]]
            self._save()

    def summary(self, recent: int = 60) -> dict:
        """One row per signal and timeframe, plus one per signal across timeframes ("all")."""
        with self.lock:
            sigs = json.loads(json.dumps(self.data["signals"]))
        groups: dict[tuple, list] = {}
        for s in sigs:
            for g in ((s["key"], s["tf"]), (s["key"], "all")):
                groups.setdefault(g, []).append(s)
        rows = []
        for (key, tf), ss in sorted(groups.items()):
            done = [s for s in ss if s.get("result", {}).get("outcome") in ("target", "stop", "timeout")]
            moved = [s for s in ss if s.get("result", {}).get("first") in ("up", "down")]
            avg = lambda k: round(sum(s["result"][k] for s in done) / len(done), 2) if done else None
            rows.append({
                "key": key, "tf": tf, "n": len(done),
                "target": sum(s["result"]["outcome"] == "target" for s in done),
                "stop": sum(s["result"]["outcome"] == "stop" for s in done),
                "timeout": sum(s["result"]["outcome"] == "timeout" for s in done),
                "open": sum("result" not in s for s in ss),
                "nocall": sum(s["dir"] == 0 for s in ss),
                "lost": sum(s.get("result", {}).get("outcome") == "lost" for s in ss),
                "avg_r": avg("r"), "mfe": avg("mfe"), "mae": avg("mae"),
                "up_first": sum(s["result"]["first"] == "up" for s in moved), "moved": len(moved),
                "random": {k: (round(sum((s["result"].get("control") or {}).get(k, 0) for s in done), 2)) for k in ("target", "stop", "timeout", "r")},
            })
        return {"rows": rows, "total": len(sigs), "recent": sigs[-recent:][::-1],
                "rules": {"horizon": HORIZON, "grade": {k: v[0] for k, v in GRADE.items()}}}


def grade_open(store: Scores, bars_for) -> int:
    """Grade every open signal it can. bars_for(sym, tf) -> bars (oldest first), or raises MarketError.
    Returns how many were resolved."""
    pending = store.open()
    by: dict[tuple, list] = {}
    for s in pending:
        by.setdefault((s["sym"], GRADE[s["tf"]][0]), []).append(s)
    results = {}
    for (sym, gtf), ss in by.items():
        try:
            bars = bars_for(sym, gtf)
        except MarketError:
            continue
        for s in ss:
            r, used, per = grade(s, bars), bars, None
            if r is not None and r["outcome"] == "lost" and gtf != s["tf"]:
                # the finer bars no longer reach back that far (Yahoo keeps 1-minute bars for 5 days): the signal's
                # own bars instead, coarser but still the same rule
                try:
                    used, per = bars_for(sym, s["tf"]), 1
                    r = grade(s, used, per=1)
                except MarketError:
                    r = None
            if r is not None:
                if r["outcome"] in ("target", "stop", "timeout"):
                    r["control"] = controls(s, used, per)
                results[s["id"]] = r
    store.resolve(results)
    return len(results)


def default_path() -> Path:
    return Path(os.environ.get("OPTLAB_DATA_DIR", "~/.local/share/optlab")).expanduser() / "scores.json"
