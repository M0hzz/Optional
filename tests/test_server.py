"""The data side: CBOE chain parsing, levels from bars, the cache, and the three routes."""
import sys
from datetime import date
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from optlab import market  # noqa: E402
from optlab.api import create_app, host_ok  # noqa: E402

TODAY = date(2026, 11, 10)


def opt(sym, bid, ask, last=0.0, when=None, **kw):
    return {"option": sym, "bid": bid, "ask": ask, "iv": 0.2, "open_interest": 10.0, "volume": 5.0, "delta": 0.4,
            "theta": -0.02, "last_trade_price": last, "last_trade_time": when, **kw}


PAYLOAD = {"timestamp": "2026-11-10 16:00:00", "data": {
    "symbol": "IWM", "current_price": 278.8, "prev_day_close": 282.5, "price_change": -3.7,
    "price_change_percent": -1.31, "iv30": 19.8, "options": [
        opt("B1IWM261117C00280000", 1.0, 1.1),                       # adjusted contract: left out
        opt("IWM261117C00280000", 2.9, 3.0, 2.95, "2026-11-10T15:59:00"),
        opt("IWM261117P00280000", 3.9, 4.1, delta=-0.6),
        opt("IWM261117C00285000", 0.0, 0.0, 0.5, "2026-11-09T10:00:00"),   # no quote: the last trade stands in
        opt("IWM261117C00290000", 0.0, 0.0),                        # never traded, no quote: no price
        opt("IWM261106C00280000", 1.0, 1.1),                         # already expired: left out
        opt("IWM261218C00280000", 6.0, 6.2)]}}


def bars(n=70, start=100.0):
    out = []
    for i in range(n):
        c = start + i * 0.5 + (3 if i % 7 == 0 else 0)
        out.append({"d": f"d{i}", "o": c - 0.2, "h": c + 1, "l": c - 1, "c": c, "v": 1000 + 10 * i})
    return out


def test_chain_parsing():
    c = market.parse_chain(PAYLOAD, TODAY)
    assert c["symbol"] == "IWM" and c["price"] == 278.8 and c["iv30"] == pytest.approx(0.198)
    assert [(e["date"], e["dte"]) for e in c["expirations"]] == [("2026-11-17", 7), ("2026-12-18", 38)]
    calls = c["expirations"][0]["calls"]
    assert [r["strike"] for r in calls] == [280.0, 285.0, 290.0]
    assert calls[0]["mid"] == 2.95 and calls[1]["mid"] == 0.5 and calls[2]["mid"] is None
    assert c["expirations"][0]["puts"][0]["delta"] == -0.6
    with pytest.raises(market.MarketError):
        market.parse_chain({"data": {"symbol": "X", "current_price": 5, "options": []}}, TODAY)


def test_symbols_and_fetch_retry():
    assert market.clean_symbol("brk-b") == "BRK.B" and market.clean_symbol("^spx") == "SPX"
    with pytest.raises(market.MarketError):
        market.clean_symbol("  ")

    class R:
        def __init__(self, status):
            self.status_code = status

        def json(self):
            return PAYLOAD
    seen = []

    def flaky(url):
        seen.append(url)
        return R(429 if len(seen) < 3 else 200)
    assert market.fetch_cboe("iwm", get=flaky, pause=0) is PAYLOAD and len(seen) == 3
    index = []

    def only_index(url):
        index.append(url)
        return R(200 if "/_SPX." in url else 403)
    assert market.fetch_cboe("SPX", get=only_index, pause=0) is PAYLOAD and len(index) == 2
    with pytest.raises(market.MarketError, match="Check the ticker"):
        market.fetch_cboe("NOPE", get=lambda url: R(403), pause=0)
    blocked = R(403)
    blocked.text = "<title>Attention Required! | Cloudflare</title>"
    with pytest.raises(market.MarketError, match="refusing requests"):         # the firewall isn't "no such ticker"
        market.fetch_cboe("SPY", get=lambda url: blocked, pause=0)
    with pytest.raises(market.MarketError, match="busy"):
        market.fetch_cboe("IWM", get=lambda url: R(429), pause=0, retries=1)


