"""The candle store: every intraday candle optlab fetches is kept, so history grows past what Yahoo hands out
(5 days of 1-minute candles, 10 of 5-minute, a month of 15- and 30-minute, 6 months of hourly).

One SQLite file (candles.db next to the other stores). `merge(sym, tf, fresh)` saves Yahoo's latest candles (a candle
seen again replaces the stored copy, so a candle saved while still forming is corrected the next time it's fetched)
and returns the stored candles older than Yahoo's first one followed by Yahoo's own, so the newest stretch is always
exactly what Yahoo says now. Daily and weekly candles aren't stored: Yahoo already gives 5 years.

The page asks for the extra history only where it needs it (the timelapse): /api/bars/{sym}?tf=5m&days=60.
"""
from __future__ import annotations

import os
import sqlite3
import threading
from datetime import date, timedelta
from pathlib import Path

STORED = ("1m", "5m", "15m", "30m", "1h")
KEEP_DAYS = {"1m": 120, "5m": 400, "15m": 800, "30m": 800, "1h": 2000}      # calendar days kept per timeframe


def default_path() -> Path:
    return Path(os.environ.get("OPTLAB_DATA_DIR", "~/.local/share/optlab")).expanduser() / "candles.db"


class Candles:
    def __init__(self, path: Path):
        self.path = Path(path)
        self.lock = threading.Lock()
        self._db = None

    def db(self) -> sqlite3.Connection:
        if self._db is None:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            self._db = sqlite3.connect(self.path, check_same_thread=False)
            self._db.execute("CREATE TABLE IF NOT EXISTS bars (sym TEXT, tf TEXT, d TEXT, o REAL, h REAL, l REAL, c REAL, "
                             "v INTEGER, PRIMARY KEY (sym, tf, d)) WITHOUT ROWID")
            self._db.commit()
        return self._db

    def save(self, sym: str, tf: str, bars: list[dict]) -> None:
        if tf not in STORED or not bars:
            return
        with self.lock:
            db = self.db()
            db.executemany("INSERT OR REPLACE INTO bars VALUES (?,?,?,?,?,?,?,?)",
                           [(sym, tf, b["d"], b["o"], b["h"], b["l"], b["c"], b["v"]) for b in bars])
            cut = (date.fromisoformat(bars[-1]["d"][:10]) - timedelta(days=KEEP_DAYS[tf])).isoformat()
            db.execute("DELETE FROM bars WHERE sym=? AND tf=? AND d<?", (sym, tf, cut))
            db.commit()

    def before(self, sym: str, tf: str, first: str, since: str = "") -> list[dict]:
        """Stored candles older than `first` (and from `since` on), oldest first."""
        with self.lock:
            rows = self.db().execute("SELECT d,o,h,l,c,v FROM bars WHERE sym=? AND tf=? AND d<? AND d>=? ORDER BY d",
                                     (sym, tf, first, since)).fetchall()
        return [{"d": d, "o": o, "h": h, "l": lo, "c": c, "v": v} for d, o, h, lo, c, v in rows]

    def merge(self, sym: str, tf: str, fresh: list[dict], days: int = 0) -> list[dict]:
        """Save `fresh` and return up to `days` calendar days of history: stored candles before fresh's first, then
        fresh. days=0 returns fresh unchanged (it's still saved)."""
        if tf not in STORED or not fresh:
            return fresh
        try:
            self.save(sym, tf, fresh)
            if days <= 0:
                return fresh
            since = (date.fromisoformat(fresh[-1]["d"][:10]) - timedelta(days=days)).isoformat()
            return self.before(sym, tf, fresh[0]["d"], since) + fresh
        except sqlite3.Error:
            return fresh                    # a broken store never costs the chart its candles

    def symbols(self, newer_than: str) -> list[str]:
        """Symbols with candles from `newer_than` (YYYY-MM-DD) on: the ones still being looked at."""
        with self.lock:
            return [r[0] for r in self.db().execute("SELECT DISTINCT sym FROM bars WHERE d>=?", (newer_than,))]

    def summary(self) -> dict:
        """{sym: {tf: {first, last, n}}}"""
        with self.lock:
            rows = self.db().execute("SELECT sym, tf, MIN(d), MAX(d), COUNT(*) FROM bars GROUP BY sym, tf").fetchall()
        out: dict = {}
        for sym, tf, a, b, n in rows:
            out.setdefault(sym, {})[tf] = {"first": a, "last": b, "n": n}
        return out
