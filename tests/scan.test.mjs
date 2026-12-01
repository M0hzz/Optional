import test from "node:test";
import assert from "node:assert/strict";
import * as SC from "../src/optlab/web/scan.js";

const row = (exp, dte, strike, bid, ask, delta, theta = -0.05) => ({ exp, dte, strike, bid, ask, delta, theta, occ: `${exp}${strike}` });
const rows = [
  row("2026-12-11", 10, 600, 4.9, 5.0, 0.52),     // $500, 0.52
  row("2026-12-11", 10, 605, 2.95, 3.0, 0.40),    // $300, 0.40
  row("2026-12-11", 10, 610, 1.48, 1.5, 0.28),    // $150, 0.28
  row("2026-12-18", 17, 610, 2.9, 3.0, 0.33),     // $300, 0.33: beaten by the 605 (same cost, more delta)
  row("2026-12-18", 17, 600, 5.9, 6.0, 0.50),     // $600, 0.50: beaten by the 600 above (cheaper, more delta)
  row("2026-12-11", 10, 640, 0.09, 0.15, 0.04),   // a lottery ticket: far out, wide spread
  row("2026-12-11", 10, 620, 0, 0.5, 0.12),       // no bid
];

test("measures: cost, delta, exposure per $100, decay, spread", () => {
  const e = SC.enrich(rows);
  const a = e.find((r) => r.strike === 605);
  assert.equal(a.cost, 300);
  assert.equal(a.perMove, 40);
  assert.ok(Math.abs(a.perHundred - 40 / 3) < 1e-9);
  assert.ok(Math.abs(a.decay - 5) < 1e-9);
  assert.ok(Math.abs(a.spreadPct - 100 * 0.05 / 2.975) < 1e-9);
  assert.equal(e.find((r) => r.strike === 640).lottery, true);
  assert.equal(e.find((r) => r.strike === 620).spreadPct, null);
});

test("the best trade-offs: nothing else is both cheaper and higher in delta", () => {
  const best = SC.scan(rows, { sort: "best" });
  assert.deepEqual(best.map((r) => r.occ), ["2026-12-11610", "2026-12-11605", "2026-12-11600"]);
  const all = SC.scan(rows, { sort: "cheap" });
  assert.equal(all.find((r) => r.occ === "2026-12-18610").best, false);
  assert.equal(all.find((r) => r.occ === "2026-12-18600").best, false);
});

test("filters and sorts", () => {
  assert.ok(SC.scan(rows, { sort: "cheap" }).every((r) => !r.lottery), "lottery tickets hidden by default");
  assert.ok(SC.scan(rows, { sort: "cheap", hideLottery: false }).some((r) => r.lottery));
  assert.deepEqual(SC.scan(rows, { sort: "cheap", budget: 300 }).map((r) => r.cost), [150, 300, 300]);
  assert.deepEqual(SC.scan(rows, { sort: "delta", minDelta: 0.45 }).map((r) => r.adelta), [0.52, 0.5]);
  assert.equal(SC.scan(rows, { sort: "bang" })[0].strike, 610);
  // within the budget, the best trade-offs are recomputed: the $300 605 tops the list
  assert.equal(SC.scan(rows, { sort: "best", budget: 300 }).at(-1).strike, 605);
});

test("on a tie in price and delta, the one decaying slower wins", () => {
  const tie = [row("2026-12-04", 3, 700, 2.9, 3.0, 0.4, -1.2), row("2026-12-18", 17, 700, 2.9, 3.0, 0.4, -0.3)];
  assert.deepEqual(SC.scan(tie, { sort: "best" }).map((r) => r.dte), [17]);
  assert.deepEqual(SC.scan(tie, { sort: "cheap" }).map((r) => r.dte), [17, 3]);
});
