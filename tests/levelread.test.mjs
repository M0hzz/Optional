import test from "node:test";
import assert from "node:assert/strict";
import * as LR from "../src/optlab/web/levelread.js";

// bars from a list of closes, each a small candle around its close
const path = (closes, wick = 0.1) => closes.map((c, i) => ({ d: `b${i}`, o: i ? closes[i - 1] : c, h: Math.max(c, i ? closes[i - 1] : c) + wick, l: Math.min(c, i ? closes[i - 1] : c) - wick, c, v: 1000 }));
const BAND = 0.25, BOUNCE = 1;

test("30-minute bars pair the 15-minute ones within each session", () => {
  const m15 = ["09:30", "09:45", "10:00", "10:15", "15:45"].map((t, k) => ({ d: `2026-12-01T${t}`, o: 10 + k, h: 11 + k, l: 9 + k, c: 10.5 + k, v: 100 }));
  const m30 = LR.to30m(m15);
  assert.deepEqual(m30.map((b) => b.d), ["2026-12-01T09:30", "2026-12-01T10:00", "2026-12-01T15:30"]);
  assert.deepEqual([m30[0].o, m30[0].h, m30[0].l, m30[0].c, m30[0].v], [10, 12, 9, 11.5, 200]);
});

test("a support test, a break and a bounce", () => {
  // coming down from 103 to sit on 100
  const testing = LR.classify(path([103, 102.5, 102, 101.5, 101, 100.6, 100.3, 100.2, 100.15, 100.1]), 100, BAND, BOUNCE);
  assert.equal(testing.kind, "support-test");
  assert.equal(testing.role, "support");
  // closes under 99.75 and stays there
  const broke = LR.classify(path([103, 102, 101.5, 101, 100.5, 100.2, 99.6, 99.2, 99, 98.8]), 100, BAND, BOUNCE);
  assert.equal(broke.kind, "support-broke");
  assert.equal(broke.at, 6, "the first close under the band");
  // touches 100 and climbs back over a bounce's distance
  const bounce = LR.classify(path([103, 102, 101, 100.5, 100.2, 100.1, 100.6, 101.2, 101.6, 102]), 100, BAND, BOUNCE);
  assert.equal(bounce.kind, "support-bounce");
  assert.ok(!bounce.falseBreak);
  // closes under it, then gets back above: a false break, counted as a bounce
  const reclaim = LR.classify(path([103, 102, 101, 100.4, 99.5, 99.4, 100.2, 100.6, 101, 101.4]), 100, BAND, BOUNCE);
  assert.equal(reclaim.kind, "support-bounce");
  assert.equal(reclaim.falseBreak, true);
  // never near it
  assert.equal(LR.classify(path([105, 105.5, 106, 105.8, 106.2, 106, 106.4, 106.1, 106.3, 106.5]), 100, BAND, BOUNCE), null);
});

test("resistance: tested, broken, and a failed break", () => {
  const up = (xs) => path(xs.map((x) => 200 - x));           // the support paths turned upside down around 100
  assert.equal(LR.classify(up([103, 102.5, 102, 101.5, 101, 100.6, 100.3, 100.2, 100.15, 100.1]), 100, BAND, BOUNCE).kind, "resistance-test");
  assert.equal(LR.classify(up([103, 102, 101.5, 101, 100.5, 100.2, 99.6, 99.2, 99, 98.8]), 100, BAND, BOUNCE).kind, "resistance-broke");
  const failed = LR.classify(up([103, 102, 101, 100.4, 99.5, 99.4, 100.2, 100.6, 101, 101.4]), 100, BAND, BOUNCE);
  assert.equal(failed.kind, "resistance-failed");
  assert.equal(failed.falseBreak, true);
  // three separate pokes at it in the window
  const flat = (xs) => xs.map(([c, h], i) => ({ d: `w${i}`, o: c, h, l: c - 0.1, c, v: 1000 }));
  const worn = LR.classify(flat([[95, 95.1], [96, 96.1], [99.5, 99.9], [99, 99.1], [99.6, 99.95], [99, 99.1], [99.5, 99.9], [99.1, 99.2], [99.2, 99.3], [99.3, 99.4], [99.4, 99.5]]), 100, BAND, BOUNCE, 9);      // a window that starts before the first poke
  assert.equal(worn.kind, "resistance-test");
  assert.equal(worn.tests, 3);
});

