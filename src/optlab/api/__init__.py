"""The whole server: the data routes and the page. No accounts, no orders.

    GET /api/chain/{symbol}          price, expirations (date, days left, how many contracts)
                                     (from Tastytrade, live, when a Tastytrade login is set up; else CBOE)
    GET /api/chain/{symbol}/{date}   the calls and puts of one expiration
    GET /api/bars/{symbol}           candles (?tf=) and the levels the simulator uses; ?days= adds stored history
    GET /api/candles                 what the candle store holds (candles.py: every intraday candle fetched is kept)
    GET /api/quotes?symbols=A,B      light quotes for the home page monitor (no option chain needed)
    GET /api/earnings?symbols=A,B    the next earnings report within two weeks (Nasdaq's calendar)
    GET /api/scan/{symbol}           one side's contracts across every expiration up to ?max_dte (the scanner)
    GET /api/source                  where option quotes come from, and any problem with the Tastytrade login
    GET /api/predictions             the prediction center's calls and results (PUT .../{symbol}/{slot} to make a
                                     call before its slot starts; PUT .../{symbol}/{slot}/result once it's over)
    GET /api/vol/{symbol}            are options cheap or expensive: IV against realised volatility, and the priced
                                     earnings move against past reports (each reading saved and graded)
    GET /api/context/{symbol}        past earnings dates and the SCORES signals saved for a ticker (timelapse markers)
    GET /api/scores                  the signal scorecard: every signal saved, graded, summed up per signal and
                                     timeframe (PUT /api/scores/signals to save signals as they happen)
    GET /api/version                 changes when a new version is installed: open pages reload themselves
    GET /api/health                  each data source (Yahoo candles and prices, CBOE or Tastytrade options, Nasdaq
                                     earnings): up or down, when it last answered, and the last error

Every price, candle and chain answer says where it came from (`source`) and how old the server's copy is (`age`,
seconds), and `stale` when a refresh failed and the last good copy is being served instead.

It answers only to localhost and your Tailscale name (OPTLAB_ALLOWED_HOSTS to change), so a web page you
happen to visit can't reach it through your browser.
"""
from __future__ import annotations

import hashlib
import os
import threading
import time
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo
from pathlib import Path

from fastapi import Body, FastAPI
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from .. import market
from .. import predictions as pred
from .. import scores as scores_mod
from .. import voledge
from .. import candles as candles_mod
from .. import tasty as tasty_mod

PKG = Path(__file__).resolve().parents[1]
WEB = PKG / "web"


def fingerprint(files) -> str:
    """A short hash of the files' names, sizes and modification times: it changes when any of them does."""
    h = hashlib.sha1()
    for f in sorted(files):
        try:
            st = f.stat()
        except OSError:
            continue
        h.update(f"{f.relative_to(PKG)}:{st.st_size}:{st.st_mtime_ns};".encode())
    return h.hexdigest()[:12]


def web_files():
    return [f for f in WEB.rglob("*") if f.is_file() and f.suffix in (".js", ".css", ".html")]
CSP = ("default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; "
       "object-src 'none'; base-uri 'self'; frame-ancestors 'none'")


NY = ZoneInfo("America/New_York")

def host_ok(host: str, allowed: list[str]) -> bool:
    h = host.strip().lower()
    h = h[1:h.index("]")] if h.startswith("[") and "]" in h else (h.split(":")[0] if h.count(":") == 1 else h)
    return any(h == a or (a.startswith("*.") and h.endswith(a[1:]) and len(h) > len(a) - 1) for a in allowed)


