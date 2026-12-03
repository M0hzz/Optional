import test from "node:test";
import assert from "node:assert/strict";
import * as W from "../src/optlab/web/winners.js";
import * as E from "../src/optlab/web/entry.js";
import { bsPrice } from "../src/optlab/web/sim.js";

const pad = (n) => String(n).padStart(2, "0");
const hm = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
function fake(tf, rows) {
  const bars = rows.map((r) => ({ d: r.d, o: r.c, h: r.h ?? r.c, l: r.l ?? r.c, c: r.c, v: 1000 }));
  return { tf, bars, ends: bars.map((b) => E.endKey(b.d, tf)),
           st: { vwap: rows.map((r) => r.sv ?? 0), ema9: rows.map(() => 0), bias: rows.map(() => 0), zone: rows.map(() => 0), vol: rows.map(() => 0) } };
}
// a day of 5-minute bars from a path of closes
const day = (closes, date = "2026-12-01") => closes.map((c, k) => ({ d: `${date}T${hm(570 + 5 * k)}`, c, h: c + 0.02, l: c - 0.02 }));

test("realized volatility from the 20 daily closes before", () => {
  const daily = Array.from({ length: 30 }, (_, i) => ({ d: `2026-11-${pad(i + 1)}`, c: 100 * (i % 2 ? 1.01 : 1) }));
  const v = W.realizedVol(daily, "2026-11-30");
  assert.ok(v > 0.1 && v < 0.3, String(v));
  assert.equal(W.realizedVol([], "2026-11-30"), 0.25);
});

test("an option that gains 10% before losing 10% is a win; the stop first is not; the clock runs out", () => {
  const S = fake("5m", day([100, 100, 100.3, 100.6, 101, 101.5, 102]));
  const r = W.simulate(S, 0, 1, { target: 0.1, stop: 0.1, dte: 7, sigma: 0.2 });
  assert.equal(r.win, true);
  const p0 = bsPrice(100, 100, 7 / 365, 0.2, true);
  assert.ok(Math.abs(r.premium - p0) < 1e-9);
  assert.ok(r.gain >= 0.1);
  const put = W.simulate(S, 0, -1, { target: 0.1, stop: 0.1, dte: 7, sigma: 0.2 });
  assert.equal(put.win, false, "the same rise loses for a put");
  assert.equal(put.how, "stop");
  const flat = fake("5m", day(Array.from({ length: 78 }, () => 100)));
  const f = W.simulate(flat, 2, 1, { target: 0.1, stop: 0.5, dte: 2, sigma: 0.2 });
  assert.equal(f.win, false);
  assert.equal(f.how, "time", "a flat day: decay, no target, out at 15:45");
  assert.ok(f.gain < 0.02, "never more than the 2-cent wiggle");
});

test("snapshots use only closed bars; winners one per move; win rates by state", () => {
  const T = fake("5m", day([100, 100.1, 100.2]));
  const H = fake("1h", [{ d: "2026-12-01T09:30", c: 100, sv: 1 }, { d: "2026-12-01T10:30", c: 100, sv: -1 }]);
  const snap = W.snapshot({ "5m": T, "1h": H }, E.keyOf("2026-12-01", 640));
  assert.equal(snap["1h"].vwap, 1, "at 10:40 the 10:30 hour hasn't closed");
  assert.equal(snap["5m"].vwap, 0);
  const c = (i, side, win, vw) => ({ i, t: i, side, win, snap: { "5m": { vwap: vw, zone: 0, bias: 0, ema9: 0, vol: 0 } } });
  const cands = [c(1, 1, true, 1), c(2, 1, true, 1), c(3, 1, false, 1), c(9, 1, true, -1), c(10, 1, false, -1), c(11, -1, true, -1)];
  assert.deepEqual(W.distinct(cands, 1).map((x) => x.i), [1, 9]);
  const r = W.rates(cands, 1);
  assert.deepEqual(r.base, { n: 5, wins: 3 });
  assert.deepEqual(r.cells["5m"].vwap[1], { n: 3, wins: 2 });
  assert.deepEqual(r.cells["5m"].vwap[-1], { n: 2, wins: 1 });
});