test("trend verdicts combine into one bias", () => {
  assert.deepEqual(LR.combine(["up", "up"]), { bias: "up", strong: true });
  assert.deepEqual(LR.combine(["up", "flat"]), { bias: "up", strong: false });
  assert.deepEqual(LR.combine(["up", "down"]), { bias: "flat", strong: false });
  assert.deepEqual(LR.combine([]), { bias: "flat", strong: false });
});

test("the read: levels from 1-hour bars, events on 30-minute bars, odds when testing", () => {
  const pad = (n) => String(n).padStart(2, "0");
  // 1-hour bars: 20 sessions ranging 100-110 with a floor at 100 touched several times
  const h1 = [];
  for (let d = 0; d < 24; d++) for (let k = 0; k < 7; k++) {
    const c = 105 + 5 * Math.sin((d * 7 + k) / 3);
    h1.push({ d: `2026-11-${pad(1 + d)}T${pad(9 + k)}:30`, o: c, h: c + 0.4, l: c - 0.4, c, v: 5000 });
  }
  // 15-minute bars for the last few sessions: drifting down to sit on the floor
  const m15 = [];
  for (let d = 0; d < 6; d++) for (let k = 0; k < 26; k++) {
    const t = d * 26 + k, c = Math.max(99.68, 106 - t * 0.05);
    m15.push({ d: `2026-12-${pad(1 + d)}T${pad(Math.floor((570 + 15 * k) / 60))}:${pad((570 + 15 * k) % 60)}`, o: c + 0.03, h: c + 0.1, l: c - 0.1, c, v: 1000 });
  }
  const r = LR.levelRead({ "1h": h1, "15m": m15 }, 99.68);
  assert.ok(r, "a read");
  assert.ok(r.event, JSON.stringify({ s: r.support, res: r.resistance }));
  assert.equal(r.event.kind, "support-test");
  assert.ok(r.odds.chance >= 25 && r.odds.chance <= 75);
  assert.ok(r.odds.reasons.length > 0);
  assert.match(r.note, /^TESTING SUPPORT \d+\.\d\d( \(also a level on [^)]+\))?: \d+% chance it breaks/);
  assert.match(r.note, /30m–1h trend/);
  assert.equal(LR.levelRead({ "1h": h1.slice(0, 10), "15m": m15 }, 100), null, "not enough 1-hour history");
  assert.equal(r.tf, "1h"); assert.equal(r.watch, "30m");
  // the same bars read on 15-minute levels: its own levels, watched on 5-minute bars (none here: no read)
  assert.equal(LR.levelRead({ "1h": h1, "15m": m15 }, 99.68, { tf: "15m" }), null);
});

test("odds stay modest: every reason at once still lands inside the range, and the words follow the chance", async () => {
  const { W, ODDS_RANGE, oddsWord } = await import("../src/optlab/web/levelread.js");
  const up = Object.entries(W).filter(([k]) => k !== "base").reduce((a, [, w]) => a + Math.max(0, w) * (w > 0 ? 1 : 0), W.base);
  const dn = Object.entries(W).filter(([k]) => k !== "base").reduce((a, [, w]) => a + Math.min(0, w), W.base);
  // the weights alone stay near even (the clamp to 25-75% does the rest)
  assert.ok(100 / (1 + Math.exp(-up)) < 70 && 100 / (1 + Math.exp(-dn)) > 15);
  assert.deepEqual(ODDS_RANGE, [25, 75]);
  assert.equal(oddsWord(60), "leans break");
  assert.equal(oddsWord(50), "about even");
  assert.equal(oddsWord(40), "leans hold");
});

