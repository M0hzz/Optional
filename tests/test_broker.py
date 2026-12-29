"""Trading through Alpaca against a fake API: checks, preview-then-place (once), limits, kill switch, journal, the
paper/live lock, and the routes behind optlab's write guard."""
import json
from datetime import date, datetime

import pytest
from fastapi.testclient import TestClient

from optlab import alpaca, broker, market
from optlab.api import create_app

NY = broker.NY
OPT = "SPY261127C00500000"


class R:
    def __init__(self, status, body=None):
        self.status_code, self._body = status, body

    def json(self):
        if self._body is None:
            raise ValueError
        return self._body


class FakeAlpaca:
    def __init__(self, equity=100000.0, last_equity=100000.0, positions=()):
        self.equity, self.last_equity, self.pos = equity, last_equity, list(positions)
        self.sent, self.cancelled, self.cancel_all = [], [], 0

    def get(self, url, params=None, timeout=None, headers=None):
        assert headers["APCA-API-KEY-ID"] and headers["APCA-API-SECRET-KEY"]
        if url.endswith("/v2/account"):
            return R(200, {"status": "ACTIVE", "cash": "50000", "equity": str(self.equity), "last_equity": str(self.last_equity),
                           "buying_power": "100000", "options_trading_level": 2, "trading_blocked": False})
        if url.endswith("/v2/positions"):
            return R(200, [{"symbol": s, "qty": str(q), "asset_class": "us_option" if len(s) > 10 else "us_equity",
                            "avg_entry_price": "1", "current_price": "1", "market_value": "1", "unrealized_pl": "0"} for s, q in self.pos])
        if url.endswith("/v2/orders"):
            return R(200, [])
        return R(404, {"message": "no"})

    def post(self, url, json=None, timeout=None, headers=None):
        assert url.endswith("/v2/orders")
        if any(s["client_order_id"] == json["client_order_id"] for s in self.sent):
            return R(422, {"message": "client_order_id must be unique"})
        self.sent.append(json)
        return R(200, {"id": "11111111-2222-3333-4444-555555555555", "status": "accepted", "client_order_id": json["client_order_id"]})

    def delete(self, url, timeout=None, headers=None):
        if url.endswith("/v2/orders"):
            self.cancel_all += 1
            return R(207, [])
        self.cancelled.append(url.rsplit("/", 1)[1])
        return R(204)


def at(h, m=0, d=date(2026, 12, 29)):            # a Tuesday
    return datetime(d.year, d.month, d.day, h, m, tzinfo=NY).timestamp()


def desk(tmp_path, api=None, when=None, ref=500.0, **settings):
    api = api or FakeAlpaca()
    b = broker.Broker({"key_id": "PKTEST", "secret_key": "s", "paper": True}, session=api)
    d = broker.Desk(tmp_path, broker=b, clock=lambda: when or at(11), ref_price=lambda s: ref)
    d.update({"enabled": True, **settings})
    return d, api


STOCK = {"kind": "stock", "symbol": "SPY", "side": "buy", "qty": 2, "limit": 500.0}
CALL = {"kind": "option", "symbol": OPT, "side": "buy", "qty": 1, "limit": 2.5}


def test_preview_then_place_once(tmp_path):
    d, api = desk(tmp_path)
    p = d.preview(CALL, {"sym": "SPY", "tf": "1h", "tier": "proven", "edge": 0.5, "junk": {"x": 1}})
    assert p["ok"] and p["cost"] == 250 and p["preview_id"] and not api.sent, "a preview sends nothing"
    r = d.place(p["preview_id"])
    assert r["placed"] and len(api.sent) == 1
    body = api.sent[0]
    assert body == {"symbol": OPT, "qty": "1", "side": "buy", "type": "limit", "time_in_force": "day", "limit_price": "2.5",
                    "client_order_id": body["client_order_id"], "position_intent": "buy_to_open"}
    with pytest.raises(market.MarketError, match="expired or was already used"):
        d.place(p["preview_id"])
    assert len(api.sent) == 1, "a second click doesn't place it twice"
    j = d.journal()
    assert j[0]["event"] == "placed" and j[0]["signal"] == {"sym": "SPY", "tf": "1h", "tier": "proven", "edge": 0.5}


def test_previews_expire(tmp_path):
    t = [at(11)]
    d, api = desk(tmp_path)
    d.clock = lambda: t[0]
    p = d.preview(CALL)
    t[0] += broker.PREVIEW_TTL + 1
    with pytest.raises(market.MarketError, match="expired"):
        d.place(p["preview_id"])
    assert not api.sent


def test_the_rules(tmp_path):
    d, api = desk(tmp_path, max_per_trade=500)
    probs = lambda o, **c: d.preview(o)["problems"]
    assert any("over your $500 limit" in p for p in probs(STOCK))
    assert any("hold 0 of SPY" in p and "no shorting" in p for p in probs({**STOCK, "side": "sell", "qty": 1, "limit": 500}))
    assert any("no selling options to open" in p for p in probs({**CALL, "side": "sell"}))
    assert any("more than 5% from the price" in p for p in probs({**STOCK, "qty": 1, "limit": 450}))
    assert any("stop < limit < target" in p for p in probs({**STOCK, "qty": 1, "stop": 505, "target": 510}))
    d.update({"enabled": False})
    assert any("switched off" in p for p in probs(CALL))


