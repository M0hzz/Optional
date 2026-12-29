"""Placing orders through Alpaca, only ever with your approval: the page asks for a PREVIEW (every check below, run on
the server), shows it to you, and only that exact previewed order can be PLACED, once. Nothing here acts on its own.

  ACCOUNT   PAPER by default, with the keys in ~/.config/optlab/alpaca.json, which must be paper keys. LIVE needs both
            a separate ~/.config/optlab/alpaca-live.json ({"key_id", "secret_key", "paper": false}) and "live": true
            typed by hand into the trading settings file (OPTLAB_DATA_DIR/trading.json). The page can't turn it on.
  ORDERS    limit orders only, time in force DAY.
              stocks/ETFs: buy (optionally with a stop and a target: a bracket), or sell what you hold: no shorting
              options: buy calls or puts to open, or sell to close contracts you hold: never sold to open (no naked)
  LIMITS    trading must be switched on; not halted by the kill switch; at most max_per_trade dollars an order and
            max_orders_day orders a day; nothing new once the day's loss reaches daily_loss_stop; a stock's limit
            within 5% of its price (a typo guard); cost within buying power.
  KILL      cancels every open order and halts until you resume.
  JOURNAL   every preview that was placed, refused, cancelled or failed: OPTLAB_DATA_DIR/trades.jsonl.
"""
from __future__ import annotations

import json
import re
import threading
import time
import uuid
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import requests

from . import alpaca
from .market import MarketError

NY = ZoneInfo("America/New_York")
OCC_RE = re.compile(r"^(?P<root>[A-Z]{1,6})(?P<date>\d{6})(?P<cp>[CP])(?P<strike>\d{8})$")
STOCK_RE = re.compile(r"^[A-Z][A-Z.]{0,7}$")
LIVE_FILE = Path("~/.config/optlab/alpaca-live.json").expanduser()
DEFAULTS = {"enabled": False, "halted": False, "live": False, "max_per_trade": 1000.0, "max_orders_day": 10, "daily_loss_stop": 500.0}
EDITABLE = ("enabled", "max_per_trade", "max_orders_day", "daily_loss_stop")          # "live" and "halted" aren't
PREVIEW_TTL = 120.0
FAT_FINGER = 0.05


def et_now(now: float | None = None) -> datetime:
    return datetime.fromtimestamp(now if now is not None else time.time(), NY)


def regular_session(dt: datetime) -> bool:
    m = dt.hour * 60 + dt.minute
    return dt.weekday() < 5 and 570 <= m < 960


def round_price(p: float) -> float:
    return round(p, 2) if p >= 1 else round(p, 4)


# ---------------------------------------------------------------- the checks (pure)
def normalize(order: dict) -> dict:
    """The order as the checks and Alpaca see it; raises MarketError on anything malformed."""
    kind = order.get("kind")
    sym = str(order.get("symbol") or "").strip().upper().replace(" ", "")
    side = order.get("side")
    if kind not in ("stock", "option"):
        raise MarketError("An order is for a stock or an option.")
    if side not in ("buy", "sell"):
        raise MarketError("An order buys or sells.")
    if kind == "option" and not OCC_RE.match(sym):
        raise MarketError(f"{sym or 'That'} isn't an option contract symbol (like SPY261127C00500000).")
    if kind == "stock" and not STOCK_RE.match(sym):
        raise MarketError(f"{sym or 'That'} isn't a stock symbol.")
    try:
        qty = int(order.get("qty"))
        limit = float(order.get("limit"))
    except (TypeError, ValueError):
        raise MarketError("Quantity and limit price must be numbers.") from None
    if qty <= 0 or float(order.get("qty")) != qty:
        raise MarketError("Quantity must be a whole number above 0.")
    if not limit > 0:
        raise MarketError("The limit price must be above 0.")
    num = lambda k: None if order.get(k) in (None, "") else round_price(float(order[k]))
    out = {"kind": kind, "symbol": sym, "side": side, "qty": qty, "limit": round_price(limit),
           "stop": num("stop") if kind == "stock" and side == "buy" else None,
           "target": num("target") if kind == "stock" and side == "buy" else None,
           "extended": bool(order.get("extended")) and kind == "stock"}
    if (out["stop"] is None) != (out["target"] is None):
        raise MarketError("A bracket needs both a stop and a target (or neither).")
    return out


