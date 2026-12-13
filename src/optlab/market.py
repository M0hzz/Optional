"""Market data, nothing else: an option chain from CBOE's delayed quotes and daily price bars from Yahoo.

Plain Python on purpose (no pandas). Quotes are about 15 minutes delayed. Nothing here places a trade.
"""
from __future__ import annotations

import math
import re
import threading
import time
from datetime import date, datetime, timezone

CBOE_URL = "https://cdn.cboe.com/api/global/delayed_quotes/options/{}.json"
YAHOO_URL = "https://query1.finance.yahoo.com/v8/finance/chart/{}?range={}&interval={}"
# timeframe -> (Yahoo interval, how far back to ask, seconds a fetched copy is reused). Weekly is built from daily.
TIMEFRAMES = {"1m": ("1m", "5d", 15), "5m": ("5m", "10d", 20), "15m": ("15m", "1mo", 30), "30m": ("30m", "1mo", 45), "1h": ("60m", "6mo", 60), "1d": ("1d", "5y", 600),
              "1w": ("1d", "5y", 600)}
OCC_RE = re.compile(r"^(?P<root>.+?)(?P<exp>\d{6})(?P<cp>[CP])(?P<strike>\d{8})$")
YAHOO_QUOTE_URL = "https://query1.finance.yahoo.com/v8/finance/chart/{}?range=5d&interval=1d"
YAHOO_INDEX = {"SPX": "^SPX", "NDX": "^NDX", "RUT": "^RUT", "VIX": "^VIX", "XSP": "^XSP", "DJX": "^DJI",
               "COMP": "^IXIC", "IXIC": "^IXIC", "NASDAQ": "^IXIC", "DJI": "^DJI", "DOW": "^DJI"}
_GATE = threading.BoundedSemaphore(4)            # CBOE answers 429 to bursts


class MarketError(Exception):
    """A problem worth showing to the person as it is."""


def clean_symbol(symbol: str) -> str:
    """brk-b, BRK/B -> BRK.B; ^spx -> SPX."""
    s = re.sub(r"[^A-Z0-9.]", "", re.sub(r"[-/ ]", ".", str(symbol).strip().upper()))
    if not s or len(s) > 8:
        raise MarketError("Type a ticker symbol, like SPY or IWM.")
    return s


def _get(url: str, timeout: float = 20):
    """GET, with a network failure (timeout, refused or dropped connection) raised as a MarketError: like any other
    answer the source couldn't give, so the caches fall back to their last good copy instead of failing."""
    import requests
    from urllib.parse import urlsplit

    try:
        return requests.get(url, timeout=timeout, headers={"User-Agent": "Mozilla/5.0 (optlab)"})
    except requests.RequestException as exc:
        kind = "timed out" if isinstance(exc, requests.Timeout) else "connection failed"
        raise MarketError(f"Couldn't reach {urlsplit(url).hostname} ({kind}).") from None


def fetch_cboe(symbol: str, get=_get, retries: int = 4, pause: float = 1.5) -> dict:
    """The delayed-quotes JSON for a stock or ETF (SPY) or an index (SPX is served as _SPX).
    Too-many-requests answers are retried; they never count as "no such ticker"."""
    sym = clean_symbol(symbol)
    status = None
    for name in (sym, f"_{sym}"):
        for attempt in range(retries + 1):
            with _GATE:
                r = get(CBOE_URL.format(name))
            status = r.status_code
            if status == 200:
                return r.json()
            if status == 403 and "cloudflare" in (getattr(r, "text", "") or "").lower():   # its firewall, not a missing ticker
                raise MarketError("CBOE is refusing requests from optlab (HTTP 403), so no option chain can load. "
                                  "Set up Tastytrade for live chains (README: Live option quotes from Tastytrade). "
                                  "Stock prices, charts and signals still work.")
            if status != 429 and status < 500:
                break
            if attempt < retries:
                time.sleep(pause * 2 ** attempt)
        else:
            raise MarketError(f"CBOE is busy right now (HTTP {status}). Try again in a moment.")
    raise MarketError(f"No options found for {sym}. Check the ticker.")


SCAN_FIELDS = ("occ", "strike", "bid", "ask", "mid", "iv", "delta", "theta", "volume", "oi")