def test_levels_follow_their_rules():
    b = bars()
    lv = market.levels(b, price=b[-1]["c"])
    assert lv["resistance"] == max(x["h"] for x in b[-21:-1]) and lv["support"] == max(
        min(x["l"] for x in b[-21:-1]), min(x["l"] for x in b[-61:-1]))
    assert lv["atr"] > 0 and 0 < lv["hv"] < 2 and lv["rel_volume"] == pytest.approx(b[-1]["v"] / lv["avg_volume"], abs=0.01)
    assert market.levels(b, price=999)["resistance"] is None and market.levels(b, price=1)["support"] is None


def test_cache_serves_the_last_good_answer_when_a_refresh_fails():
    now = [0.0]
    cache, calls = market.Cache(10, clock=lambda: now[0]), []

    def make():
        calls.append(1)
        if len(calls) == 2:
            raise market.MarketError("down")
        return len(calls)
    assert cache.get("a", make) == (1, False) and cache.get("a", make) == (1, False) and len(calls) == 1
    now[0] = 11
    assert cache.get("a", make) == (1, True)                 # refresh failed: stale, not an error
    now[0] = 20
    assert cache.get("a", make) == (1, True) and len(calls) == 2, "failed 9 s ago: the source isn't asked again yet"
    assert cache.age("a") == 20
    now[0] = 42
    assert cache.get("a", make) == (3, False)                # 31 s after the failure: asked again
    with pytest.raises(market.MarketError):
        market.Cache(10).get("b", lambda: (_ for _ in ()).throw(market.MarketError("down")))


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(market, "date", type("D", (date,), {"today": classmethod(lambda cls: TODAY)}))
    app = create_app(fetch_chain=lambda s: PAYLOAD, fetch_bars=lambda s, tf="1d": bars())
    return TestClient(app, base_url="http://127.0.0.1:8600", raise_server_exceptions=False)


def test_routes(client):
    s = client.get("/api/chain/iwm").json()
    assert s["symbol"] == "IWM" and s["expirations"][0] == {"date": "2026-11-17", "dte": 7, "count": 4} and "calls" not in s
    e = client.get("/api/chain/IWM/2026-11-17").json()
    assert e["price"] == 278.8 and len(e["calls"]) == 3 and e["calls"][0]["occ"] == "IWM261117C00280000"
    r = client.get("/api/chain/IWM/2030-01-01")
    assert r.status_code == 502 and "no options expiring" in r.json()["error"]
    b = client.get("/api/bars/IWM").json()
    assert len(b["bars"]) == 70 and b["levels"]["atr"] > 0
    assert client.get("/api/nope").status_code == 404
    page = client.get("/")
    assert page.status_code == 200 and "script-src 'self'" in page.headers["content-security-policy"]
    assert client.get("/static/sim.js").status_code == 200 and client.get("/static/../market.py").status_code == 404
    sc = client.get("/api/scan/IWM?side=calls&max_dte=10").json()            # the CBOE chain, flattened
    assert sc["source"] == "cboe" and [(x["exp"], x["strike"]) for x in sc["rows"]] == [("2026-11-17", 280.0)]
    assert len(client.get("/api/scan/IWM?side=calls&max_dte=60").json()["rows"]) == 2      # + the Dec expiration
    assert client.get("/api/scan/IWM?side=puts&max_dte=60").json()["rows"][0]["delta"] == -0.6


