"""The prediction center's calls, kept on the server so every device sees the same ones.

One JSON file (OPTLAB_DATA_DIR, default ~/.local/share/optlab/predictions.json):
    {"tickers": {"SPY": {"D:2026-12-01": {"call": "breakout", "note": "", "at": "...", "history": [...],
                                           "auto": false, "over": false, "result": {...}}}}}
    auto: the call was worked out from the smaller calls inside the slot; over: it takes precedence over them;
    drawn: it was read off your drawing.
Drawings sit beside the calls: {"drawings": {"SPY": {"W:2026-11-30": {"points": [[t, price], ...], "at": "..."}}}},
t in minutes of the week's trading time (0 = Monday 09:30, 1950 = Friday 16:00). The part before now never changes.
Rules the server enforces, so the record stays honest whatever the page does:
  * a call can be set, changed or cleared only before its slot starts (New York time);
  * a result can be saved only after the slot is over, once, and never changed.
"""
from __future__ import annotations

import json
import os
import re
import tempfile
import threading
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from .market import MarketError, clean_symbol

NY = ZoneInfo("America/New_York")
CONDITIONS = {"breakout", "reject", "breakdown", "bounce", "surge_up", "surge_down", "chop"}
HOURS = [570, 630, 690, 750, 810, 870, 930]
SLOT_RE = re.compile(r"^(W|D):(\d{4}-\d{2}-\d{2})$|^(H|T):(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$")
MAX_TICKERS, MAX_SLOTS, MAX_NOTE, MAX_POINTS = 40, 6000, 500, 3000


class SlotError(MarketError):
    """A request about a slot that isn't allowed (bad id, locked, over)."""