def scan_rows(expirations, side: str, price: float, max_dte: int, band: float = 0.25) -> list[dict]:
    """One side's contracts across every expiration up to max_dte, for the scanner: strikes within `band` of the
    price, with a quote to buy at. Each row carries its expiration and days left."""
    out = []
    for e in expirations:
        if e["dte"] < 0 or e["dte"] > max_dte:
            continue
        for r in e[side]:
            if not (r.get("ask") and r["ask"] > 0) or abs(r["strike"] / price - 1) > band:
                continue
            out.append({"exp": e["date"], "dte": e["dte"], **{k: r.get(k) for k in SCAN_FIELDS}})
    return out


def _num(v) -> float | None:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def parse_chain(payload: dict, today: date | None = None) -> dict:
    """{'symbol', 'price', ..., 'expirations': [{'date', 'dte', 'calls': [...], 'puts': [...]}]}.
    Adjusted contracts (a root that isn't the ticker, such as B1SPY) and expired ones are left out."""
    today = today or date.today()
    data = (payload or {}).get("data") or {}
    base = re.sub(r"[^A-Z]", "", str(data.get("symbol") or "").upper())
    price = _num(data.get("current_price"))
    by_exp: dict[date, dict] = {}
    for o in data.get("options") or []:
        m = OCC_RE.match(str(o.get("option") or ""))
        if not m or not re.fullmatch(f"{base}W?", m["root"]):
            continue
        exp = datetime.strptime(m["exp"], "%y%m%d").date()
        dte = (exp - today).days
        if dte < 0:
            continue
        bid, ask = _num(o.get("bid")) or 0.0, _num(o.get("ask")) or 0.0
        last = _num(o.get("last_trade_price")) if o.get("last_trade_time") else None
        mid = round((bid + ask) / 2, 4) if bid > 0 and ask > 0 else (last if last and last > 0 else None)
        iv = _num(o.get("iv"))
        row = {"occ": o["option"], "strike": int(m["strike"]) / 1000, "bid": bid, "ask": ask, "mid": mid,
               "iv": iv if iv and iv > 0 else None, "delta": _num(o.get("delta")), "theta": _num(o.get("theta")),
               "volume": int(_num(o.get("volume")) or 0), "oi": int(_num(o.get("open_interest")) or 0)}
        side = by_exp.setdefault(exp, {"date": exp.isoformat(), "dte": dte, "calls": [], "puts": []})
        side["calls" if m["cp"] == "C" else "puts"].append(row)
    if not by_exp or not price:
        raise MarketError("CBOE sent no usable option prices for this ticker.")
    exps = [by_exp[k] for k in sorted(by_exp)]
    for e in exps:
        e["calls"].sort(key=lambda r: r["strike"])
        e["puts"].sort(key=lambda r: r["strike"])
    iv30 = _num(data.get("iv30"))
    return {"symbol": str(data.get("symbol") or "").lstrip("^"), "price": price,
            "prev_close": _num(data.get("prev_day_close")), "change": _num(data.get("price_change")),
            "change_pct": _num(data.get("price_change_percent")), "iv30": iv30 / 100 if iv30 else None,
            "as_of": payload.get("timestamp"), "expirations": exps}


