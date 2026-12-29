"""Alpaca, read-only: credentials, the account check against a fake API, clear errors, and no way to place orders."""
import json
import re
from pathlib import Path

import pytest

from optlab import alpaca, market


class R:
    def __init__(self, status, body=None):
        self.status_code, self._body = status, body or {}

    def json(self):
        return self._body


class Fake:
    def __init__(self, status=200):
        self.status, self.calls = status, []

    def get(self, url, timeout=None, headers=None):
        self.calls.append((url, headers))
        if self.status != 200:
            return R(self.status)
        if url.endswith("/v2/account"):
            return R(200, {"account_number": "SECRET123", "status": "ACTIVE", "currency": "USD", "cash": "100000",
                           "equity": "100000", "buying_power": "200000", "options_trading_level": 2,
                           "pattern_day_trader": False, "daytrade_count": 0, "trading_blocked": False, "account_blocked": False})
        return R(200, {"is_open": False, "next_open": "2026-12-29T09:30:00-05:00", "next_close": "2026-12-29T16:00:00-05:00"})


def test_credentials_from_file_and_env(tmp_path):
    f = tmp_path / "a.json"
    assert alpaca.load_credentials(f, env={}) is None
    f.write_text(json.dumps({"Key ID": " PKABC ", "Secret": "s3"}))
    assert alpaca.load_credentials(f, env={}) == {"key_id": "PKABC", "secret_key": "s3", "paper": True}
    f.write_text(json.dumps({"key_id": "AK1", "secret_key": "s", "paper": False}))
    assert alpaca.load_credentials(f, env={})["paper"] is False
    f.write_text(json.dumps({"key_id": "PK1"}))
    with pytest.raises(market.MarketError, match="missing secret_key"):
        alpaca.load_credentials(f, env={})
    env = {"APCA_API_KEY_ID": "PK9", "APCA_API_SECRET_KEY": "x"}
    assert alpaca.load_credentials(f, env=env) == {"key_id": "PK9", "secret_key": "x", "paper": True}


def test_account_check_uses_the_paper_server_and_hides_the_account_number():
    api = Fake()
    a = alpaca.Alpaca({"key_id": "PKABC", "secret_key": "s3", "paper": True}, session=api)
    acct = a.account()
    assert api.calls[0][0] == "https://paper-api.alpaca.markets/v2/account"
    assert api.calls[0][1]["APCA-API-KEY-ID"] == "PKABC" and api.calls[0][1]["APCA-API-SECRET-KEY"] == "s3"
    assert acct["buying_power"] == 200000 and acct["options_level"] == 2 and acct["paper"] is True
    text = alpaca.describe(acct, a.clock())
    assert "PAPER" in text and "SECRET123" not in text and "s3" not in text and "can only read" in text
    assert alpaca.Alpaca({"key_id": "AK", "secret_key": "s", "paper": False}, session=Fake()).base == alpaca.LIVE_API


def test_clear_errors():
    with pytest.raises(market.MarketError, match="look like live keys but the file says paper"):
        alpaca.Alpaca({"key_id": "AKLIVE", "secret_key": "s", "paper": True}, session=Fake(401)).account()
    with pytest.raises(market.MarketError, match="Check the key ID and secret"):
        alpaca.Alpaca({"key_id": "PKX", "secret_key": "s", "paper": True}, session=Fake(403)).account()
    with pytest.raises(market.MarketError, match="keys aren't the problem"):
        alpaca.Alpaca({"key_id": "PKX", "secret_key": "s", "paper": True}, session=Fake(503)).account()


def test_read_only_no_way_to_place_orders():
    src = Path(alpaca.__file__).read_text()
    assert not re.search(r"\.(post|put|patch|delete)\(", src), "only GET requests"
    assert "/v2/orders" not in src and "/v2/positions" not in src