def check(o: dict, ctx: dict) -> dict:
    """Every rule, with nothing sent. ctx: settings, account {equity, last_equity, buying_power, trading_blocked},
    positions {symbol: qty}, today (orders placed today), now (datetime, New York), ref (the stock's price or None),
    mode ("paper"/"live"). Returns {ok, problems, warnings, cost}."""
    s, a, pos = ctx["settings"], ctx.get("account") or {}, ctx.get("positions") or {}
    problems, warnings = [], []
    mult = 100 if o["kind"] == "option" else 1
    cost = o["qty"] * o["limit"] * mult
    held = pos.get(o["symbol"], 0)
    if not s.get("enabled"):
        problems.append("Trading is switched off (TRADING ON in the panel).")
    if s.get("halted"):
        problems.append("Halted by the kill switch: RESUME first.")
    if a.get("trading_blocked") or a.get("account_blocked"):
        problems.append("Alpaca says trading is blocked on this account.")
    if o["side"] == "sell":
        if held < o["qty"]:
            problems.append(f"You hold {held} of {o['symbol']}: optlab only sells what you hold "
                            f"({'no shorting' if o['kind'] == 'stock' else 'no selling options to open'}).")
    else:
        if held < 0:
            problems.append(f"You're short {o['symbol']}: optlab doesn't add to or cover shorts.")
        if cost > float(s["max_per_trade"]) + 1e-9:
            problems.append(f"Costs ${cost:,.2f}, over your ${float(s['max_per_trade']):,.0f} limit per trade.")
        bp = a.get("buying_power")
        if bp is not None and cost > bp + 1e-9:
            problems.append(f"Costs ${cost:,.2f}, more than your ${bp:,.2f} buying power.")
    if ctx.get("today", 0) >= int(s["max_orders_day"]):
        problems.append(f"{ctx.get('today', 0)} orders placed today: your limit is {int(s['max_orders_day'])} a day.")
    eq, last = a.get("equity"), a.get("last_equity")
    if eq is not None and last is not None and last - eq >= float(s["daily_loss_stop"]) - 1e-9:
        problems.append(f"Down ${last - eq:,.2f} today: at your ${float(s['daily_loss_stop']):,.0f} daily loss stop, nothing new today.")
    ref = ctx.get("ref")
    if o["kind"] == "stock" and ref:
        if abs(o["limit"] / ref - 1) > FAT_FINGER:
            problems.append(f"The limit ${o['limit']:.2f} is more than {FAT_FINGER:.0%} from the price ${ref:.2f}: a typo?")
    if o["stop"] is not None:
        if not o["stop"] < o["limit"] < o["target"]:
            problems.append("A bracket buy needs stop < limit < target.")
    now = ctx["now"]
    if not regular_session(now):
        if o["kind"] == "option":
            warnings.append("Options trade 9:30 am to 4 pm ET only: this order waits for the open.")
        elif o["extended"]:
            warnings.append("Outside regular hours: it can fill in Alpaca's extended sessions, where prices jump more.")
        else:
            warnings.append("Outside regular hours: this order waits for the 9:30 am ET open.")
    if o["extended"] and o["stop"] is not None:
        problems.append("Alpaca doesn't take a bracket (stop and target) in extended hours: untick one.")
    if ctx.get("mode") == "live":
        warnings.append("LIVE ACCOUNT: this is real money.")
    return {"ok": not problems, "problems": problems, "warnings": warnings, "cost": round(cost, 2)}