def test_timeframes(client):
    b = bars(70)
    for i, x in enumerate(b):                                  # real dates: 14 weeks of weekdays from Mon 2026-08-03
        x["d"] = (date(2026, 8, 3) + __import__("datetime").timedelta(days=i + 2 * (i // 5))).isoformat()
    w = market.weekly(b)
    assert len(w) == 14 and w[0]["d"] == "2026-08-03" and w[1]["d"] == "2026-08-10"
    assert w[0]["o"] == b[0]["o"] and w[0]["c"] == b[4]["c"] and w[0]["h"] == max(x["h"] for x in b[:5])
    assert w[0]["l"] == min(x["l"] for x in b[:5]) and w[0]["v"] == sum(x["v"] for x in b[:5])

    class R:
        status_code = 200

        def __init__(self, n):
            self.n = n

        def json(self):
            t0 = 1794407400                                    # 2026-11-11 14:30 UTC = 09:30 New York
            ts = [t0 + 300 * i for i in range(self.n)]
            q = {k: [100.0 + i for i in range(self.n)] for k in ("open", "high", "low", "close")}
            q["volume"] = [10] * self.n
            q["close"][3] = None                               # a hole in the data is skipped
            ts.append(ts[-1] + 60)                             # Yahoo's off-grid "price right now" row
            for k in q:
                q[k].append(q[k][-1])
            return {"chart": {"result": [{"meta": {"exchangeTimezoneName": "America/New_York"}, "timestamp": ts,
                                          "indicators": {"quote": [q]}}]}}
    seen = []
    got = market.fetch_bars("iwm", "5m", get=lambda url: (seen.append(url), R(40))[1])
    assert "interval=5m" in seen[0] and "range=10d" in seen[0]
    assert got[0]["d"] == "2026-11-11T09:30" and got[1]["d"] == "2026-11-11T09:35" and len(got) == 39
    with pytest.raises(market.MarketError, match="Timeframe"):
        market.fetch_bars("iwm", "3m")

    calls = []
    app = create_app(fetch_chain=lambda s: PAYLOAD, fetch_bars=lambda s, tf="1d": (calls.append(tf), b)[1])
    c = TestClient(app, base_url="http://127.0.0.1:8600")
    wk = c.get("/api/bars/IWM?tf=1w").json()
    assert wk["tf"] == "1w" and len(wk["bars"]) == 14 and wk["levels"]["atr"] > 0 and calls == ["1d"]   # built from daily
    assert c.get("/api/bars/IWM?tf=5m").json()["tf"] == "5m" and calls == ["1d", "5m"]
    assert c.get("/api/bars/IWM").json()["tf"] == "1d" and calls == ["1d", "5m"]                         # cached
    assert c.get("/api/bars/IWM?tf=2h").status_code == 502


def test_quotes(client):
    class R:
        status_code = 200

        def json(self):
            day = 86400
            t = 1794407400                                    # 2026-11-11 14:30 UTC
            return {"chart": {"result": [{"meta": {"regularMarketPrice": 176.94, "regularMarketTime": t + 3600,
                                                   "regularMarketVolume": 1000, "shortName": "NVIDIA Corporation"},
                                          "timestamp": [t - 2 * day, t - day, t],
                                          "indicators": {"quote": [{"close": [178.67, 168.89, 176.94]}]}}]}}
    q = market.fetch_quote("nvda", get=lambda url: R())
    assert q["symbol"] == "NVDA" and q["price"] == 176.94 and q["prev_close"] == 168.89
    assert q["change_pct"] == pytest.approx(4.77, abs=0.01) and q["day"] == "2026-11-11" and q["name"].startswith("NVIDIA")
    seen = []
    market.fetch_quote("nasdaq", get=lambda url: (seen.append(url), R())[1])
    assert "%5EIXIC" in seen[0] or "^IXIC" in seen[0]

    def fake(sym):
        if sym == "BAD":
            raise market.MarketError("No quote for BAD. Check the ticker.")
        return {"symbol": sym, "price": 1.0, "change_pct": 0.5}
    batches = []

    def batch(syms):
        batches.append(list(syms))
        return {s: {"symbol": s, "price": 2.0, "change_pct": 1.0} for s in syms if s in ("SPY", "QQQ")}
    app = create_app(fetch_chain=lambda s: PAYLOAD, fetch_bars=lambda s, tf="1d": bars(), fetch_quote=fake, fetch_quotes=batch)
    c = TestClient(app, base_url="http://127.0.0.1:8600")
    out = c.get("/api/quotes?symbols=spy,BAD,brk-b,qqq,,").json()["quotes"]
    assert out["SPY"]["price"] == 2.0 and out["QQQ"]["price"] == 2.0           # from the one batch request
    assert out["BRK.B"]["price"] == 1.0 and out["BRK.B"]["stale"] is False      # not in the batch: fetched on its own
    assert "Check the ticker" in out["BAD"]["error"]
    assert batches == [["SPY", "BAD", "BRK.B", "QQQ"]]
    c.get("/api/quotes?symbols=SPY,QQQ")
    assert len(batches) == 1                                                     # reused within the 2 s window
    assert c.get("/api/quotes").json() == {"quotes": {}}

    class Spark:
        status_code = 200

        def json(self):
            meta = lambda p, prev: {"regularMarketPrice": p, "chartPreviousClose": prev, "regularMarketTime": 1794857357,
                                    "exchangeTimezoneName": "America/New_York", "shortName": "x", "regularMarketVolume": 5}
            return {"spark": {"result": [{"symbol": "SPY", "response": [{"meta": meta(740.19, 754.37)}]},
                                         {"symbol": "^IXIC", "response": [{"meta": meta(24551.92, 25136.27)}]},
                                         {"symbol": "BRK-B", "response": [{"meta": meta(590.63, 592.94)}]},
                                         {"symbol": "JUNK", "response": []}]}}
    urls = []
    q = market.fetch_quotes(["spy", "nasdaq", "brk.b"], get=lambda url: (urls.append(url), Spark())[1])
    assert set(q) == {"SPY", "NASDAQ", "BRK.B"} and len(urls) == 1 and "%5EIXIC" in urls[0] and "BRK-B" in urls[0]
    assert q["SPY"]["change_pct"] == pytest.approx(-1.88, abs=0.01) and q["SPY"]["day"] == "2026-11-16" and q["SPY"]["time"] == 1794857357


def test_only_known_hosts_and_no_stack_traces(client):
    assert client.get("/api/chain/IWM", headers={"Host": "evil.example"}).status_code == 400
    assert client.get("/api/chain/IWM", headers={"Host": "box.tail1234.ts.net"}).status_code == 200
    assert host_ok("[::1]:8600", ["::1"]) and not host_ok("ts.net", ["*.ts.net"]) and not host_ok("evilts.net", ["*.ts.net"])
    boom = TestClient(create_app(fetch_chain=lambda s: 1 / 0, fetch_bars=lambda s, tf="1d": bars()),
                      base_url="http://127.0.0.1:8600", raise_server_exceptions=False)
    r = boom.get("/api/chain/IWM")
    assert r.status_code == 500 and "division" not in r.text and "Traceback" not in r.text


def test_behind_a_forwarder_like_codespaces(tmp_path, monkeypatch):
    monkeypatch.setattr(market, "date", type("D", (date,), {"today": classmethod(lambda cls: TODAY)}))
    app = create_app(fetch_chain=lambda s: PAYLOAD, fetch_bars=lambda s, tf="1d": bars(),
                     allowed_hosts=["localhost", "127.0.0.1", "*.app.github.dev"])
    c = TestClient(app, base_url="http://localhost")
    name = "fluffy-space-x9-8600.app.github.dev"
    assert c.get("/api/chain/IWM", headers={"Host": name}).status_code == 200, "the forwarded name answers when allowed"
    sig = {"key": "vwap", "sym": "SPY", "tf": "5m", "dir": 1, "at": "2026-12-15T10:00", "price": 600.0, "atr": 1.0}
    put = lambda **h: c.put("/api/scores/signals", json={"signals": [sig]}, headers={"x-optlab": "1", **h}).status_code
    assert put(origin=f"https://{name}", **{"x-forwarded-host": name}) == 200, "arrives as localhost, page on the forwarded name"
    assert put(origin="https://evil.example", **{"x-forwarded-host": "evil.example"}) == 403, "a forwarded name not allowed"
    assert put(origin="https://evil.example") == 403


def test_version_changes_when_the_page_files_do(client, tmp_path, monkeypatch):
    import optlab.api as api_mod

    v1 = client.get("/api/version").json()["version"]
    assert client.get("/api/version").json()["version"] == v1 and len(v1) == 25
    web = tmp_path / "web"
    web.mkdir()
    (web / "app.js").write_text("one")
    monkeypatch.setattr(api_mod, "PKG", tmp_path)
    monkeypatch.setattr(api_mod, "WEB", web)
    a = client.get("/api/version").json()["version"]
    (web / "app.js").write_text("two, longer")
    b = client.get("/api/version").json()["version"]
    assert a != b and a.split("-")[0] == b.split("-")[0]          # only the page part moved


def test_earnings(monkeypatch):
    class R:
        status_code = 200

        def __init__(self, rows):
            self.rows = rows

        def json(self):
            return {"data": {"rows": self.rows}}
    got = market.fetch_earnings_day(date(2026, 11, 17), get=lambda url: R([
        {"symbol": "NVDA", "time": "time-after-hours"}, {"symbol": "HD", "time": "time-pre-market"},
        {"symbol": "BRK/B", "time": "time-not-supplied"}]))
    assert got == {"NVDA": "amc", "HD": "bmo", "BRK.B": "unknown"}

    import threading as th
    calls = []

    def day(d):
        calls.append(d)
        return {"NVDA": "amc"} if d.weekday() == 1 else {"WMT": "bmo"} if d.weekday() == 3 else {}
    app = create_app(fetch_chain=lambda s: PAYLOAD, fetch_bars=lambda s, tf="1d": bars(), fetch_earnings_day=day)
    c = TestClient(app, base_url="http://127.0.0.1:8600")
    first = c.get("/api/earnings?symbols=nvda,wmt,spy").json()
    for t in th.enumerate():                                    # let the background read finish
        if t is not th.current_thread() and t.daemon:
            t.join(timeout=5)
    out = c.get("/api/earnings?symbols=nvda,wmt,spy").json()
    assert first["loading"] in (True, False) and out["loading"] is False and out["days"] == 10
    assert set(out["earnings"]) == {"NVDA", "WMT"}
    assert out["earnings"]["NVDA"]["when"] == "amc" and date.fromisoformat(out["earnings"]["NVDA"]["date"]).weekday() == 1
    assert len(calls) == 10                                     # read once, then kept
    c.get("/api/earnings?symbols=nvda")
    assert len(calls) == 10


def test_cache_waits_before_retrying_a_source_with_nothing_to_fall_back_on():
    now, calls = [0.0], []
    cache = market.Cache(10, clock=lambda: now[0])

    def down():
        calls.append(1)
        raise market.MarketError("HTTP 429")
    for _ in range(3):
        with pytest.raises(market.MarketError, match="429"):
            cache.get("x", down)
    assert len(calls) == 1
    now[0] = 31
    with pytest.raises(market.MarketError):
        cache.get("x", down)
    assert len(calls) == 2


def test_network_failures_are_market_errors(monkeypatch):
    import requests

    def boom(*a, **kw):
        raise requests.ConnectionError("no route")
    monkeypatch.setattr(requests, "get", boom)
    with pytest.raises(market.MarketError, match="Couldn't reach query1.finance.yahoo.com"):
        market._get("https://query1.finance.yahoo.com/v8/finance/chart/SPY")


def test_health_tracks_each_source():
    now = [100.0]
    h = market.Health(clock=lambda: now[0])
    good = h.track("Yahoo prices", lambda: 1)
    bad = h.track("CBOE options", lambda: (_ for _ in ()).throw(market.MarketError("HTTP 403")))
    assert good() == 1
    with pytest.raises(market.MarketError):
        bad()
    snap = h.snapshot()
    assert snap["Yahoo prices"]["state"] == "up" and snap["Yahoo prices"]["last_ok"] == 100
    assert snap["CBOE options"] == {"state": "down", "last_ok": None, "last_error": "HTTP 403", "error_at": 100, "failures": 1}


def test_answers_say_where_they_came_from_and_how_old(client):
    b = client.get("/api/bars/IWM?tf=1d").json()
    assert b["source"] == "Yahoo" and b["stale"] is False and b["age"] is not None and b["age"] < 5
    c = client.get("/api/chain/IWM").json()
    assert c["source"] == "cboe" and c["age"] is not None
    h = client.get("/api/health").json()
    assert h["sources"]["Yahoo candles"]["state"] == "up" and h["sources"]["CBOE options"]["state"] == "up"


def test_quotes_dont_hammer_yahoo_when_its_batch_fails():
    calls = []

    def batch(syms):
        raise market.MarketError("HTTP 429")

    def single(s):
        calls.append(s)
        raise market.MarketError("HTTP 429")
    app = create_app(fetch_chain=lambda s: PAYLOAD, fetch_bars=lambda s, tf="1d": bars(), fetch_quotes=batch, fetch_quote=single)
    c = TestClient(app, base_url="http://127.0.0.1:8600")
    syms = ",".join(f"T{i}" for i in range(10))
    for _ in range(6):
        c.get(f"/api/quotes?symbols={syms}")
    assert len(calls) == 10, "3 per request at most, and each ticker once per 30 s"
    assert c.get("/api/health").json()["sources"]["Yahoo prices"]["state"] == "down"


def test_candle_store_grows_history(tmp_path):
    from optlab import candles

    def mins(day, n, start=100.0):
        return [{"d": f"{day}T{9 + (30 + k) // 60:02d}:{(30 + k) % 60:02d}", "o": start, "h": start + 1, "l": start - 1,
                 "c": start + k / 100, "v": 1000 + k} for k in range(n)]

    window = {"now": mins("2026-12-01", 30)}
    app = create_app(fetch_chain=lambda s: PAYLOAD,
                     fetch_bars=lambda s, tf="1d": bars() if tf == "1d" else window["now"],
                     candles_path=tmp_path / "c.db")
    c = TestClient(app, base_url="http://localhost")
    first = c.get("/api/bars/SPY?tf=1m").json()
    assert len(first["bars"]) == 30 and first["stored"] == 0
    # a day later Yahoo's window has moved on; a forming candle from before is corrected when seen again
    window["now"] = mins("2026-12-02", 30, 105)
    app2 = create_app(fetch_chain=lambda s: PAYLOAD,
                      fetch_bars=lambda s, tf="1d": bars() if tf == "1d" else window["now"],
                      candles_path=tmp_path / "c.db")
    c2 = TestClient(app2, base_url="http://localhost")
    assert len(c2.get("/api/bars/SPY?tf=1m").json()["bars"]) == 30, "by default just Yahoo's window"
    r = c2.get("/api/bars/SPY?tf=1m&days=10").json()
    assert r["stored"] == 30 and len(r["bars"]) == 60
    assert [b["d"] for b in r["bars"]] == sorted(b["d"] for b in r["bars"])
    assert r["bars"][0]["d"] == "2026-12-01T09:30" and r["bars"][30]["d"] == "2026-12-02T09:30"
    assert c2.get("/api/candles").json()["SPY"]["1m"]["n"] == 60
    assert "1d" not in c2.get("/api/candles").json()["SPY"], "daily candles aren't stored: Yahoo keeps 5 years"
    store = candles.Candles(tmp_path / "c.db")
    store.save("SPY", "1m", [{**window["now"][0], "c": 999.0}])
    assert store.before("SPY", "1m", "2026-12-03")[30]["c"] == 999.0, "a candle seen again replaces the stored one"


def test_context_for_the_timelapse(tmp_path):
    import time as _t
    app = create_app(fetch_chain=lambda s: PAYLOAD, fetch_bars=lambda s, tf="1d": bars(),
                     fetch_past_earnings=lambda s: ["2026-10-30", "2026-07-31"], scores_path=tmp_path / "s.json")
    c = TestClient(app, base_url="http://localhost")
    now = int(_t.time() * 1000)
    sig = {"sym": "SPY", "tf": "5m", "key": "vwap", "dir": 1, "t": now, "entry": 100, "atr": 1, "word": "VWAP green"}
    assert c.put("/api/scores/signals", json={"signals": [sig, {**sig, "sym": "QQQ"}]}, headers={"x-optlab": "1"}).json()["added"] == 2
    r = c.get("/api/context/spy").json()
    assert r["earnings"] == ["2026-10-30", "2026-07-31"]
    assert [(s["key"], s["dir"], s["t"]) for s in r["signals"]] == [("vwap", 1, now)], "only this ticker's signals"