def bounds(slot: str) -> tuple[datetime, datetime]:
    """The slot's start and end, New York time."""
    m = SLOT_RE.match(slot or "")
    if not m:
        raise SlotError("That isn't a prediction slot.")
    if m[1]:
        day = date.fromisoformat(m[2])
        if m[1] == "W":
            if day.weekday() != 0:
                raise SlotError("A week slot is named by its Monday.")
            start, end_day = day, day + timedelta(days=4)
        else:
            if day.weekday() > 4:
                raise SlotError("Markets are closed on weekends.")
            start, end_day = day, day
        return (datetime(start.year, start.month, start.day, 9, 30, tzinfo=NY),
                datetime(end_day.year, end_day.month, end_day.day, 16, 0, tzinfo=NY))
    kind, day, minute = m[3], date.fromisoformat(m[4]), int(m[5]) * 60 + int(m[6])
    if day.weekday() > 4:
        raise SlotError("Markets are closed on weekends.")
    ok = minute in HOURS if kind == "H" else (570 <= minute < 960 and minute % 10 == 0)
    if not ok:
        raise SlotError("That isn't a prediction slot.")
    length = 60 if kind == "H" else 10
    start = datetime(day.year, day.month, day.day, minute // 60, minute % 60, tzinfo=NY)
    end_min = min(minute + length, 960)
    return start, datetime(day.year, day.month, day.day, end_min // 60, end_min % 60, tzinfo=NY)


class Store:
    def __init__(self, path: Path, now=lambda: datetime.now(NY)):
        self.path, self.now = path, now
        self.lock = threading.Lock()
        self.data = {"tickers": {}, "drawings": {}}
        try:
            loaded = json.loads(path.read_text())
            if isinstance(loaded, dict) and isinstance(loaded.get("tickers"), dict):
                self.data = loaded
                self.data.setdefault("drawings", {})
        except FileNotFoundError:
            pass
        except (OSError, ValueError):
            # keep the unreadable file for a person to look at; start a new one beside it
            try:
                path.rename(path.with_suffix(".unreadable.json"))
            except OSError:
                pass

    def _save(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=self.path.parent, prefix=".predictions-")
        with os.fdopen(fd, "w") as f:
            json.dump(self.data, f, separators=(",", ":"))
        os.replace(tmp, self.path)

    def all(self) -> dict:
        with self.lock:
            return json.loads(json.dumps(self.data))

    def set_call(self, symbol: str, slot: str, call: str | None, note: str = "", auto: bool = False,
                 over: bool = False) -> dict | None:
        with self.lock:
            entry = self._set(clean_symbol(symbol), slot, call, note, auto, over)
            self._save()
            return entry

    def apply(self, symbol: str, changes: list) -> dict:
        """Several calls at once (a cascade, or clearing the calls under one that takes precedence), saved together.
        Each change stands or fails on its own: {"entries": {slot: entry or None}, "errors": {slot: why}}."""
        sym = clean_symbol(symbol)
        if not isinstance(changes, list) or len(changes) > 400:
            raise SlotError("Send a list of up to 400 changes.")
        entries, errors = {}, {}
        with self.lock:
            for ch in changes:
                if not isinstance(ch, dict):
                    continue
                slot = str(ch.get("slot") or "")
                try:
                    entries[slot] = self._set(sym, slot, ch.get("call"), ch.get("note", ""), ch.get("auto") is True,
                                              ch.get("over") is True, ch.get("drawn") is True)
                except MarketError as exc:
                    errors[slot] = str(exc)
            if entries:
                self._save()
        return {"entries": entries, "errors": errors}

    def _set(self, sym, slot, call, note, auto, over, drawn=False):
        start, _ = bounds(slot)
        if call is not None and call not in CONDITIONS:
            raise SlotError("That isn't one of the seven conditions.")
        note = str(note or "")[:MAX_NOTE]
        now = self.now()
        if now >= start:
            raise SlotError("That slot has started: calls lock when their time begins.")
        tickers = self.data["tickers"]
        if sym not in tickers and len(tickers) >= MAX_TICKERS:
            raise SlotError(f"Up to {MAX_TICKERS} tickers.")
        slots = tickers.setdefault(sym, {})
        if slot not in slots and len(slots) >= MAX_SLOTS:
            raise SlotError("This ticker has too many calls saved.")
        prev = slots.get(slot)
        stamp = now.isoformat(timespec="seconds")
        if call is None and not note:
            slots.pop(slot, None)
            if not slots:
                tickers.pop(sym, None)
            entry = None
        else:
            history = (prev or {}).get("history", [])
            if prev and prev.get("call") != call:
                history = (history + [{"call": prev.get("call"), "at": prev.get("at")}])[-20:]
            entry = {"call": call, "note": note, "at": stamp, "history": history,
                     "auto": bool(auto and call), "over": bool(over and call and slot[0] in "WDH"),
                     "drawn": bool(drawn and call)}
            slots[slot] = entry
        return entry

    def set_drawing(self, symbol: str, week: str, points) -> dict:
        """Your drawing for a week. Points from before now are kept exactly as they were, whatever is sent; from now
        on the new points replace the old ones."""
        sym = clean_symbol(symbol)
        if not week.startswith("W:"):
            raise SlotError("A drawing belongs to a week.")
        start, end = bounds(week)
        now = self.now()
        if now >= end:
            raise SlotError("That week is over: its drawing is part of the record now.")
        if not isinstance(points, list) or len(points) > MAX_POINTS:
            raise SlotError(f"A drawing is a list of up to {MAX_POINTS} points.")
        cut = _week_minutes(start, now)
        new = []
        for pt in points:
            if (isinstance(pt, list) and len(pt) == 2 and all(isinstance(x, (int, float)) and not isinstance(x, bool) for x in pt)
                    and cut <= pt[0] <= 1950 and 0 < pt[1] < 1e7 and (not new or pt[0] > new[-1][0])):
                new.append([round(float(pt[0]), 2), round(float(pt[1]), 4)])      # forward in time only, as sent
        with self.lock:
            old = self.data["drawings"].get(sym, {}).get(week, {}).get("points", [])
            kept = [p for p in old if p[0] < cut]
            out = kept + [p for p in new if not kept or p[0] > kept[-1][0]]
            weeks = self.data["drawings"].setdefault(sym, {})
            if out:
                weeks[week] = {"points": out, "at": now.isoformat(timespec="seconds")}
            else:
                weeks.pop(week, None)
                if not weeks:
                    self.data["drawings"].pop(sym, None)
            self._save()
            return weeks.get(week)

    def set_result(self, symbol: str, slot: str, result: dict) -> dict:
        sym = clean_symbol(symbol)
        _, end = bounds(slot)
        if self.now() < end:
            raise SlotError("That slot isn't over yet.")
        clean = _clean_result(result)
        with self.lock:
            entry = self.data["tickers"].get(sym, {}).get(slot)
            if not entry:
                raise SlotError("There's no call on that slot.")
            if "result" in entry:                       # results are final: the first one stands
                return entry
            if "outcome" in clean:                      # hits are worked out here, not taken from the page
                clean["hit"] = entry.get("call") in clean["outcome"]
                if "optlab" in clean:
                    clean["optlab"]["hit"] = clean["optlab"]["call"] in clean["outcome"]
            entry["result"] = {**clean, "at": self.now().isoformat(timespec="seconds")}
            self._save()
            return entry


def _week_minutes(monday_open: datetime, now: datetime) -> float:
    """Now in a week's trading time: minutes since Monday 09:30, counting 390 per day (0 before the week starts,
    1950 after it ends; outside trading hours, the time the market last traded)."""
    if now <= monday_open:
        return 0.0
    day = (now.date() - monday_open.date()).days
    if day >= 5:
        return 1950.0
    minute = now.hour * 60 + now.minute + now.second / 60
    if now.weekday() > 4:
        return 1950.0
    return day * 390 + min(max(minute - 570, 0), 390)


def _num(v):
    return round(float(v), 6) if isinstance(v, (int, float)) and not isinstance(v, bool) and abs(v) < 1e9 else None


def _clean_result(r) -> dict:
    """Only the fields a result has, with the right types: nothing else from the page is stored."""
    if not isinstance(r, dict):
        raise SlotError("A result must be an object.")
    if r.get("closed") or r.get("nodata"):
        return {"closed": True} if r.get("closed") else {"nodata": True}
    outcome = [c for c in r.get("outcome") or [] if c in CONDITIONS]
    if not outcome:
        raise SlotError("A result needs an outcome.")
    out = {"outcome": outcome, "hit": bool(r.get("hit")), "chance": _num(r.get("chance")),
           "bucket": r.get("bucket") if r.get("bucket") in ("near_r", "near_s", "mid") else None}
    ob = r.get("optlab")
    if isinstance(ob, dict) and ob.get("call") in CONDITIONS:
        out["optlab"] = {"call": ob["call"], "p": _num(ob.get("p")), "hit": bool(ob.get("hit"))}
    lv = r.get("levels") if isinstance(r.get("levels"), dict) else {}
    out["levels"] = {"R": _num(lv.get("R")), "S": _num(lv.get("S"))}
    ohlc = r.get("ohlc")
    if isinstance(ohlc, list) and len(ohlc) == 4:
        out["ohlc"] = [_num(x) for x in ohlc]
    return out


def default_path() -> Path:
    return Path(os.environ.get("OPTLAB_DATA_DIR", "~/.local/share/optlab")).expanduser() / "predictions.json"