def to_alpaca(o: dict, client_id: str) -> dict:
    body = {"symbol": o["symbol"], "qty": str(o["qty"]), "side": o["side"], "type": "limit", "time_in_force": "day",
            "limit_price": f"{o['limit']}", "client_order_id": client_id}
    if o["kind"] == "option":
        body["position_intent"] = "buy_to_open" if o["side"] == "buy" else "sell_to_close"
    if o["extended"]:
        body["extended_hours"] = True
    if o["stop"] is not None:
        body.update(order_class="bracket", take_profit={"limit_price": f"{o['target']}"}, stop_loss={"stop_price": f"{o['stop']}"})
    return body


# ---------------------------------------------------------------- Alpaca, trading
class Broker:
    """The trading half of Alpaca's API. `creds` decide the server (paper or live)."""

    def __init__(self, creds: dict, session=None):
        self.creds, self.http = creds, session or requests.Session()
        self.mode = "paper" if creds.get("paper", True) else "live"
        self.base = alpaca.PAPER_API if self.mode == "paper" else alpaca.LIVE_API
        self.read = alpaca.Alpaca(creds, session=self.http)

    def _call(self, method: str, path: str, **kw):
        h = {"APCA-API-KEY-ID": self.creds["key_id"], "APCA-API-SECRET-KEY": self.creds["secret_key"], "User-Agent": alpaca.USER_AGENT}
        try:
            r = getattr(self.http, method)(f"{self.base}{path}", timeout=20, headers=h, **kw)
        except Exception:
            raise MarketError("Can't reach Alpaca. Check the connection.") from None
        if r.status_code in (200, 201, 204, 207):
            try:
                return r.json()
            except Exception:
                return None
        try:
            msg = str(r.json().get("message") or "")[:200]
        except Exception:
            msg = ""
        if r.status_code in (401, 403) and not msg:
            msg = "the keys were refused"
        raise MarketError(f"Alpaca answered HTTP {r.status_code}{': ' + msg if msg else ''}.")

    def account(self) -> dict:
        a = self._call("get", "/v2/account")
        num = lambda k: None if a.get(k) in (None, "") else float(a[k])
        return {"mode": self.mode, "status": a.get("status"), "cash": num("cash"), "equity": num("equity"),
                "last_equity": num("last_equity"), "buying_power": num("buying_power"),
                "options_buying_power": num("options_buying_power"),
                "options_level": a.get("options_trading_level", a.get("options_approved_level")),
                "trading_blocked": a.get("trading_blocked"), "account_blocked": a.get("account_blocked")}

    def positions(self) -> list[dict]:
        out = []
        for p in self._call("get", "/v2/positions") or []:
            f = lambda k: None if p.get(k) in (None, "") else float(p[k])
            out.append({"symbol": p.get("symbol"), "qty": int(float(p.get("qty") or 0)), "kind": "option" if p.get("asset_class") == "us_option" else "stock",
                        "avg": f("avg_entry_price"), "price": f("current_price"), "value": f("market_value"), "pl": f("unrealized_pl")})
        return out

    def orders(self, status: str = "open", limit: int = 50) -> list[dict]:
        out = []
        for o in self._call("get", "/v2/orders", params={"status": status, "limit": limit, "nested": "true", "direction": "desc"}) or []:
            out.append({"id": o.get("id"), "client_id": o.get("client_order_id"), "symbol": o.get("symbol"), "side": o.get("side"),
                        "qty": o.get("qty"), "filled": o.get("filled_qty"), "limit": o.get("limit_price"), "status": o.get("status"),
                        "class": o.get("order_class") or "simple", "submitted": o.get("submitted_at"), "avg_fill": o.get("filled_avg_price")})
        return out

    def place(self, body: dict) -> dict:
        o = self._call("post", "/v2/orders", json=body)
        return {"id": o.get("id"), "status": o.get("status"), "client_id": o.get("client_order_id")}

    def cancel(self, order_id: str):
        if not re.fullmatch(r"[0-9a-fA-F-]{8,64}", order_id or ""):
            raise MarketError("That isn't an order id.")
        self._call("delete", f"/v2/orders/{order_id}")

    def cancel_all(self):
        return self._call("delete", "/v2/orders")