def fetch_bars(symbol: str, tf: str = "1d", get=_get) -> list[dict]:
    """Price bars from Yahoo, oldest first: [{'d', 'o', 'h', 'l', 'c', 'v'}].
    tf: 1m (5 days back), 5m (10 days), 15m and 30m (a month), 1h (6 months), 1d (5 years) or 1w (5 years, built from the daily bars).
    'd' is the date for daily and weekly bars, and the exchange's local date and time ("2026-11-11T09:35") for
    intraday ones. Regular trading hours only."""
    sym = clean_symbol(symbol)
    if tf not in TIMEFRAMES:
        raise MarketError("Timeframe must be 1m, 5m, 15m, 30m, 1h, 1d or 1w.")
    interval, back, _ = TIMEFRAMES[tf]
    r = get(YAHOO_URL.format(YAHOO_INDEX.get(sym, sym.replace(".", "-")), back, interval))
    if r.status_code != 200:
        raise MarketError(f"No price history for {sym} right now (HTTP {r.status_code}).")
    intraday = tf in ("1m", "5m", "15m", "30m", "1h")
    try:
        res = r.json()["chart"]["result"][0]
        q = res["indicators"]["quote"][0]
        zone = _zone(res["meta"].get("exchangeTimezoneName")) if intraday else timezone.utc
        stamps = list(res["timestamp"])
        step = {"1m": 60, "5m": 300, "15m": 900, "30m": 1800, "1h": 3600}.get(tf)
        if step and len(stamps) >= 2 and stamps[-1] - stamps[-2] < step:
            stamps = stamps[:-1]            # Yahoo adds a "price right now" row off the bar grid: not a bar
        out = []
        for i, ts in enumerate(stamps):
            o, h, lo, c, v = (q[k][i] for k in ("open", "high", "low", "close", "volume"))
            if None in (o, h, lo, c):
                continue
            when = datetime.fromtimestamp(ts, zone)
            if intraday and not (570 <= when.hour * 60 + when.minute < 960):
                continue                        # regular hours only (Yahoo adds a print at 16:00 on 1-minute bars)
            out.append({"d": when.strftime("%Y-%m-%dT%H:%M") if intraday else when.date().isoformat(), "o": round(o, 4),
                        "h": round(h, 4), "l": round(lo, 4), "c": round(c, 4), "v": int(v or 0)})
    except (KeyError, IndexError, TypeError, ValueError):
        raise MarketError(f"No price history for {sym} right now.") from None
    if tf == "1w":
        out = weekly(out)
    if len(out) < 25:
        raise MarketError(f"Not enough price history for {sym}.")
    return out


def _zone(name):
    """The exchange's time zone (it knows about daylight saving); New York if Yahoo doesn't say."""
    from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

    try:
        return ZoneInfo(name or "America/New_York")
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo("America/New_York")


def weekly(daily: list[dict]) -> list[dict]:
    """Daily bars grouped into calendar weeks: first open, highest high, lowest low, last close, summed volume.
    'd' is the week's first trading day. The current week is included, still forming."""
    out: list[dict] = []
    key = None
    for b in daily:
        k = date.fromisoformat(b["d"]).isocalendar()[:2]
        if k != key:
            out.append(dict(b))
            key = k
        else:
            w = out[-1]
            w["h"], w["l"], w["c"], w["v"] = max(w["h"], b["h"]), min(w["l"], b["l"]), b["c"], w["v"] + b["v"]
    return out


def fetch_quote(symbol: str, get=_get) -> dict:
    """A light quote for the monitor (no option chain): price, change from the previous close, today's
    volume and the name. Stocks, ETFs and indexes (SPX, NDX, COMP or NASDAQ, DJI, VIX, RUT)."""
    sym = clean_symbol(symbol)
    r = get(YAHOO_QUOTE_URL.format(YAHOO_INDEX.get(sym, sym.replace(".", "-"))))
    if r.status_code != 200:
        raise MarketError(f"No quote for {sym}. Check the ticker.")
    try:
        res = r.json()["chart"]["result"][0]
        meta, closes = res["meta"], res["indicators"]["quote"][0]["close"]
        days = [datetime.fromtimestamp(ts, timezone.utc).date() for ts in res["timestamp"]]
        price = float(meta["regularMarketPrice"])
        today = datetime.fromtimestamp(meta["regularMarketTime"], timezone.utc).date()
        done = [c for d, c in zip(days, closes) if c is not None and d < today]   # closes of completed days
        prev = float(done[-1]) if done else None
    except (KeyError, IndexError, TypeError, ValueError):
        raise MarketError(f"No quote for {sym} right now.") from None
    return {"symbol": sym, "name": meta.get("shortName") or meta.get("longName") or sym, "price": round(price, 4),
            "prev_close": round(prev, 4) if prev else None,
            "change_pct": round(100 * (price / prev - 1), 2) if prev else None,
            "volume": int(meta.get("regularMarketVolume") or 0), "day": today.isoformat(),
            "time": int(meta["regularMarketTime"])}


YAHOO_SPARK_URL = "https://query1.finance.yahoo.com/v7/finance/spark?symbols={}&range=1d&interval=1m"