test("combinations are found on the early part and checked on the unseen part", () => {
  const cands = [];
  for (let i = 0; i < 200; i++) {
    const a = i % 2 ? 1 : -1, b = i % 3 ? 1 : -1;
    // early on, a & b green wins; later it doesn't (a fluke that shouldn't survive)
    const win = i < 140 ? a === 1 && b === 1 : i % 5 === 0;
    cands.push({ i, t: i, side: 1, win, snap: { "5m": { vwap: a, zone: 0, bias: 0, ema9: b, vol: 0 } } });
  }
  const r = W.combos(cands, 1, { minN: 10 });
  const top = r.found[0];
  assert.deepEqual([top.a, top.b].map((x) => x.join(" ")).sort(), ["5m ema9 1", "5m vwap 1"]);
  assert.equal(top.rate, 1, "perfect on the part it was found on");
  assert.ok(top.test.wins / top.test.n < 0.5, "and much worse on the part it never saw");
});

test("learning from winners: weights, the chance now, and the proof on unseen history", () => {
  // calls win when 5m VWAP is red (a dip), whatever else; every 3rd moment
  const cands = [];
  for (let i = 0; i < 300; i++) {
    const vw = i % 3 === 0 ? -1 : 1, ema = i % 2 ? 1 : -1;
    cands.push({ i: i * 5, t: i, side: 1, win: vw === -1 ? i % 10 !== 0 : i % 7 === 0, snap: { "5m": { vwap: vw, zone: 0, bias: 0, ema9: ema, vol: 0 } } });
  }
  const m = W.learn(cands, 1);
  assert.ok(m.w["5m|vwap|-1"].lift > 1 && m.w["5m|vwap|1"].lift < 0);
  assert.ok(Math.abs(m.w["5m|ema9|1"].lift) < 0.3, "a state unrelated to winning gets little weight");
  const dip = W.chance(m, { "5m": { vwap: -1, zone: 0, bias: 0, ema9: 1, vol: 0 } }), rip = W.chance(m, { "5m": { vwap: 1, zone: 0, bias: 0, ema9: 1, vol: 0 } });
  assert.ok(dip > m.base + 0.1 && rip < m.base, `${dip} ${rip} ${m.base}`);
  assert.equal(W.drivers(m, 1)[0].k, "vwap");
  const pr = W.proof(cands, 1);
  assert.ok(pr.picks.length > 5);
  assert.ok(pr.picks.every((c) => c.snap["5m"].vwap === -1), "on unseen history it picks the dips");
  assert.ok(pr.wins / pr.picks.length > pr.any.wins / pr.any.n + 0.2, "and they beat any moment there");
  assert.equal(W.learn(cands.slice(0, 10), 1), null, "too little to learn from");
});

test("no take-profit: the option rides to the stop or the clock", () => {
  const S = fake("5m", day([100, 100, 100.3, 100.6, 101, 101.5, 102]));
  const r = W.simulate(S, 0, 1, { target: null, stop: 0.1, dte: 7, sigma: 0.2 });
  assert.equal(r, null, "still running at the end of the data");
  const full = fake("5m", day(Array.from({ length: 78 }, (_, k) => 100 + 0.03 * k)));
  const t = W.simulate(full, 0, 1, { target: null, stop: 0.1, dte: 7, sigma: 0.2 });
  assert.equal(t.how, "time");
  assert.equal(t.win, true);
  assert.ok(t.exitGain > 0.5, "held to 15:45 on a steady climb");
  const s = W.simulate(full, 0, -1, { target: null, stop: null, dte: 7, sigma: 0.2 });
  assert.equal(s.how, "time", "no stop either: only the clock ends it");
  assert.ok(s.exitGain < -0.3);
});
