import test from "node:test";
import assert from "node:assert/strict";
import * as TL from "../src/optlab/web/timelapse.js";
import * as I from "../src/optlab/web/ind.js";

// 120 daily bars: 60 rising, then 60 falling
const days = Array.from({ length: 120 }, (_, i) => {
  const c = i < 60 ? 100 + i : 160 - (i - 60) * 1.2;
  return { d: `2026-${String(1 + Math.floor(i / 28)).padStart(2, "0")}-${String(1 + (i % 28)).padStart(2, "0")}`, o: c, h: c + 1, l: c - 1, c, v: 1000 };
});

test("scores at a past bar are what the board showed then", () => {
  const closes = days.map((b) => b.c), ind = I.compute(closes);
  assert.deepEqual(I.scoresAt(closes, ind, 80), I.scores(closes.slice(0, 81)));
});

test("runs of each colour, and every change with how long the colour before lasted", () => {
  const t = TL.timeline(days, "1d", 100);
  const ema = t.runs.short;
  assert.ok(ema.length >= 2);
  assert.equal(ema[0].state, 1, "rising: EMA 9 over 21");
  assert.equal(ema.at(-1).state, -1, "falling at the end");
  // runs tile the window: each starts the bar after the previous one ends
  for (let j = 1; j < ema.length; j++) assert.equal(ema[j].i0, ema[j - 1].i1 + 1);
  assert.equal(ema[0].i0, t.start);
  assert.equal(ema.at(-1).i1, days.length - 1);
  const ch = t.changes.filter((c) => c.key === "short");
  assert.equal(ch.length, ema.length - 1, "one change between each pair of runs");
  const last = ch[0];
  assert.equal(last.to, -1);
  assert.equal(last.after.bars, ema.at(-2).i1 - ema.at(-2).i0 + 1);
  assert.ok(t.changes.every((c, j) => j === 0 || c.i <= t.changes[j - 1].i), "newest first");
});

test("volume: intraday against the same slot on earlier days", () => {
  const bars = [];
  for (const day of ["2026-12-01", "2026-12-02", "2026-12-03"])
    for (const [hm, v] of [["09:30", 5000], ["09:31", 1000]]) bars.push({ d: `${day}T${hm}`, o: 100, h: 101, l: 99, c: 100.5, v });
  bars[5].v = 4000;                                         // day 3, 09:31: 4x normal for that minute
  const v = TL.volScores(bars, "1m");
  assert.equal(v[0], null, "nothing to compare the first day with");
  assert.equal(v[4].s, 0, "09:30 is always heavy: normal for 09:30");
  assert.equal(v[5].s, 1);
  assert.match(v[5].text, /4\.0× normal volume for 09:31/);
});

test("lengths in trading time", () => {
  assert.equal(TL.lasted(45, "1m"), "45 min");
  assert.equal(TL.lasted(40, "5m"), "3h 20m");
  assert.equal(TL.lasted(4, "1h"), "4h");
  assert.equal(TL.lasted(156, "5m"), "2.0 trading days");
  assert.equal(TL.lasted(6, "1d"), "6 days");
  assert.equal(TL.lasted(1, "1w"), "1 week");
});

test("'crossed ... ago' speaks the timeframe's units", () => {
  assert.equal(I.barsAgo(30, "1m"), "30 min");
  assert.equal(I.barsAgo(27, "5m"), "2h 15m");
  assert.equal(I.barsAgo(3, "1h"), "3h");
  assert.equal(I.barsAgo(26, "1d"), "26d");
  assert.equal(I.barsAgo(4, "1w"), "4w");
  const up = Array.from({ length: 80 }, (_, i) => 100 + (i < 70 ? -i * 0.1 : (i - 70) * 2));
  assert.match(I.readout(up, undefined, "1m").short.text, /crossed \d+ min ago/);
  assert.match(I.readout(up).short.text, /crossed \d+d ago/);
});
