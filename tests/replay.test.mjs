// Does the timelapse cheat? Each candle's squares, computed on only the candles up to it (what the board could have
// shown live), must equal the same candle's squares computed on the full history (what the replay shows). Run on
// candles busy enough that supply and demand zones form, get touched and break, and the volume profile moves.
import test from "node:test";
import assert from "node:assert/strict";
import * as B from "../src/optlab/web/board.js";
import * as TL from "../src/optlab/web/timelapse.js";

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

// n sessions of 5-minute candles (78 a day), a random walk with trends, volume heavier at the open and close and
// occasional spikes; or daily candles.
export function candles(seed, sessions = 8, tf = "5m") {
  const r = rng(seed), out = [];
  let p = 100, drift = 0;
  const day0 = new Date("2026-11-02T12:00:00Z");
  for (let d = 0, made = 0; made < sessions; d++) {
    const day = new Date(day0.getTime() + d * 86400e3);
    if (day.getUTCDay() === 0 || day.getUTCDay() === 6) continue;
    made++;
    const iso = day.toISOString().slice(0, 10);
    if (tf === "1d") {
      drift = r() < 0.1 ? (r() - 0.5) * 0.02 : drift;
      const o = p, c = p * (1 + drift + (r() - 0.5) * 0.03);
      out.push({ d: iso, o, h: Math.max(o, c) * (1 + r() * 0.01), l: Math.min(o, c) * (1 - r() * 0.01), c, v: Math.round(1e6 * (0.5 + r() * (r() < 0.1 ? 4 : 1))) });
      p = c;
      continue;
    }
    for (let k = 0; k < 78; k++) {
      if (r() < 0.05) drift = (r() - 0.5) * 0.004;
      const o = p, c = p * (1 + drift + (r() - 0.5) * 0.004);
      const m = 570 + 5 * k, shape = k < 6 || k > 72 ? 2.5 : 1;
      const v = Math.round(1e4 * shape * (0.5 + r()) * (r() < 0.06 ? 4 : 1));
      out.push({ d: `${iso}T${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`,
                 o, h: Math.max(o, c) * (1 + r() * 0.0015), l: Math.min(o, c) * (1 - r() * 0.0015), c, v });
      p = c;
    }
  }
  return out;
}

function assertNoLookAhead(bars, label) {
  const full = B.computeBoard(bars);
  let zones = 0;
  for (let i = 21; i < bars.length; i++) {
    const cut = bars.slice(0, i + 1);
    const live = B.boardAt(cut, B.computeBoard(cut), i), replay = B.boardAt(bars, full, i);
    assert.deepEqual(replay, live, `${label}: candle ${i} (${bars[i].d}) differs`);
    if (replay.zone && replay.zone.s !== 0) zones++;
  }
  return zones;
}

test("no look-ahead: every square on every 5-minute candle, live vs replay", () => {
  for (const seed of [3, 9]) {
    const bars = candles(seed, 10);
    const full = B.computeBoard(bars);
    assert.ok(full.created.length >= 4, `seed ${seed}: zones formed (${full.created.length})`);
    assert.ok(full.created.some((z) => z.broken), `seed ${seed}: some zone broke`);
    const inZone = assertNoLookAhead(bars, `seed ${seed}`);
    assert.ok(inZone > 20, `seed ${seed}: candles inside a zone (${inZone})`);
  }
});

test("no look-ahead on daily candles", () => {
  assertNoLookAhead(candles(3, 160, "1d"), "daily");
});

test("no look-ahead in the timelapse's VOL", () => {
  const bars = candles(4, 6);
  const full = TL.volScores(bars, "5m");
  for (let i = 0; i < bars.length; i += 7) assert.deepEqual(TL.volScores(bars.slice(0, i + 1), "5m")[i], full[i], `candle ${i}`);
});

test("the timelapse's VOL is the live board's VOL", async () => {
  const V = await import("../src/optlab/web/vol.js");
  const after = { day: "2099-01-01", minute: 1000, weekday: false };     // a clock after every candle: nothing forming
  for (const [bars, tf] of [[candles(4, 6), "5m"], [candles(3, 160, "1d"), "1d"]]) {
    const tl = TL.volScores(bars, tf);
    for (let i = 30; i < bars.length; i += 11) {
      const live = V.barScore(bars.slice(0, i + 1), tf, after);
      assert.equal(live?.s ?? null, tl[i]?.s ?? null, `${tf} candle ${i}`);
    }
  }
});

test("warm-up: no colour until each square has enough history to be trusted", () => {
  const bars = candles(3, 10);
  const ready = TL.readyAt(bars, "5m"), t = TL.timeline(bars, "5m", bars.length);
  assert.equal(ready.rvol, 3 * 78, "RVOL waits for 3 earlier sessions");
  for (const [k] of TL.KEYS) {
    if (!t.runs[k].length) continue;
    assert.ok(t.runs[k][0].i0 >= (ready[k] || 21), `${k} starts at ${t.runs[k][0].i0}`);
    if (ready[k] > 21) assert.equal(t.warm[k].i1, ready[k] - 1, `${k} marked as warming up`);
  }
  assert.ok(!t.changes.some((c) => c.i === t.runs[c.key][0].i0), "the first colour after warming up isn't a change");
});