def create_app(fetch_chain=market.fetch_cboe, fetch_bars=market.fetch_bars, fetch_quote=market.fetch_quote,
               fetch_quotes=market.fetch_quotes, fetch_earnings_day=market.fetch_earnings_day,
               fetch_past_earnings=market.fetch_past_earnings, chain_ttl: float = 15, bars_ttl: float = 600, quote_ttl: float = 2,
               allowed_hosts: list[str] | None = None, tasty=None, predictions_path: Path | None = None,
               scores_path: Path | None = None, edges_path: Path | None = None, grade_every: float = 0,
               candles_path: Path | None = None, collect_every: float = 0) -> FastAPI:
    """`tasty`: a tasty.Tasty client for live option chains, "auto" to log in with the saved Tastytrade setup if
    there is one (python -m optlab.api does), or None for CBOE's delayed chains. `grade_every`: seconds between
    gradings of the saved signals in the background (0: only when /api/scores is asked). `collect_every`: seconds
    between background refreshes of the intraday candles of every symbol looked at in the last 30 days, so the candle
    store has no holes even on days the page isn't opened (0: only when the page asks)."""
    tasty_error = None
    health = market.Health()
    fetch_bars = health.track("Yahoo candles", fetch_bars)
    candle_store = candles_mod.Candles(candles_path or candles_mod.default_path())
    yahoo_bars = fetch_bars

    def fetch_bars(sym, tf="1d"):                   # every intraday candle fetched is kept (candles.py)
        b = yahoo_bars(sym, tf)
        try:
            candle_store.save(sym, tf, b)
        except Exception:                           # a broken store never costs the chart its candles
            pass
        return b
    fetch_quotes, fetch_quote = health.track("Yahoo prices", fetch_quotes), health.track("Yahoo prices", fetch_quote)
    fetch_chain = health.track("CBOE options", fetch_chain)
    fetch_earnings_day = health.track("Nasdaq earnings", fetch_earnings_day)
    fetch_past_earnings = health.track("Nasdaq earnings", fetch_past_earnings)
    t_summary = health.track("Tastytrade options", lambda t, sym: tasty_mod.summary(t, sym))
    t_expiration = health.track("Tastytrade options", lambda t, sym, d: tasty_mod.expiration(t, sym, d))
    if tasty == "auto":
        try:
            creds = tasty_mod.load_credentials()
            tasty = tasty_mod.Tasty(creds) if creds else None
        except market.MarketError as exc:
            tasty, tasty_error = None, str(exc)
            health.fail("Tastytrade options", tasty_error)
    allowed = allowed_hosts or [h.strip().lower() for h in os.environ.get(
        "OPTLAB_ALLOWED_HOSTS", "localhost,127.0.0.1,::1,*.ts.net").split(",") if h.strip()]
    app = FastAPI(title="optlab sim", docs_url=None, redoc_url=None, openapi_url=None)
    chains, quotes = market.Cache(chain_ttl), market.Cache(quote_ttl)
    live_sums, live_exps = market.Cache(chain_ttl), market.Cache(min(chain_ttl, 5))
    # The server code is fixed for the life of the process (a new version needs a restart); the page's files are
    # served from disk, so their part of the version is read on every request.
    server_version = fingerprint([f for f in PKG.rglob("*.py") if "__pycache__" not in f.parts])
    bars = {tf: market.Cache(min(ttl, bars_ttl)) for tf, (_, _, ttl) in market.TIMEFRAMES.items()}

    @app.middleware("http")
    async def guard(request, call_next):
        if not host_ok(request.headers.get("host", ""), allowed):
            return JSONResponse({"error": "This server doesn't answer to that host name."}, 400)
        if request.method not in ("GET", "HEAD", "OPTIONS"):
            # Writes come only from optlab's own page: a custom header (which another site's page can't send without
            # a CORS permission this server never gives) and, when the browser says where it came from, this host.
            # Behind a forwarder (GitHub Codespaces) the request can arrive as localhost while the page's origin is
            # the forwarded name: that counts as this host only when the forwarder's name is itself an allowed host.
            origin = request.headers.get("origin")
            fwd = request.headers.get("x-forwarded-host", "").split(",")[0].strip().lower()
            o = origin.split("://", 1)[-1].lower() if origin else ""
            same = not origin or o == request.headers.get("host", "").lower() or (fwd and o == fwd and host_ok(fwd, allowed))
            if request.headers.get("x-optlab") != "1" or not same:
                return JSONResponse({"error": "Changes are accepted only from optlab's own page."}, 403)
        resp = await call_next(request)
        resp.headers.update({"X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
                             "X-Frame-Options": "DENY", "Content-Security-Policy": CSP, "Cache-Control": "no-cache"})
        return resp

    @app.exception_handler(market.MarketError)
    async def market_error(request, exc):
        return JSONResponse({"error": str(exc)}, 502)

    @app.exception_handler(Exception)
    async def any_error(request, exc):          # never a stack trace in a response
        return JSONResponse({"error": "Something went wrong on the server."}, 500)

    def chain(symbol: str) -> tuple[dict, bool]:
        sym = market.clean_symbol(symbol)
        return chains.get(sym, lambda: market.parse_chain(fetch_chain(sym)))

    scans = market.Cache(20)

    @app.get("/api/scan/{symbol}")
    def scan(symbol: str, side: str = "calls", max_dte: int = 45):
        """Calls or puts across every expiration from today to max_dte days (up to 120), strikes within 25% of the
        price. From Tastytrade the first 10 such expirations are quoted (60 strikes around the price each)."""
        if side not in ("calls", "puts"):
            raise market.MarketError("side must be calls or puts.")
        sym, max_dte = market.clean_symbol(symbol), max(0, min(int(max_dte), 120))

        def build():
            if tasty:
                s, _ = live_sums.get(sym, lambda: t_summary(tasty, sym))
                exps = []
                for e in [x for x in s["expirations"] if 0 <= x["dte"] <= max_dte][:10]:
                    got, _ = live_exps.get(f"{sym}|{e['date']}", lambda d=e["date"]: t_expiration(tasty, sym, d))
                    exps.append(got)
                price, source = s["price"], "tastytrade"
            else:
                c, _ = chain(sym)
                exps, price, source = c["expirations"], c["price"], "cboe"
            return {"symbol": sym, "side": side, "price": price, "source": source, "max_dte": max_dte,
                    "rows": market.scan_rows(exps, side, price, max_dte)}

        out, stale = scans.get(f"{sym}|{side}|{max_dte}", build)
        return {**out, "stale": stale}

    @app.get("/api/source")
    def source():
        return {"options": "tastytrade" if tasty else "cboe", "error": tasty_error}

    @app.get("/api/chain/{symbol}")
    def chain_summary(symbol: str):
        if tasty:
            sym = market.clean_symbol(symbol)
            c, stale = live_sums.get(sym, lambda: t_summary(tasty, sym))
            return {**c, "stale": stale, "age": live_sums.age(sym)}
        c, stale = chain(symbol)
        return {**{k: v for k, v in c.items() if k != "expirations"}, "stale": stale, "age": chains.age(market.clean_symbol(symbol)),
                "expirations": [{"date": e["date"], "dte": e["dte"], "count": len(e["calls"]) + len(e["puts"])}
                                for e in c["expirations"]], "source": "cboe"}

    @app.get("/api/chain/{symbol}/{expiration}")
    def chain_expiration(symbol: str, expiration: str):
        if tasty:
            sym = market.clean_symbol(symbol)
            e, stale = live_exps.get(f"{sym}|{expiration}", lambda: t_expiration(tasty, sym, expiration))
            return {**e, "stale": stale, "age": live_exps.age(f"{sym}|{expiration}")}
        c, stale = chain(symbol)
        for e in c["expirations"]:
            if e["date"] == expiration:
                return {"symbol": c["symbol"], "price": c["price"], "change_pct": c["change_pct"], "as_of": c["as_of"],
                        "stale": stale, "age": chains.age(market.clean_symbol(symbol)), "source": "cboe", **e}
        raise market.MarketError(f"{c['symbol']} has no options expiring on {expiration}.")

    @app.get("/api/bars/{symbol}")
    def bars_route(symbol: str, tf: str = "1d", days: int = 0):
        """Bars on a timeframe (1m, 5m, 15m, 30m, 1h, 1d, 1w). `levels` always comes from the daily bars: the
        simulator's volatility and average volume are daily figures whatever the chart shows. `days`: on intraday
        timeframes, add the stored candles from up to that many calendar days back (the candle store keeps every
        candle fetched, so history grows past Yahoo's window); `stored` says how many came from the store."""
        sym = market.clean_symbol(symbol)
        if tf not in market.TIMEFRAMES:
            raise market.MarketError("Timeframe must be 1m, 5m, 15m, 30m, 1h, 1d or 1w.")
        daily, dstale = bars["1d"].get(sym, lambda: fetch_bars(sym, "1d"))
        if tf == "1d":
            b, stale, age = daily, dstale, bars["1d"].age(sym)
        else:
            b, stale = bars[tf].get(sym, lambda: market.weekly(daily) if tf == "1w" else fetch_bars(sym, tf))
            age = bars[tf].age(sym)
        stored = 0
        if days > 0 and tf in candles_mod.STORED and b:
            since = (date.fromisoformat(b[-1]["d"][:10]) - timedelta(days=min(days, 3660))).isoformat()
            try:
                older = candle_store.before(sym, tf, b[0]["d"], since)
            except Exception:
                older = []
            b, stored = older + b, len(older)
        return {"symbol": sym, "tf": tf, "bars": b, "levels": market.levels(daily), "source": "Yahoo",
                "age": round(age, 1) if age is not None else None, "stale": stale, "stored": stored}

    @app.get("/api/candles")
    def candles_summary():
        """What the candle store holds: {sym: {tf: {first, last, n}}}."""
        return candle_store.summary()

    if collect_every > 0:
        def collector():
            while True:
                time.sleep(collect_every)
                try:
                    recent = (datetime.now(NY).date() - timedelta(days=30)).isoformat()
                    for sym in candle_store.symbols(recent):
                        for tf in candles_mod.STORED:
                            try:
                                bars[tf].get(sym, lambda: fetch_bars(sym, tf))
                            except Exception:
                                pass
                            time.sleep(1)       # gently: one request a second
                except Exception:
                    pass
        threading.Thread(target=collector, name="optlab-candles", daemon=True).start()

    # Earnings dates for the next two weeks of weekdays, loaded in the background (the calendar answers one day at a
    # time, a couple of seconds each) and kept for 6 hours.
    earn: dict = {"days": {}, "loading": False}
    earn_lock = threading.Lock()

    def earnings_days(today: date) -> list[date]:
        out, d = [], today
        while len(out) < 10:
            if d.weekday() < 5:
                out.append(d)
            d += timedelta(days=1)
        return out

    def load_earnings(days):
        try:
            for d in days:
                try:
                    got = fetch_earnings_day(d)
                except market.MarketError:
                    continue
                with earn_lock:
                    earn["days"][d] = (time.monotonic(), got)
        finally:
            earn["loading"] = False

    @app.get("/api/earnings")
    def earnings_route(symbols: str = ""):
        """The next earnings report within two weeks for each symbol: {SYM: {date, when: bmo | amc | unknown}}.
        `loading` is true while the calendar is still being read; symbols without a report in the window are left out."""
        today = datetime.now(ZoneInfo("America/New_York")).date()
        days = earnings_days(today)
        with earn_lock:
            stale = [d for d in days if d not in earn["days"] or time.monotonic() - earn["days"][d][0] > 6 * 3600]
            if stale and not earn["loading"]:
                earn["loading"] = True
                threading.Thread(target=load_earnings, args=(stale,), daemon=True).start()
            known = {d: earn["days"][d][1] for d in days if d in earn["days"]}
        want = {market.clean_symbol(s) for s in symbols.split(",") if s.strip()} if symbols.strip() else set()
        out = {}
        for d in sorted(known):
            for sym, when in known[d].items():
                if sym in want and sym not in out:
                    out[sym] = {"date": d.isoformat(), "when": when}
        return {"earnings": out, "loading": earn["loading"], "days": len(known), "through": days[-1].isoformat()}

    store = pred.Store(predictions_path or pred.default_path())

    @app.get("/api/predictions")
    def predictions_all():
        return store.all()

    @app.put("/api/predictions/{symbol}/{slot}")
    def predictions_set(symbol: str, slot: str, body: dict = Body(...)):
        try:
            entry = store.set_call(symbol, slot, body.get("call"), body.get("note", ""))
        except pred.SlotError as exc:
            return JSONResponse({"error": str(exc)}, 409)
        return {"entry": entry}

    @app.put("/api/predictions/{symbol}")
    def predictions_batch(symbol: str, body: dict = Body(...)):
        try:
            return store.apply(symbol, body.get("changes"))
        except pred.SlotError as exc:
            return JSONResponse({"error": str(exc)}, 409)

    @app.put("/api/predictions/{symbol}/drawing/{week}")
    def predictions_drawing(symbol: str, week: str, body: dict = Body(...)):
        try:
            return {"drawing": store.set_drawing(symbol, week, body.get("points"))}
        except pred.SlotError as exc:
            return JSONResponse({"error": str(exc)}, 409)

    @app.put("/api/predictions/{symbol}/{slot}/result")
    def predictions_result(symbol: str, slot: str, body: dict = Body(...)):
        try:
            entry = store.set_result(symbol, slot, body)
        except pred.SlotError as exc:
            return JSONResponse({"error": str(exc)}, 409)
        return {"entry": entry}

    # The signal scorecard (scores.py): the page saves each signal as it happens; the server grades them on the
    # same cached bars the charts use, so grading adds little traffic of its own.
    scorebook = scores_mod.Scores(scores_path or scores_mod.default_path())
    grade_lock = threading.Lock()

    edgebook = voledge.Edges(edges_path or voledge.default_path())

    def grade_scores() -> int:
        if not grade_lock.acquire(blocking=False):
            return 0
        try:
            bars_for = lambda sym, tf: bars[tf].get(sym, lambda: fetch_bars(sym, tf))[0]
            return scores_mod.grade_open(scorebook, bars_for) + voledge.grade_open(edgebook, lambda sym: bars_for(sym, "1d"))
        finally:
            grade_lock.release()

    app.state.grade_scores = grade_scores
    if grade_every > 0:
        def grader():
            while True:
                time.sleep(grade_every)
                try:
                    grade_scores()
                except Exception:       # a bad round must not stop the next one
                    pass
        threading.Thread(target=grader, name="optlab-grader", daemon=True).start()

    @app.put("/api/scores/signals")
    def scores_add(body: dict = Body(...)):
        return scorebook.add(body.get("signals"))

    @app.get("/api/context/{symbol}")
    def context_route(symbol: str):
        """What to mark on the timelapse's time axis for one ticker: its past earnings reports (Nasdaq, newest first;
        empty if Nasdaq doesn't answer) and the signals SCORES saved for it ({t, tf, key, word, dir, outcome})."""
        sym = market.clean_symbol(symbol)
        try:
            earnings = past_earn.get(sym, lambda: fetch_past_earnings(sym))[0]
        except market.MarketError:
            earnings = []
        with scorebook.lock:
            sigs = [{"t": x["t"], "tf": x["tf"], "key": x["key"], "word": x.get("word", ""), "dir": x["dir"],
                     "outcome": (x.get("result") or {}).get("outcome")} for x in scorebook.data["signals"] if x["sym"] == sym]
        return {"symbol": sym, "earnings": earnings, "signals": sigs[-500:]}

    @app.get("/api/scores")
    def scores_all():
        return {**scorebook.summary(), "edges": edgebook.summary()}

    # Are options cheap or expensive (voledge.py): IV against realised volatility, and the priced earnings move
    # against past reports. Each reading is saved to be graded, like the signals.
    past_earn = market.Cache(24 * 3600)
    vols = market.Cache(60)

    def exp_chain(sym: str, d: str) -> dict:
        return chain_expiration(sym, d)

    @app.get("/api/vol/{symbol}")
    def vol_route(symbol: str):
        sym = market.clean_symbol(symbol)

        def build():
            s = chain_summary(sym)
            price, exps = s["price"], [e for e in s["expirations"] if e["dte"] >= 0]
            daily = bars["1d"].get(sym, lambda: fetch_bars(sym, "1d"))[0]
            iv, src = s.get("iv30"), "30-day IV"
            if not iv:
                near = [e for e in exps if e["dte"] >= 7]
                pick = min(near, key=lambda e: abs(e["dte"] - 30)) if near else None
                a = voledge.atm(exp_chain(sym, pick["date"]), price) if pick else None
                iv, src = (a["iv"], f"at-the-money IV, {pick['date']}") if a and a["iv"] else (None, "none")
            nxt = earnings_route(sym)["earnings"].get(sym)
            ech, past = None, []
            if nxt:
                after = [e for e in exps if e["date"] > nxt["date"] or (e["date"] == nxt["date"] and nxt["when"] == "bmo")]
                if after:
                    ech = exp_chain(sym, after[0]["date"])
                try:
                    past = past_earn.get(sym, lambda: fetch_past_earnings(sym))[0]
                except market.MarketError:
                    past = []
            return voledge.read(sym, price, daily, iv, src, datetime.now(NY), nxt, ech, past)

        r, stale = vols.get(sym, build)
        if not stale:
            edgebook.record(r)
        return {**r, "stale": stale}

    @app.get("/api/version")
    def version():
        """The open page asks this every minute and reloads itself when it changes."""
        return {"version": f"{server_version}-{fingerprint(web_files())}"}

    live: dict[str, tuple[float, dict]] = {}
    live_lock, fetch_lock = threading.Lock(), threading.Lock()
    retry_at: dict[str, float] = {}            # a ticker whose own quote failed: not asked again before this time
    SINGLE_MAX = 3                             # at most this many one-by-one quotes per request when the batch fails

    @app.get("/api/quotes")
    def quotes_route(symbols: str = ""):
        """Live quotes: ?symbols=SPY,QQQ,NVDA (up to 40). The open page asks every few seconds, so tickers are
        fetched together in one batch request and reused for `quote_ttl` seconds, however many pages ask. A ticker
        the batch doesn't know is tried on its own (a few per request, each at most every 30 s); one bad ticker
        doesn't fail the rest. Only one fetch runs at a time and nobody waits for it: a request that finds one
        running answers with what is held. Each quote has `age` (seconds since fetched), `time` (the last trade,
        epoch seconds), `source` and `stale`."""
        want, out = [], {}
        for raw in [x for x in symbols.split(",") if x.strip()][:40]:
            try:
                want.append(market.clean_symbol(raw))
            except market.MarketError as exc:
                out[raw.strip().upper()[:12]] = {"error": str(exc)}
        want = list(dict.fromkeys(want))
        now = time.monotonic()
        with live_lock:
            missing = [s for s in want if s not in live or now - live[s][0] >= quote_ttl]
        if missing and fetch_lock.acquire(blocking=False):
            try:
                try:
                    got = fetch_quotes(missing)
                except market.MarketError:
                    got = {}
                singles = [s for s in missing if s not in got and retry_at.get(s, 0) <= now][:SINGLE_MAX]
                for s in singles:
                    try:
                        got[s], _ = quotes.get(s, lambda s=s: fetch_quote(s))
                    except market.MarketError as exc:
                        retry_at[s] = now + 30
                        if s not in live:
                            out[s] = {"error": str(exc)}
                with live_lock:
                    for s, q in got.items():
                        live[s] = (now, q)
            finally:
                fetch_lock.release()
        now = time.monotonic()
        with live_lock:
            for s in want:
                if s in live and s not in out:
                    at, q = live[s]
                    out[s] = {**q, "source": "Yahoo", "age": round(now - at, 1), "stale": now - at > max(quote_ttl * 5, 30)}
                elif s not in out:
                    out[s] = {"error": "No quote yet."}
        return {"quotes": out}

    @app.get("/api/health")
    def health_route():
        """Each data source: up or down, when it last answered (epoch seconds), its last error, failures in a row."""
        return {"now": time.time(), "sources": health.snapshot(), "options": "tastytrade" if tasty else "cboe"}

    @app.get("/api/{rest:path}")
    def no_route(rest: str):
        return JSONResponse({"error": "No such route."}, 404)

    app.mount("/static", StaticFiles(directory=WEB), name="static")

    @app.get("/")
    def index():
        return FileResponse(WEB / "index.html")

    return app