def fetch_quotes(symbols: list[str], get=_get) -> dict:
    """Live quotes for many tickers in one request (Yahoo's batch chart endpoint, about a second old during the
    session): {SYM: quote as in fetch_quote, plus 'time' (epoch seconds of the last trade)}. Up to 20 per request;
    tickers Yahoo doesn't know are left out of the answer."""
    out: dict[str, dict] = {}
    syms = list(dict.fromkeys(clean_symbol(s) for s in symbols))
    for i in range(0, len(syms), 20):
        chunk = syms[i:i + 20]
        ask = {YAHOO_INDEX.get(s, s.replace(".", "-")): s for s in chunk}
        from urllib.parse import quote as urlquote

        r = get(YAHOO_SPARK_URL.format(urlquote(",".join(ask), safe=",")))
        if r.status_code != 200:
            raise MarketError(f"Live quotes are unavailable right now (HTTP {r.status_code}).")
        try:
            results = r.json()["spark"]["result"] or []
        except (KeyError, TypeError, ValueError):
            raise MarketError("Live quotes are unavailable right now.") from None
        for x in results:
            try:
                sym = ask.get(x["symbol"])
                meta = x["response"][0]["meta"]
                price = float(meta["regularMarketPrice"])
                prev = meta.get("chartPreviousClose") or meta.get("previousClose")
                prev = float(prev) if prev else None
                t = int(meta["regularMarketTime"])
            except (KeyError, IndexError, TypeError, ValueError):
                continue
            if not sym:
                continue
            day = datetime.fromtimestamp(t, _zone(meta.get("exchangeTimezoneName"))).date()
            out[sym] = {"symbol": sym, "name": meta.get("shortName") or meta.get("longName") or sym,
                        "price": round(price, 4), "prev_close": round(prev, 4) if prev else None,
                        "change_pct": round(100 * (price / prev - 1), 2) if prev else None,
                        "volume": int(meta.get("regularMarketVolume") or 0), "day": day.isoformat(), "time": t}
    return out


NASDAQ_EARNINGS_URL = "https://api.nasdaq.com/api/calendar/earnings?date={}"
WHEN = {"time-pre-market": "bmo", "time-after-hours": "amc"}


def _browser_get(url: str, timeout: float = 25):
    import requests

    return requests.get(url, timeout=timeout, headers={
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36",
        "Accept": "application/json"})


def fetch_earnings_day(day: date, get=_browser_get) -> dict:
    """Companies reporting on `day`, from Nasdaq's earnings calendar: {SYM: "bmo" | "amc" | "unknown"}
    (before the open, after the close, time not given)."""
    r = get(NASDAQ_EARNINGS_URL.format(day.isoformat()))
    if r.status_code != 200:
        raise MarketError(f"The earnings calendar is unavailable right now (HTTP {r.status_code}).")
    try:
        rows = ((r.json() or {}).get("data") or {}).get("rows") or []
    except ValueError:
        raise MarketError("The earnings calendar is unavailable right now.") from None
    out = {}
    for x in rows:
        sym = str(x.get("symbol") or "").strip().upper().replace("/", ".")
        if sym:
            out[sym] = WHEN.get(x.get("time"), "unknown")
    return out


NASDAQ_SURPRISE_URL = "https://api.nasdaq.com/api/company/{}/earnings-surprise"


def fetch_past_earnings(symbol: str, get=_browser_get) -> list[str]:
    """The dates of the last reports (Nasdaq gives 4), newest first, as YYYY-MM-DD."""
    sym = clean_symbol(symbol)
    r = get(NASDAQ_SURPRISE_URL.format(sym.replace(".", "-")))
    if r.status_code != 200:
        raise MarketError(f"Past earnings for {sym} are unavailable right now (HTTP {r.status_code}).")
    try:
        rows = ((((r.json() or {}).get("data") or {}).get("earningsSurpriseTable") or {}).get("rows")) or []
    except ValueError:
        raise MarketError(f"Past earnings for {sym} are unavailable right now.") from None
    out = []
    for x in rows:
        try:
            out.append(datetime.strptime(str(x.get("dateReported")), "%m/%d/%Y").date().isoformat())
        except ValueError:
            continue
    return out


