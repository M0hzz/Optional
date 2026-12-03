import test from "node:test";
import assert from "node:assert/strict";
import * as TL from "../src/optlab/web/timelapse.js";
import * as I from "../src/optlab/web/ind.js";
import * as B from "../src/optlab/web/board.js";

// 120 daily bars: 60 rising, then 60 falling
const days = Array.from({ length: 120 }, (_, i) => {
  const c = i < 60 ? 100 + i : 160 - (i - 60) * 1.2;
  return { d: `2026-${String(1 + Math.floor(i / 28)).padStart(2, "0")}-${String(1 + (i % 28)).padStart(2, "0")}`, o: c, h: c + 1, l: c - 1, c, v: 1000 };
});

test("squares at a past bar are what the board showed then", () => {
  const cb = B.computeBoard(days);
  assert.deepEqual(B.boardAt(days, cb, 80), B.boardScores(days.slice(0, 81)));
});

test("runs of each colour, and every change with how long the colour before lasted", () => {
  const t = TL.timeline(days, "1d", 100);
  const ema = t.runs.ema9;
  assert.ok(ema.length >= 2);
  assert.equal(ema[0].state, 1, "rising: price over EMA 9");
  assert.equal(ema.at(-1).state, -1, "falling at the end");
  // runs tile the window: each starts the bar after the previous one ends
  for (let j = 1; j < ema.length; j++) assert.equal(ema[j].i0, ema[j - 1].i1 + 1);
  assert.equal(ema[0].i0, t.start);
  assert.equal(ema.at(-1).i1, days.length - 1);
  const ch = t.changes.filter((c) => c.key === "ema9");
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

test("linked period: one axis for every timeframe", () => {
  const days = TL.tradingDays("2026-11-26", "2026-12-01");
  assert.deepEqual(days, ["2026-11-26", "2026-11-27", "2026-11-30", "2026-12-01"], "weekends left out");
  // the same moment lands at the same place on every timeframe
  const m = TL.placeBar("2026-11-27T12:45", "1m", days), h = TL.placeBar("2026-11-27T12:30", "1h", days);
  assert.ok(Math.abs(m[0] - (1 + 195 / 390) / 4) < 1e-12);
  assert.ok(h[0] < m[0] && h[1] > m[1], "the hour bar spans the minute bar");
  assert.deepEqual(TL.placeBar("2026-11-27", "1d", days), [0.25, 0.5]);
  assert.deepEqual(TL.placeBar("2026-11-23", "1w", days), [0, 0.5], "the week of 11/23: its Thursday and Friday in the period");
  assert.equal(TL.placeBar("2026-11-25T10:00", "5m", days), null);
  assert.deepEqual(TL.placeBar("2026-12-01T15:30", "1h", days), [(3 + 360 / 390) / 4, 1], "the last hour ends at the close");
  // cutting a timeline to the period
  const bars = [];
  for (const d of ["2026-11-20", "2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27", "2026-11-30", "2026-12-01"])
    for (let i = 0; i < 6; i++) bars.push({ d, o: 0, h: 0, l: 0, c: 0, v: 0 });
  const daily = Array.from({ length: 60 }, (_, i) => ({ d: `2026-${i < 30 ? "10" : "11"}-${String(1 + (i % 30)).padStart(2, "0")}`, o: 100 + i, h: 101 + i, l: 99 + i, c: 100 + i, v: 1000 }));
  daily.push(...["2026-11-26", "2026-11-27", "2026-11-30", "2026-12-01"].map((d, i) => ({ d, o: 150 - i * 5, h: 151, l: 140, c: 150 - i * 5, v: 1000 })));
  const tl = TL.timeline(daily, "1d", daily.length);
  const cut = TL.inPeriod(tl, daily, "1d", days);
  assert.ok(cut.covered);
  for (const [k] of TL.KEYS) for (const r of cut.runs[k]) assert.ok(r.x0 >= 0 && r.x1 <= 1 && r.x0 < r.x1);
  assert.ok(cut.changes.every((c) => days.includes(c.at)));
  assert.equal(TL.inPeriod(tl, daily, "1d", TL.tradingDays("2027-01-04", "2027-01-08")).covered, false);
});

test("price moves while each colour showed", () => {
  const t = TL.timeline(days, "1d", 100);
  const ema = t.runs.ema9, closes = days.map((b) => b.c);
  for (const r of ema) {
    assert.equal(r.p0, closes[r.i0]);
    assert.equal(r.p1, closes[Math.min(r.i1 + 1, closes.length - 1)]);
    assert.ok(Math.abs(r.pct - (100 * (r.p1 - r.p0)) / r.p0) < 1e-9);
  }
  assert.equal(ema.at(-1).ongoing, true);
  assert.ok(ema[0].move > 0, "the green run while rising made money");
  const ch = t.changes.find((c) => c.key === "ema9" && c.after);
  const before = ema.find((r) => r.i1 + 1 === ch.i);
  assert.equal(ch.after.move, before.move);
  const st = TL.colourStats(t.runs);
  assert.ok(st.ema9[1].avg > 0 && st.ema9[1].n >= 1);
  assert.equal(TL.moveText(2.314, 0.3125), "+$2.31 (+0.31%)");
  assert.equal(TL.moveText(-1.5, -0.2), "−$1.50 (−0.20%)");
});