test("shared levels: real levels (2+ touches each) on another timeframe within 0.15%", () => {
  const sets = { "15m": { levels: [{ price: 100, touches: 2 }, { price: 103, touches: 1 }] }, "1h": { levels: [{ price: 100.12, touches: 3 }] },
                 "1d": { levels: [{ price: 100.4, touches: 4 }, { price: 103.05, touches: 2 }] } };
  assert.deepEqual(LR.sharedWith({ price: 100, touches: 2 }, "15m", sets), ["1h"]);       // daily 0.4 away: past 0.15%
  assert.deepEqual(LR.sharedWith({ price: 103, touches: 1 }, "15m", sets), [], "one touch: not a real level yet");
  assert.deepEqual(LR.sharedWith({ price: 100.12, touches: 3 }, "1h", sets), ["15m"]);    // both ways
  assert.deepEqual(LR.sharedWith({ price: 103.05, touches: 2 }, "1d", sets), [], "the 15m level there has one touch");
  assert.deepEqual(LR.sharedWith({ price: 101.5, touches: 5 }, "15m", sets), []);
});

test("a break is confirmed only by a finished bar of the levels' timeframe", () => {
  const h = [{ d: "2026-12-01T09:30", c: 1 }, { d: "2026-12-01T10:30", c: 2 }, { d: "2026-12-01T11:30", c: 3 }];
  assert.equal(LR.lastClosed(h, "1h", "2026-12-01T12:00").c, 2);           // the 11:30 bar is still forming
  assert.equal(LR.lastClosed(h, "1h", "2026-12-01T12:30").c, 3);
  assert.equal(LR.lastClosed([{ d: "2026-11-30", c: 9 }, { d: "2026-12-01", c: 8 }], "1d", "2026-12-01T15:00").c, 9);
});

test("long-term levels: distance, daily ATRs, and the chart's own levels in between", () => {
  const pad = (n) => String(n).padStart(2, "0");
  // daily bars swinging 90-110: highs near 110, lows near 90
  const d = [];
  for (let i = 0; i < 120; i++) {
    const c = 100 + 10 * Math.sin(i / 6), dt = new Date(Date.UTC(2026, 5, 1) + i * 86400e3);
    d.push({ d: `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`, o: c, h: c + 1, l: c - 1, c, v: 1e6 });
  }
  const cur = [{ price: 101, touches: 2 }, { price: 103, touches: 1 }, { price: 98, touches: 3 }, { price: 109.8, touches: 2 }];
  const rows = LR.longTermLevels(d, "1d", 100, cur);
  const r = rows.find((x) => x.kind === "R"), s = rows.find((x) => x.kind === "S");
  assert.ok(r && s, JSON.stringify(rows));
  assert.ok(r.price > 108 && r.pct > 8 && r.atrs > 0);
  assert.equal(r.between, 2, "101 and 103 sit between 100 and the daily high (109.8 is the same level)");
  assert.ok(r.onChart);
  assert.equal(s.between, 1);
  assert.deepEqual(LR.longTermLevels(d.slice(0, 5), "1d", 100, cur), []);
});

test("daily and weekly levels at the same price show once, as both", () => {
  const rows = [{ tf: "1d", kind: "R", price: 716.58, touches: 2 }, { tf: "1w", kind: "R", price: 716.9, touches: 3 },
                { tf: "1d", kind: "S", price: 686.75, touches: 2 }, { tf: "1w", kind: "R", price: 755.19, touches: 2 }];
  const m = LR.mergeLongTerm(rows, 705);
  assert.equal(m.length, 3);
  const both = m.find((r) => r.both);
  assert.equal(both.tf, "1w"); assert.equal(both.price, 716.9); assert.equal(both.touches, 5);
});
