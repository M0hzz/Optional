import test from "node:test";
import assert from "node:assert/strict";
import * as D from "../src/optlab/web/datahealth.js";

test("ages: short words, and the age now includes the time since it arrived", () => {
  assert.equal(D.ageText(4.4), "4s"); assert.equal(D.ageText(185), "3m"); assert.equal(D.ageText(7300), "2h");
  assert.equal(D.ageNow({ age: 10, recv: 1000 }, 6000), 15);
  assert.equal(D.ageNow(null), null);
});

test("problems: a source down, a stale price, stale candles, a silent server", () => {
  const now = 1_000_000_000;
  const health = { now: now / 1000, options: "cboe", sources: {
    "Yahoo prices": { state: "down", last_ok: now / 1000 - 180, last_error: "HTTP 429", failures: 4 },
    "Yahoo candles": { state: "up", last_ok: now / 1000 - 5, failures: 0 },
    "Nasdaq earnings": { state: "down", last_ok: null, last_error: "HTTP 500", failures: 1 },
  } };
  const p = D.problems({ health, sym: "SPY", open: true, now, lastAnswer: now - 2000,
                         quote: { age: 70, recv: now, stale: true }, bars: { age: 900, recv: now, stale: true, tf: "15m" } });
  assert.deepEqual(p.map((x) => x.level), ["down", "stale", "stale"]);
  assert.match(p[0].text, /Yahoo prices: no good answer for 3m \(HTTP 429\)/);
  assert.ok(!p.some((x) => /Nasdaq/.test(x.text)), "earnings aren't worth a banner");
  assert.match(p[1].text, /SPY price is 1m old/);
  assert.match(p[2].text, /15m candles are 15m old/);
  assert.match(D.problems({ health: null, now, lastAnswer: now - 45000 })[0].text, /hasn't answered for 45s/);
  assert.deepEqual(D.problems({ health: { sources: {} }, quote: { age: 2, recv: now }, open: true, now, lastAnswer: now }), []);
  // after the close an old price is normal; only a failed refresh counts
  assert.deepEqual(D.problems({ quote: { age: 400, recv: now }, open: false, now, lastAnswer: now }), []);
});

test("the price chip: source and age, and the last trade's time when it is old", () => {
  const now = Date.UTC(2026, 11, 14, 22, 0);           // 17:00 New York
  const c = D.quoteChip({ source: "Yahoo", age: 2, recv: now, time: Date.UTC(2026, 11, 14, 21, 0) / 1000 }, false, now);
  assert.equal(c.text, "YAHOO · 2s · LAST TRADE 16:00 ET");
  assert.equal(c.cls, "");
  assert.equal(D.quoteChip({ age: 90, recv: now, time: now / 1000 }, true, now).cls, "bad");
  assert.equal(D.keySources({ options: "tastytrade" })[2], "Tastytrade options");
});

test("sources failing for the same reason make one line", () => {
  const now = 1_000_000_000, t = now / 1000, err = "Couldn't reach query1.finance.yahoo.com (connection failed).";
  const health = { now: t, options: "cboe", sources: {
    "Yahoo prices": { state: "down", last_ok: t - 40, last_error: err }, "Yahoo candles": { state: "down", last_ok: t - 44, last_error: err },
    "CBOE options": { state: "down", last_ok: t - 50, last_error: "HTTP 403" } } };
  const p = D.problems({ health, now, lastAnswer: now });
  assert.equal(p.length, 2);
  assert.equal(p[0].text, `Yahoo prices, Yahoo candles: no good answer for 40s (${err})`);
  assert.match(p[1].text, /^CBOE options: .*HTTP 403/);
});
