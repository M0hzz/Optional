// Pickier signals (setup.js): the market's mood, each setup's reasons for and against, its state, and "no good
// setup right now".
import test from "node:test";
import assert from "node:assert/strict";
import { efficiency, marketMood, earningsSoon, evaluateSetup, createTracker } from "../src/optlab/web/setup.js";

const line = (closes) => closes.map((c) => ({ c, h: c + 0.1, l: c - 0.1 }));

test("efficiency: straight lines trend, back-and-forth is choppy", () => {
  assert.equal(efficiency(line(Array.from({ length: 21 }, (_, i) => 100 + i))).word, "trending up");
  assert.equal(efficiency(line(Array.from({ length: 21 }, (_, i) => 100 + (i % 2)))).word, "choppy");
  assert.equal(efficiency(line([1, 2, 3])), null);
});

test("market mood: panic beats everything; otherwise SPY's last session", () => {
  const up = line(Array.from({ length: 14 }, (_, i) => 600 + i));
  assert.equal(marketMood({ spy30: up }).word, "trending up");
  const p = marketMood({ spy30: up, vixQuote: { price: 34, change_pct: 4 } });
  assert.ok(p.panicky && p.word === "panicky" && p.why === "VIX 34.0");
  assert.ok(marketMood({ spy30: up, spyQuote: { change_pct: -3 } }).panicky);
  assert.equal(marketMood({}), null);
});

test("earnings count only before the setup would play out", () => {
  const clock = { day: "2026-12-14", minute: 600 };          // a Monday, 10:00
  assert.ok(earningsSoon({ date: "2026-12-14", when: "amc" }, "5m", clock));
  assert.equal(earningsSoon({ date: "2026-12-14", when: "bmo" }, "5m", clock), null);     // already out
  assert.equal(earningsSoon({ date: "2026-12-16", when: "amc" }, "5m", clock), null);     // 5-min setups last hours
  assert.ok(earningsSoon({ date: "2026-12-16", when: "amc" }, "1h", clock));              // hourly: about 3 days
  assert.ok(earningsSoon({ date: "2027-01-08", when: "amc" }, "1d", clock));              // daily: 20 sessions
});

const read = (kind, extra = {}) => ({
  tf: "1h", price: 101, band: 0.1,
  event: { kind, role: kind.startsWith("support") ? "support" : "resistance", level: 100, confirmed: true, ...extra.event },
  htf: { bias: "up" }, ltf: { bias: "up", n: 3 }, levels: [{ price: 100 }, { price: 104 }], odds: extra.odds ?? null,
});

test("a confirmed bounce with the trend and room is a good setup", () => {
  const s = evaluateSetup(read("support-bounce"), { atr: 1.2, mood: { word: "choppy", dir: 0 } });
  assert.equal(s.state, "confirmed");
  assert.ok(s.good, s.reason);
  assert.ok(s.pros.some((x) => x.includes("levels tend to hold")) && s.pros.some((x) => x.includes("Room")));
});

test("no good setup: panic, earnings, developing, stale, too little for it, or between levels", () => {
  const ctx = { atr: 1.2, mood: { word: "mixed", dir: 0 } };
  const panic = evaluateSetup(read("support-bounce"), { ...ctx, mood: { word: "panicky", panicky: true, why: "VIX 35" } });
  assert.ok(!panic.good && /panicky/.test(panic.reason));
  assert.ok(/earnings/.test(evaluateSetup(read("support-bounce"), { ...ctx, earn: { text: "today after the close" } }).reason));
  const dev = evaluateSetup(read("resistance-broke", { event: { confirmed: false } }), ctx);
  assert.ok(dev.state === "developing" && !dev.good);
  const late = evaluateSetup({ ...read("support-bounce"), price: 101.5 }, { ...ctx, atr: 1 });
  assert.equal(late.state, "stale");
  const against = evaluateSetup({ ...read("support-bounce"), htf: { bias: "down" }, ltf: { bias: "down", n: 3 } }, ctx);
  assert.ok(!against.good && against.cons.length >= 2);
  const none = evaluateSetup({ tf: "1h", price: 101, event: null, support: { price: 99 }, resistance: null });
  assert.ok(none.verdict === "NO GOOD SETUP RIGHT NOW" && /Between levels/.test(none.reason));
  const even = evaluateSetup(read("support-test", { odds: { chance: 50 } }), ctx);
  assert.ok(even.dir === 0 && even.state === "developing" && !even.good);
});

test("breaks: choppy markets and light volume argue against", () => {
  const s = evaluateSetup(read("resistance-broke"), { atr: 1.2, mood: { word: "choppy", dir: 0 }, rvol: 0.5 });
  assert.ok(s.cons.some((x) => x.includes("breaks often fail")) && s.cons.some((x) => x.includes("Light volume")));
});

test("tracker: 1 ATR against invalidates; going back through the level shows the old one as invalidated", () => {
  const track = createTracker(), t0 = 1e12;
  const s = () => ({ ...evaluateSetup(read("support-bounce"), { atr: 2 }), atr: 2 });
  assert.equal(track("A|1h", s(), 101, t0).state, "confirmed");
  assert.equal(track("A|1h", s(), 98.9, t0 + 60e3).state, "invalidated");
  const t2 = createTracker();
  t2("B|1h", s(), 101, t0);
  const gone = t2("B|1h", evaluateSetup({ tf: "1h", price: 99.5, event: null }), 99.5, t0 + 60e3);
  assert.equal(gone.previous?.state, "invalidated");
  const t3 = createTracker();
  t3("C|1h", s(), 101, t0);
  assert.equal(t3("C|1h", s(), 101.2, t0 + 21 * 3600e3).state, "stale");      // 21 hourly candles later
});

test("the backtest line says how far the evidence goes", async () => {
  const { backtestLine } = await import("../src/optlab/web/setup.js");
  assert.equal(backtestLine("1h").tone, "good");
  assert.equal(backtestLine("30m").tone, "even");
  assert.equal(backtestLine("1w").tone, "none");
});
