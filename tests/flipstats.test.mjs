import test from "node:test";
import assert from "node:assert/strict";
import * as F from "../src/optlab/web/flipstats.js";

const bar = (d, o, h, l, c) => ({ d, o, h, l, c, v: 1000 });
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg}: ${a} vs ${b}`);

test("a flip is traded from the next candle's open, in its direction, less costs", () => {
  const bars = [bar("a", 100, 100, 100, 100), bar("b", 100, 100, 100, 100), bar("c", 101, 103, 99, 102), bar("d", 102, 104, 101, 104)];
  const o = F.outcome(bars, 1, 2, 1, 0.02);                     // flip on candle 1: in at candle 2's open, 101
  near(o.ret, 100 * (104 / 101 - 1) - 0.02, "to the last close, less costs");
  near(o.best, 100 * (104 / 101 - 1), "best: the highest high");
  near(o.worst, 100 * (99 / 101 - 1), "worst: the lowest low");
  const s = F.outcome(bars, 1, 2, -1, 0.02);                    // red: short
  near(s.ret, -100 * (104 / 101 - 1) - 0.02, "short loses as it rises");
  near(s.worst, -100 * (104 / 101 - 1), "short's worst: the highest high");
  assert.equal(F.outcome(bars, 2, 2, 1), null, "no window past the data");
});

test("graded like SCORES: 1 ATR target and stop, both in one candle is the stop", () => {
  const bars = [bar("a", 100, 100, 100, 100), bar("b", 100, 100.5, 99.5, 100), bar("c", 100, 101.5, 99.9, 101)];
  assert.equal(F.grade(bars, 0, 1, 1), 1, "target first");
  const both = [bar("a", 100, 100, 100, 100), bar("b", 100, 101.5, 98.5, 100)];
  assert.equal(F.grade(both, 0, 1, 1), -1, "both in one candle: the stop");
  assert.equal(F.grade([bar("a", 100, 100, 100, 100), bar("b", 100, 100.5, 99.5, 100)], 0, 1, 1, 1), 0, "neither in time");
  assert.equal(F.grade([bar("a", 100, 100, 100, 100), bar("b", 100, 100.5, 99.5, 100)], 0, 1, 1, 5), null, "still open at the data's end");
});

test("flips vs normal: only changes after warm-up count, and every candle is the yardstick", () => {
  // a steady climb: every candle +1
  const bars = Array.from({ length: 40 }, (_, i) => bar(`2026-12-01T${String(10 + Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}`, 100 + i, 100.5 + i, 99.5 + i, 100 + i));
  const s = new Array(40).fill(null);
  for (let i = 5; i < 40; i++) s[i] = 0;
  s[10] = s[11] = 1; s[20] = -1;                                // green at 10, red at 20; 5 is the first after warm-up
  const acc = F.collect(bars, { x: s }, { cost: 0 });
  assert.equal(acc.x[1].n, 1, "one change to green");
  assert.equal(acc.x[-1].n, 1, "one change to red");
  const g = F.read(acc.x[1]).h[3], base = F.read(acc.base[1]).h[3];
  near(g.avg, 100 * ((100 + 13) / (100 + 11) - 1), "long from candle 11's open to candle 13's close");
  assert.ok(base.n > 30 && base.avg > 0, "normal: the same trade from every candle");
  assert.ok(F.read(acc.x[1]).low, "1 flip is under MIN_N");
  assert.match(F.line("VWAP", "5m", 1, acc.x[1], acc.base[1], 3), /^5m VWAP → green: \+1\.\d\d% vs \+\d\.\d\d% normal · n=1$/);
  // pooling: a second ticker adds to the same sums
  F.collect(bars, { x: s }, { cost: 0, acc });
  assert.equal(acc.x[1].n, 2);
});

test("timeframes on one clock: a coarse colour counts only once its candle has closed", () => {
  const fine = ["09:30", "09:35", "09:40", "09:45", "09:50", "09:55"].map((t) => bar(`2026-12-01T${t}`, 1, 1, 1, 1));
  const coarse = [bar("2026-12-01T09:30", 1, 1, 1, 1), bar("2026-12-01T09:45", 1, 1, 1, 1)];
  const m = F.onto(fine, "5m", coarse, "15m", [1, -1]);
  assert.deepEqual(m, [null, null, 1, 1, 1, -1], "the 09:30 15-minute candle is final at 09:45: the 09:40 five-minute close");
  const daily = [bar("2026-11-30", 1, 1, 1, 1), bar("2026-12-01", 1, 1, 1, 1)];
  assert.deepEqual(F.onto(fine, "5m", daily, "1d", [1, -1]), new Array(6).fill(1), "during Dec 1 the day still forming isn't used");
  const al = F.aligned([{ tf: "5m", bars: fine, series: { k: [1, 1, 1, 1, -1, -1] } }, { tf: "15m", bars: coarse, series: { k: [1, -1] } }], "k");
  assert.deepEqual(al, [null, null, 1, 1, 0, -1], "aligned: every timeframe the same colour");
});

test("spread: does a fine flip reach the coarser timeframe before it fades, and how fast", () => {
  const fine = ["09:30", "09:35", "09:40", "09:45", "09:50", "09:55", "10:00"].map((t) => bar(`2026-12-01T${t}`, 1, 1, 1, 1));
  const fc = [0, 1, 1, 1, 0, -1, -1], coarse = [0, 0, 0, 1, 1, 1, 1];
  const r = F.spread(fine, "5m", fc, coarse);
  assert.equal(r.n, 2, "two flips while the coarser showed another colour");
  assert.equal(r.spread, 1, "the green one spread, the red one didn't");
  assert.deepEqual(r.minutes, [10], "10 minutes after the 5-minute flip");
});

test("agreement between squares", () => {
  const acc = F.agreement({ a: [1, 1, -1, null, 0], b: [1, -1, -1, 1, 0], c: [null, null, null, null, null] });
  assert.deepEqual(acc["a|b"], [3, 4]);
  assert.deepEqual(acc["a|c"], [0, 0]);
});