def levels(bars: list[dict], price: float | None = None) -> dict:
    """What the simulator needs from the bars, each by a fixed rule:

        resistance   the lowest of the 20-day and 60-day highs that is above the price (None at new highs)
        support      the highest of the 20-day and 60-day lows that is below the price (None at new lows)
        atr          average true range, 14 days, in dollars
        hv           20-day realised volatility, a yearly rate (0.20 = 20%)
        avg_volume   20-day average volume (the latest bar left out)
        rel_volume   the latest bar's volume / avg_volume
    """
    price = price or bars[-1]["c"]
    past = bars[:-1]                              # completed days: today's bar is still forming
    highs = [max(b["h"] for b in past[-n:]) for n in (20, 60)]
    lows = [min(b["l"] for b in past[-n:]) for n in (20, 60)]
    above = [h for h in highs if h > price * 1.001]
    below = [lo for lo in lows if lo < price * 0.999]
    trs = [max(b["h"] - b["l"], abs(b["h"] - p["c"]), abs(b["l"] - p["c"])) for p, b in zip(bars[-15:-1], bars[-14:])]
    rets = [math.log(b["c"] / p["c"]) for p, b in zip(bars[-21:-1], bars[-20:])]
    mean = sum(rets) / len(rets)
    hv = math.sqrt(sum((x - mean) ** 2 for x in rets) / (len(rets) - 1) * 252)
    vols = [b["v"] for b in past[-20:] if b["v"]]
    avg_v = sum(vols) / len(vols) if vols else None
    return {"resistance": round(min(above), 2) if above else None, "support": round(max(below), 2) if below else None,
            "high20": round(highs[0], 2), "low20": round(lows[0], 2), "atr": round(sum(trs) / len(trs), 4),
            "hv": round(hv, 4), "avg_volume": round(avg_v) if avg_v else None,
            "rel_volume": round(bars[-1]["v"] / avg_v, 2) if avg_v and bars[-1]["v"] else None}


class Cache:
    """One fetch per key every `ttl` seconds, however many browser tabs ask. On a failed refresh the last
    good answer is served (marked stale) rather than nothing, and the source isn't asked again for `retry`
    seconds (at least 30): hammering a source that is refusing requests only makes it refuse longer."""

    def __init__(self, ttl: float, clock=time.monotonic, retry: float | None = None):
        self.ttl, self.clock = ttl, clock
        self.retry = retry if retry is not None else max(30.0, ttl)
        self._data: dict[str, tuple[float, object]] = {}
        self._fail: dict[str, tuple[float, MarketError]] = {}     # key -> (when it failed, the error)
        self._locks: dict[str, threading.Lock] = {}
        self._guard = threading.Lock()

    def get(self, key: str, make):
        with self._guard:
            lock = self._locks.setdefault(key, threading.Lock())
        with lock:
            hit = self._data.get(key)
            if hit and self.clock() - hit[0] < self.ttl:
                return hit[1], False
            fail = self._fail.get(key)
            if fail and self.clock() - fail[0] < self.retry:        # failed a moment ago: don't ask again yet
                if hit:
                    return hit[1], True
                raise fail[1]
            try:
                val = make()
            except MarketError as exc:
                self._fail[key] = (self.clock(), exc)
                if hit:
                    return hit[1], True
                raise
            self._fail.pop(key, None)
            self._data[key] = (self.clock(), val)
            return val, False

    def age(self, key: str) -> float | None:
        """Seconds since the copy held for `key` was fetched, or None."""
        hit = self._data.get(key)
        return None if hit is None else max(0.0, self.clock() - hit[0])


class Health:
    """How each data source is doing: the last time it answered, the last time it failed and why, and how many
    failures in a row. Up when its last answer was good."""

    def __init__(self, clock=time.time):
        self.clock = clock
        self._s: dict[str, dict] = {}
        self._lock = threading.Lock()

    def ok(self, source: str):
        with self._lock:
            s = self._s.setdefault(source, {"last_ok": None, "last_error": None, "error_at": None, "failures": 0})
            s["last_ok"], s["failures"] = self.clock(), 0

    def fail(self, source: str, error: str):
        with self._lock:
            s = self._s.setdefault(source, {"last_ok": None, "last_error": None, "error_at": None, "failures": 0})
            s["last_error"], s["error_at"], s["failures"] = error, self.clock(), s["failures"] + 1

    def track(self, source: str, fn):
        """fn, recording each call's outcome under `source`."""
        def wrapped(*a, **kw):
            try:
                out = fn(*a, **kw)
            except MarketError as exc:
                self.fail(source, str(exc))
                raise
            self.ok(source)
            return out
        return wrapped

    def snapshot(self) -> dict:
        with self._lock:
            return {k: {**v, "state": "down" if v["failures"] else "up"} for k, v in self._s.items()}
