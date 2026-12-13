// The scorecard's page side: which way a signal points, what's sent to the server, and the verdict per row.
import test from "node:test";
import assert from "node:assert/strict";
import { levelDir, scoreSignal, scoreRows, MIN_N } from "../src/optlab/web/scores.js";

test("level events point the way they say; tests lean with their odds", () => {
  assert.equal(levelDir("support-broke"), -1);
  assert.equal(levelDir("support-bounce"), 1);
  assert.equal(levelDir("resistance-failed"), -1);
  assert.equal(levelDir("support-test", 62), -1);       // leans break: down through support
  assert.equal(levelDir("resistance-test", 40), -1);    // leans hold: back down from resistance
  assert.equal(levelDir("support-test", 50), 0);        // about even: no call
});

test("a board square becomes a signal with price, ATR and context", () => {
  const e = { t: 1, sym: "SPY", tf: "5m", key: "vwap", to: 1, s: 0.456, row: { vwap: 0.46 } };
  const s = scoreSignal(e, { price: 600.1234567, atr: 0.8, changePct: 0.333, rvol: 1.27 });
  assert.deepEqual([s.key, s.dir, s.word, s.entry, s.atr], ["vwap", 1, "GREEN", 600.1235, 0.8]);
  assert.deepEqual(s.context, { chg: 0.33, rvol: 1.27, row: { vwap: 0.46 }, s: 0.46 });
  assert.equal(scoreSignal({ ...e, to: 0 }, { price: 600, atr: 1 }), null);      // turned neutral: nothing to grade
  assert.equal(scoreSignal(e, { price: 600, atr: 0 }), null);                    // no ATR yet
  const lv = scoreSignal({ t: 1, sym: "SPY", tf: "1h", key: "level", kind: "resistance-test", chance: 50, word: "TESTING RESISTANCE", level: 601 },
    { price: 600, atr: 2 });
  assert.deepEqual([lv.key, lv.dir], ["resistance_test", 0]);
});

test("rows: too few under 30, then against a coin flip", () => {
  const row = (target, stop) => ({ key: "vwap", tf: "5m", n: target + stop, target, stop, timeout: 0, open: 0, nocall: 0, up_first: 0, moved: 0 });
  const [few, even, bad, good] = scoreRows({ rows: [row(10, 5), row(45, 15), row(16, 14), row(10, 30)] })
    .sort((a, b) => a.decided - b.decided || b.win - a.win);
  assert.equal(few.tone, "few");
  assert.ok(MIN_N === 30 && even.decided === 30);
  assert.equal(even.tone, "even");
  assert.equal(bad.tone, "bad");
  assert.equal(good.tone, "good");
  // against random entries that win 70%, 75% is no longer clearly better
  const vsRandom = scoreRows({ rows: [{ ...row(45, 15), random: { target: 420, stop: 180, timeout: 0, r: 0 } }] })[0];
  assert.ok(vsRandom.tone === "even" && /random entries/.test(vsRandom.verdict) && Math.abs(vsRandom.rwin - 0.7) < 1e-9);
});

test("a good setup is scored on its own row, with the mood and its reasons counted", () => {
  const s = scoreSignal({ t: 1, sym: "SPY", tf: "1h", key: "good", kind: "support-bounce", level: 600, word: "BOUNCE OFF SUPPORT", to: 1,
                          setup: { pros: 4, cons: 1, mood: "choppy" } }, { price: 601, atr: 2, mood: "choppy" });
  assert.deepEqual([s.key, s.dir, s.context.mood, s.context.setup.pros], ["good_support_bounce", 1, "choppy", 4]);
});