def load_broker(settings: dict, live_file: Path = LIVE_FILE) -> tuple[Broker | None, str | None]:
    """The broker the settings allow, or None and why not."""
    if settings.get("live"):
        try:
            creds = alpaca.load_credentials(live_file, env={})
        except MarketError as exc:
            return None, str(exc)
        if not creds:
            return None, f"Live trading is switched on in the settings file, but {live_file} doesn't exist."
        if creds.get("paper", True):
            return None, f"{live_file} says \"paper\": true; live keys need \"paper\": false."
        return Broker(creds), None
    try:
        creds = alpaca.load_credentials()
    except MarketError as exc:
        return None, str(exc)
    if not creds:
        return None, f"No Alpaca keys: put PAPER keys in {alpaca.CRED_FILE} ({{\"key_id\", \"secret_key\", \"paper\": true}})."
    if not creds.get("paper", True) or alpaca.kind_of(creds["key_id"]) == "live":
        return None, (f"The keys in {alpaca.CRED_FILE} are LIVE keys. Trading uses PAPER keys: create them on Alpaca's "
                      "paper account (they start with PK) and put them there with \"paper\": true.")
    return Broker(creds), None


# ---------------------------------------------------------------- the desk: settings, previews, journal
class Desk:
    def __init__(self, data_dir: Path, broker=None, clock=time.time, live_file: Path = LIVE_FILE, ref_price=None):
        self.dir = Path(data_dir)
        self.settings_path, self.journal_path = self.dir / "trading.json", self.dir / "trades.jsonl"
        self.clock, self.live_file, self.ref_price = clock, live_file, ref_price
        self._broker, self._fixed = broker, broker is not None
        self.previews: dict[str, tuple[float, dict, dict, str]] = {}
        self.lock = threading.Lock()

    # settings
    def settings(self) -> dict:
        try:
            s = json.loads(self.settings_path.read_text())
        except (OSError, ValueError):
            s = {}
        out = {**DEFAULTS, **{k: v for k, v in (s if isinstance(s, dict) else {}).items() if k in DEFAULTS}}
        out["live"] = out["live"] is True
        return out

    def _save(self, s: dict):
        self.dir.mkdir(parents=True, exist_ok=True)
        tmp = self.settings_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(s, indent=1))
        tmp.replace(self.settings_path)

    def update(self, changes: dict) -> dict:
        s = self.settings()
        for k, v in (changes or {}).items():
            if k not in EDITABLE:
                raise MarketError(f"{k} can't be changed from the page." + (" Live trading is switched on by hand in the settings file." if k == "live" else ""))
            if k == "enabled":
                s[k] = bool(v)
            else:
                try:
                    x = float(v)
                except (TypeError, ValueError):
                    raise MarketError(f"{k} must be a number.") from None
                if not x > 0:
                    raise MarketError(f"{k} must be above 0.")
                s[k] = int(x) if k == "max_orders_day" else x
        self._save(s)
        return s

    def broker(self):
        if self._fixed:
            return self._broker, None
        return load_broker(self.settings(), self.live_file)

    # journal
    def note(self, event: str, **kw):
        self.dir.mkdir(parents=True, exist_ok=True)
        with self.journal_path.open("a") as f:
            f.write(json.dumps({"t": self.clock(), "event": event, **kw}) + "\n")

    def journal(self, n: int = 30) -> list[dict]:
        try:
            lines = self.journal_path.read_text().splitlines()
        except OSError:
            return []
        out = []
        for l in lines[-n:]:
            try:
                out.append(json.loads(l))
            except ValueError:
                pass
        return out[::-1]

    def today(self, mode: str) -> int:
        day = et_now(self.clock()).date()
        return sum(1 for e in self.journal(5000) if e.get("event") == "placed" and e.get("mode") == mode
                   and et_now(e["t"]).date() == day)

    # the flow
    def status(self) -> dict:
        s = self.settings()
        b, why = self.broker()
        out = {"settings": s, "mode": "live" if s["live"] else "paper", "problem": why, "account": None, "positions": [],
               "open": [], "recent": [], "journal": self.journal(20)}
        if not b:
            return out
        out["mode"] = b.mode
        try:
            out["account"] = b.account()
            out["positions"] = b.positions()
            out["open"] = b.orders("open")
            out["recent"] = b.orders("closed", 15)
        except MarketError as exc:
            out["problem"] = str(exc)
        out["today"] = self.today(b.mode)
        return out

    def _ctx(self, b, o) -> dict:
        positions = {p["symbol"]: p["qty"] for p in b.positions()}
        ref = None
        if o["kind"] == "stock" and self.ref_price:
            try:
                ref = self.ref_price(o["symbol"])
            except Exception:
                ref = None
        return {"settings": self.settings(), "account": b.account(), "positions": positions, "today": self.today(b.mode),
                "now": et_now(self.clock()), "ref": ref, "mode": b.mode}

    def preview(self, order: dict, signal: dict | None = None) -> dict:
        b, why = self.broker()
        if not b:
            raise MarketError(why)
        o = normalize(order)
        res = check(o, self._ctx(b, o))
        res.update(order=o, mode=b.mode)
        if res["ok"]:
            pid = uuid.uuid4().hex
            with self.lock:
                now = self.clock()
                self.previews = {k: v for k, v in self.previews.items() if now - v[0] < PREVIEW_TTL}
                self.previews[pid] = (now, o, _clean_signal(signal), b.mode)
            res["preview_id"] = pid
        return res

    def place(self, preview_id: str) -> dict:
        with self.lock:
            got = self.previews.pop(str(preview_id or ""), None)      # used once, whatever happens next
        if not got or self.clock() - got[0] >= PREVIEW_TTL:
            raise MarketError("That preview has expired or was already used: preview the order again.")
        _, o, signal, mode = got
        b, why = self.broker()
        if not b:
            raise MarketError(why)
        if b.mode != mode:
            raise MarketError("The account changed between preview and place: preview again.")
        res = check(o, self._ctx(b, o))                               # again: things change in two minutes
        if not res["ok"]:
            self.note("refused", mode=mode, order=o, signal=signal, problems=res["problems"])
            return {**res, "placed": False, "order": o, "mode": mode}
        cid = f"optlab-{preview_id[:24]}"
        try:
            sent = b.place(to_alpaca(o, cid))
        except MarketError as exc:
            self.note("failed", mode=mode, order=o, signal=signal, error=str(exc))
            raise
        self.note("placed", mode=mode, order=o, signal=signal, alpaca=sent, cost=res["cost"])
        return {**res, "placed": True, "order": o, "mode": mode, "alpaca": sent}

    def cancel(self, order_id: str):
        b, why = self.broker()
        if not b:
            raise MarketError(why)
        b.cancel(order_id)
        self.note("cancelled", mode=b.mode, id=order_id)

    def kill(self) -> dict:
        s = self.settings()
        s["halted"] = True
        self._save(s)
        b, why = self.broker()
        err = None
        if b:
            try:
                b.cancel_all()
            except MarketError as exc:
                err = str(exc)
        self.note("kill", mode=b.mode if b else None, error=err or why)
        return {"halted": True, "cancelled": b is not None and err is None, "error": err or why}

    def resume(self) -> dict:
        s = self.settings()
        s["halted"] = False
        self._save(s)
        self.note("resume")
        return s


def _clean_signal(sig) -> dict | None:
    """What a signal-filled ticket came from, for the journal (short strings and numbers only)."""
    if not isinstance(sig, dict):
        return None
    out = {}
    for k in ("sym", "tf", "kind", "dir", "word", "tier", "edge", "impact", "at"):
        v = sig.get(k)
        if isinstance(v, (int, float)) and not isinstance(v, bool):
            out[k] = v
        elif isinstance(v, str):
            out[k] = v[:60]
    return out or None
