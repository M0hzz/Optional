import test from "node:test";
import assert from "node:assert/strict";
import * as I from "../src/optlab/web/ind.js";


test("moving averages", () => {
  assert.deepEqual(I.sma([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4]);
  const e = I.ema([1, 2, 3, 4, 5], 3);
  assert.deepEqual(e.slice(0, 2), [null, null]);
  assert.equal(e[2], 2);                       // seeded with the average of the first 3
  assert.equal(e[3], 4 * 0.5 + 2 * 0.5);       // k = 2 / (3 + 1)
  assert.equal(I.ema([null, null, 1, 2, 3, 4], 3)[4], 2);   // a series with leading gaps
});

test("week keys group a Monday-to-Sunday week", async () => {
  const { weekKey } = await import("../src/optlab/web/signals.js");
  assert.equal(weekKey("2026-11-13"), "2026-11-09");      // a Friday
  assert.equal(weekKey("2026-11-09"), "2026-11-09");      // the Monday itself
  assert.equal(weekKey("2026-11-15"), "2026-11-09");      // Sunday
  assert.equal(weekKey("2026-11-16T10:30"), "2026-11-16");
});
