"""Alpaca, read-only: is the login good, and what does the account look like. Nothing here can place, change or
cancel an order: the only requests are GET /v2/account and GET /v2/clock (a test keeps it that way). Trading would be
a separate, explicit step.

Set up once:
  In Alpaca's dashboard, create API keys (a PAPER account's keys to start: they can't touch real money).
  Put them in  ~/.config/optlab/alpaca.json   {"key_id": "...", "secret_key": "...", "paper": true}   (chmod 600)
  or the environment variables APCA_API_KEY_ID, APCA_API_SECRET_KEY (and APCA_PAPER=false for a live account).
Check it with:   python -m optlab.alpaca
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import requests

from .market import MarketError

PAPER_API = "https://paper-api.alpaca.markets"
LIVE_API = "https://api.alpaca.markets"
USER_AGENT = "optlab/1.0"
CRED_FILE = Path(os.environ.get("OPTLAB_ALPACA_FILE", "~/.config/optlab/alpaca.json")).expanduser()


def load_credentials(path: Path = CRED_FILE, env=os.environ) -> dict | None:
    """{"key_id", "secret_key", "paper"} from the environment, else the file; None when neither is set."""
    if env.get("APCA_API_KEY_ID") and env.get("APCA_API_SECRET_KEY"):
        return {"key_id": env["APCA_API_KEY_ID"].strip(), "secret_key": env["APCA_API_SECRET_KEY"].strip(),
                "paper": str(env.get("APCA_PAPER", "true")).lower() not in ("false", "0", "no", "live")}
    try:
        data = json.loads(path.read_text())
    except FileNotFoundError:
        return None
    except (OSError, ValueError):
        raise MarketError(f"Can't read {path}: it should be JSON with key_id and secret_key.") from None
    if not isinstance(data, dict):
        raise MarketError(f"{path} should be a JSON object with key_id and secret_key.")
    norm = {k.lower().replace("-", "_").replace(" ", "_"): v for k, v in data.items()}
    for a, b in (("keyid", "key_id"), ("api_key_id", "key_id"), ("api_key", "key_id"), ("key", "key_id"),
                 ("secretkey", "secret_key"), ("secret", "secret_key"), ("api_secret_key", "secret_key")):
        if a in norm and b not in norm:
            norm[b] = norm[a]
    got = {k: str(norm.get(k) or "").strip() for k in ("key_id", "secret_key")}
    missing = [k for k in got if not got[k] or got[k].startswith("PASTE-")]
    if missing:
        raise MarketError(f"{path} is missing {' and '.join(missing)}. It has: {', '.join(sorted(data)) or 'nothing'}. "
                          'It should look like {"key_id": "...", "secret_key": "...", "paper": true}.')
    paper = norm.get("paper", True)
    paper = paper if isinstance(paper, bool) else str(paper).lower() not in ("false", "0", "no", "live")
    return {**got, "paper": paper}


def kind_of(key_id: str) -> str | None:
    """Alpaca's key IDs start with PK for paper accounts and AK for live ones (a hint, not a guarantee)."""
    k = (key_id or "").upper()
    return "paper" if k.startswith("PK") else "live" if k.startswith("AK") else None


class Alpaca:
    def __init__(self, creds: dict, session=None):
        self.creds, self.http = creds, session or requests.Session()
        self.base = PAPER_API if creds.get("paper", True) else LIVE_API

    def _get(self, path: str) -> dict:
        try:
            r = self.http.get(f"{self.base}{path}", timeout=20, headers={
                "APCA-API-KEY-ID": self.creds["key_id"], "APCA-API-SECRET-KEY": self.creds["secret_key"], "User-Agent": USER_AGENT})
        except Exception:
            raise MarketError("Can't reach Alpaca. Check the connection.") from None
        if r.status_code in (401, 403):
            hint = kind_of(self.creds["key_id"])
            where = "paper" if self.creds.get("paper", True) else "live"
            other = (f" These look like {hint} keys but the file says {where}: set \"paper\": {str(hint == 'paper').lower()}."
                     if hint and hint != where else " Check the key ID and secret (a regenerated secret replaces the old one).")
            raise MarketError(f"Alpaca refused the keys (HTTP {r.status_code}) on its {where} server.{other}")
        if r.status_code == 429 or r.status_code >= 500:
            raise MarketError(f"Alpaca didn't answer (HTTP {r.status_code}): busy or down. The keys aren't the problem.")
        if r.status_code != 200:
            raise MarketError(f"Alpaca answered HTTP {r.status_code} for {path}.")
        return r.json()

    def account(self) -> dict:
        """The account as optlab cares about it: no account number, nothing that changes anything."""
        a = self._get("/v2/account")
        num = lambda k: None if a.get(k) in (None, "") else float(a[k])
        return {
            "paper": self.creds.get("paper", True), "status": a.get("status"), "currency": a.get("currency"),
            "cash": num("cash"), "equity": num("equity"), "buying_power": num("buying_power"),
            "options_level": a.get("options_trading_level", a.get("options_approved_level")),
            "pattern_day_trader": a.get("pattern_day_trader"), "daytrade_count": a.get("daytrade_count"),
            "trading_blocked": a.get("trading_blocked"), "account_blocked": a.get("account_blocked"),
            "shorting_enabled": a.get("shorting_enabled"),
        }

    def clock(self) -> dict:
        c = self._get("/v2/clock")
        return {"open": c.get("is_open"), "next_open": c.get("next_open"), "next_close": c.get("next_close")}


def describe(acct: dict, clock: dict | None = None) -> str:
    money = lambda v: "—" if v is None else f"${v:,.2f}"
    lines = [f"Logged in to Alpaca ({'PAPER: no real money' if acct['paper'] else 'LIVE: real money'}). Account {acct['status']}.",
             f"  cash {money(acct['cash'])} · equity {money(acct['equity'])} · buying power {money(acct['buying_power'])}",
             f"  options level: {acct['options_level'] if acct['options_level'] is not None else 'not shown'}"
             f" · day-trade flag: {acct['pattern_day_trader']} (count {acct['daytrade_count']})"]
    if acct["trading_blocked"] or acct["account_blocked"]:
        lines.append("  ⚠ Alpaca says trading is blocked on this account.")
    if clock:
        lines.append(f"  market {'OPEN' if clock['open'] else 'closed'} · next open {clock['next_open']} · next close {clock['next_close']}")
    lines.append("optlab can only read this account: it has no way to place orders.")
    return "\n".join(lines)


if __name__ == "__main__":                                     # python -m optlab.alpaca: check the setup
    try:
        creds = load_credentials()
        if not creds:
            sys.exit(f"No Alpaca keys set up: create {CRED_FILE} (see the top of src/optlab/alpaca.py).")
        hint = kind_of(creds["key_id"])
        if hint and hint != ("paper" if creds["paper"] else "live"):
            print(f"Note: the key ID looks like a {hint} key, but the file says {'paper' if creds['paper'] else 'live'}.")
        a = Alpaca(creds)
        print(describe(a.account(), a.clock()))
    except MarketError as exc:
        sys.exit(str(exc))
