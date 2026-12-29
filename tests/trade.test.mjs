// Order tickets (trade.js): suggestions only; the server checks everything again at PREVIEW.
import test from "node:test";
import assert from "node:assert/strict";
import * as T from "../src/optlab/web/trade.js";

const alert = (o = {}) => ({ sym: "QQQ", tf: "1h", kind: "back", word: "BACK IN VALUE", dir: 1, price: 600.123, impact: 4.5, at: 1, grade: { tier: "proven", edge: 0.5 }, ...o });

test("an up behaviour buys shares sized to the limit, with a bracket one expected move away", () => {
  const t = T.fromAlert(alert(), { maxPerTrade: 2000 });
  assert.deepEqual(t.order, { kind: "stock", symbol: "QQQ", side: "buy", qty: 3, limit: 600.12, stop: 595.62, target: 604.62 });
  assert.equal(t.signal.tier, "proven");
  assert.equal(T.fromAlert(alert(), { maxPerTrade: 100 }).order.qty, 1, "at least one share; the server refuses it if over the limit");
  assert.equal(T.fromAlert(alert({ impact: null })).order.stop, undefined);
});

test("AGAINST flips the direction; down sells what you hold and never shorts", () => {
  assert.equal(T.fromAlert(alert({ dir: -1, grade: { tier: "against", edge: -0.45 } })).order.side, "buy");
  const down = alert({ dir: -1 });
  assert.equal(T.fromAlert(down).order, null);
  assert.match(T.fromAlert(down).note, /doesn't short/);
  assert.deepEqual(T.fromAlert(down, { held: 5 }).order, { kind: "stock", symbol: "QQQ", side: "sell", qty: 5, limit: 600.12 });
});

test("contracts and positions", () => {
  assert.deepEqual(T.fromContract({ occ: "SPY   261127C00500000", ask: 2.45 }).order, { kind: "option", symbol: "SPY261127C00500000", side: "buy", qty: 1, limit: 2.45 });
  assert.equal(T.fromContract({ occ: "X", ask: 0 }).order, null);
  assert.equal(T.fromPosition({ symbol: "SPY", kind: "stock", qty: 2, price: 501.5 }).order.side, "sell");
  assert.equal(T.fromPosition({ symbol: "SPY", kind: "stock", qty: -2 }).order, null);
});

test("order assist: contract symbols, brackets, sizing, option prices", () => {
  assert.deepEqual(T.parseOcc("SPY   261127P00500500"), { root: "SPY", date: "2026-11-27", call: false, strike: 500.5 });
  assert.equal(T.parseOcc("SPY"), null);
  assert.deepEqual(T.bracket(500, 6, "normal"), { stop: 497, target: 506, risk: 3 });
  assert.deepEqual(T.bracket(500, 6, "tight"), { stop: 498.5, target: 503, risk: 1.5 });
  assert.equal(T.bracket(500, null), null);
  assert.equal(T.sizeFor(1000, 333), 3);
  assert.equal(T.sizeFor(1000, 2.5, "option"), 4);
  assert.equal(T.sizeFor(100, 500), 1);
  assert.equal(T.optionPrice({ bid: 2.4, ask: 2.6, mid: 2.5 }, "ask"), 2.6);
  assert.equal(T.optionPrice({ bid: 2.4, ask: 2.6 }), 2.5);
  assert.equal(T.optionPrice({ bid: 0, ask: 0 }), null);
});

test("the contract picker shows quoted strikes nearest the price, in order", () => {
  const rows = [480, 490, 500, 510, 520].map((k) => ({ occ: `SPY261127C00${k}000`, strike: k, bid: k === 480 ? 0 : 1, ask: k === 480 ? 0 : 2 }));
  assert.deepEqual(T.nearStrikes(rows, 503, 3).map((r) => r.strike), [490, 500, 510]);
  assert.deepEqual(T.nearStrikes(rows, 470, 9).map((r) => r.strike), [490, 500, 510, 520], "unquoted strikes are left out");
});

test("follow: take the ticker you look at, unless you're mid-ticket or following is off", () => {
  assert.equal(T.rootOf("SPY261127C00500000"), "SPY");
  assert.equal(T.followAction("NVDA", { current: "SPY" }), "switch");
  assert.equal(T.followAction("NVDA", { current: "" }), "switch");
  assert.equal(T.followAction("SPY", { current: "SPY261127C00500000" }), "same", "a contract on SPY is already SPY");
  for (const o of [{ follow: false }, { pending: true }, { editing: true }, { typed: true }])
    assert.equal(T.followAction("NVDA", { current: "SPY", ...o }), "offer");
  assert.deepEqual(T.positionsLine([{ qty: 3, pl: 12.5 }, { qty: 1, pl: -2.25 }, { qty: 0, pl: 9 }]), { text: "2 open", total: 10.25, n: 2 });
  assert.equal(T.positionsLine([]).text, "no open positions");
});