def test_sell_what_you_hold_and_brackets(tmp_path):
    d, api = desk(tmp_path, api=FakeAlpaca(positions=[("SPY", 3), (OPT, 2)]))
    assert d.preview({**STOCK, "side": "sell", "qty": 3})["ok"]
    assert d.place(d.preview({**CALL, "side": "sell", "qty": 2, "limit": 3})["preview_id"])["placed"]
    assert api.sent[-1]["position_intent"] == "sell_to_close"
    p = d.preview({**STOCK, "qty": 1, "stop": 495, "target": 510})
    d.place(p["preview_id"])
    assert api.sent[-1]["order_class"] == "bracket" and api.sent[-1]["stop_loss"] == {"stop_price": "495.0"}


def test_daily_limits_and_loss_stop(tmp_path):
    d, api = desk(tmp_path, max_orders_day=2)
    for _ in range(2):
        assert d.place(d.preview(CALL)["preview_id"])["placed"]
    assert any("2 orders placed today" in p for p in d.preview(CALL)["problems"])
    d2, _ = desk(tmp_path / "b", api=FakeAlpaca(equity=99400, last_equity=100000), daily_loss_stop=500)
    assert any("daily loss stop" in p for p in d2.preview(CALL)["problems"])


def test_hours(tmp_path):
    d, _ = desk(tmp_path, when=at(23))
    p = d.preview(CALL)
    assert p["ok"] and any("waits for the open" in w for w in p["warnings"])
    p = d.preview({**STOCK, "qty": 1, "extended": True, "stop": 495, "target": 510})
    assert any("extended hours" in x for x in p["problems"])


def test_kill_switch(tmp_path):
    d, api = desk(tmp_path)
    p = d.preview(CALL)
    out = d.kill()
    assert out["halted"] and api.cancel_all == 1
    r = d.place(p["preview_id"])
    assert not r["placed"] and any("kill switch" in x for x in r["problems"]) and not api.sent, "a preview made before the kill can't be placed"
    d.resume()
    assert d.preview(CALL)["ok"]
    assert [e["event"] for e in d.journal()][:3] == ["resume", "refused", "kill"]


def test_the_page_cant_switch_on_live_or_unhalt_by_settings(tmp_path):
    d, _ = desk(tmp_path)
    with pytest.raises(market.MarketError, match="switched on by hand"):
        d.update({"live": True})
    with pytest.raises(market.MarketError, match="can't be changed"):
        d.update({"halted": False})


def test_paper_keys_only_unless_live_by_hand(tmp_path, monkeypatch):
    f = tmp_path / "alpaca.json"
    monkeypatch.setattr(alpaca, "CRED_FILE", f)
    monkeypatch.setattr(alpaca.load_credentials, "__defaults__", (f, {}))
    f.write_text(json.dumps({"key_id": "AKLIVE", "secret_key": "s", "paper": False}))
    b, why = broker.load_broker({"live": False})
    assert b is None and "LIVE keys" in why
    f.write_text(json.dumps({"key_id": "PKPAPER", "secret_key": "s", "paper": True}))
    b, why = broker.load_broker({"live": False})
    assert b.mode == "paper" and b.base == alpaca.PAPER_API
    live = tmp_path / "alpaca-live.json"
    b, why = broker.load_broker({"live": True}, live)
    assert b is None and "doesn't exist" in why
    live.write_text(json.dumps({"key_id": "AKLIVE", "secret_key": "s", "paper": False}))
    b, _ = broker.load_broker({"live": True}, live)
    assert b.mode == "live" and b.base == alpaca.LIVE_API


def test_routes_behind_the_write_guard(tmp_path):
    d, api = desk(tmp_path)
    app = create_app(fetch_chain=lambda s: {}, fetch_bars=lambda s, tf="1d": [], allowed_hosts=["localhost", "testserver"], desk=d)
    c = TestClient(app)
    assert c.get("/api/trade").json()["mode"] == "paper"
    h = {"x-optlab": "1"}
    assert c.put("/api/trade/preview", json={"order": CALL}).status_code == 403, "no page header, no order"
    p = c.put("/api/trade/preview", json={"order": CALL}, headers=h).json()
    assert c.put("/api/trade/place", json={"preview_id": p["preview_id"]}, headers={**h, "origin": "https://evil.example"}).status_code == 403
    assert c.put("/api/trade/place", json={"preview_id": p["preview_id"]}, headers=h).json()["placed"]
    assert c.put("/api/trade/settings", json={"settings": {"live": True}}, headers=h).status_code == 502
    assert c.put("/api/trade/kill", headers=h).json()["halted"]
