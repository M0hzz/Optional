import test from "node:test";
import assert from "node:assert/strict";
import * as B from "../src/optlab/web/board.js";

// 60 quiet bars around 100, then a hard drop through VWAP on heavy volume, then a recovery.
function bars() {
  const out = [];
  for (let i = 0; i < 60; i++) { const c = 100 + 0.3 * Math.sin(i); out.push({ d: `b${i}`, o: c - 0.05, h: c + 0.3, l: c - 0.3, c, v: 1000 }); }
  out.push({ d: "drop", o: 100.2, h: 100.4, l: 97.6, c: 97.8, v: 5000 });                // crosses under VWAP, big body, heavy
  for (let i = 0; i < 5; i++) out.push({ d: `low${i}`, o: 97.8, h: 98.2, l: 97.4, c: 97.9, v: 1000 });
  return out;
}

test("moving VWAP is the 20-bar volume-weighted typical price", () => {
  const b = bars(), cb = B.computeBoard(b);
  const i = 40, sl = b.slice(i - 19, i + 1);
  const want = sl.reduce((a, x) => a + ((x.h + x.l + x.c) / 3) * x.v, 0) / sl.reduce((a, x) => a + x.v, 0);
  assert.ok(Math.abs(cb.vwap[i] - want) < 1e-9);
  assert.equal(cb.vwap[18], null, "not until 20 bars");
});

test("a supply zone forms on a heavy cross under VWAP, from high + 0.5% down to VWAP", () => {
  const b = bars(), cb = B.computeBoard(b);
  assert.equal(cb.created.length, 1);
  const z = cb.created[0];
  assert.equal(z.kind, "supply");
  assert.equal(z.i, 60);
  assert.ok(Math.abs(z.top - 100.4 * 1.005) < 1e-9);
  assert.ok(Math.abs(z.bottom - cb.vwap[60]) < 1e-9);
  assert.equal(cb.inZone[60], -1, "the bar that made it is in it");
  assert.equal(cb.activeS.at(-1), 1);
  const sq = B.boardAt(b, cb, 60);
  assert.ok(sq.zone.s < -0.2 && /supply zone/.test(sq.zone.text));
  assert.ok(sq.vwap.s < -0.2, "closed under VWAP");
  assert.ok(sq.ema9.s < -0.2, "closed under EMA 9");
  assert.ok(sq.bias.s < 0 && /BEAR/.test(sq.bias.text));
  assert.equal(B.boardAt(b, cb, b.length - 1).zone.s, 0, "later bars below the zone aren't in it");
});

test("a close above the top breaks a supply zone for good", () => {
  const b = bars();
  b.push({ d: "rip", o: 98, h: 101.6, l: 97.9, c: 101.5, v: 1000 });                   // closes above 100.4 x 1.005
  const cb = B.computeBoard(b);
  assert.equal(cb.supply[0].broken, true);
  assert.equal(cb.activeS.at(-1), 0);
});

test("quiet crosses make no zone; at most 5 of a kind are kept", () => {
  const b = bars();
  b[60].v = 1000;                                                                      // the drop on normal volume
  assert.equal(B.computeBoard(b).created.length, 0);
  // many heavy crosses down and up: the oldest zones are dropped
  const many = bars().slice(0, 60);
  for (let k = 0; k < 8; k++) {
    many.push({ d: `dn${k}`, o: 100.3, h: 100.5, l: 98.9, c: 99.0, v: 6000 });
    for (let j = 0; j < 3; j++) many.push({ d: `q${k}${j}`, o: 99, h: 99.2, l: 98.8, c: 99, v: 1000 });
    many.push({ d: `up${k}`, o: 99, h: 101.2, l: 98.9, c: 101, v: 6000 });
    for (let j = 0; j < 3; j++) many.push({ d: `r${k}${j}`, o: 100, h: 100.2, l: 99.8, c: 100, v: 1000 });
  }
  const cb = B.computeBoard(many);
  assert.ok(cb.created.length > 10);
  assert.ok(cb.supply.length <= 5 && cb.demand.length <= 5);
});

test("the board's dead band", () => {
  assert.equal(B.stateOf(0.25), 1);
  assert.equal(B.stateOf(0.15, 1), 1);
  assert.equal(B.stateOf(0.15, 0), 0);
  assert.deepEqual(B.BOARD.map(([k]) => k), ["vwap", "svwap", "ema9", "vol", "rvol"], "only squares that measure a direction; zones and the profile are structure");
});

test("the session VWAP starts again at each open and grows bands from the session's spread", () => {
  const pad = (n) => String(n).padStart(2, "0");
  const bars = [];
  for (const day of ["2026-12-01", "2026-12-02"]) {
    for (let k = 0; k < 6; k++) {
      const m = 570 + 5 * k, c = day === "2026-12-01" ? 100 + k : 200 - k;
      bars.push({ d: `${day}T${pad(Math.floor(m / 60))}:${pad(m % 60)}`, o: c, h: c + 0.5, l: c - 0.5, c, v: 1000 * (k + 1) });
    }
  }
  const sv = B.sessionVWAP(bars);
  assert.equal(sv.vwap[0], 100, "first bar: its own typical price");
  assert.equal(sv.dev[0], 0);
  assert.equal(sv.start[0], true);
  // by hand: sum(src x vol) / sum(vol) over the first day's bars
  const want = [0, 1, 2, 3, 4, 5].reduce((a, k) => a + (100 + k) * 1000 * (k + 1), 0) / [1, 2, 3, 4, 5, 6].reduce((a, k) => a + 1000 * k, 0);
  assert.ok(Math.abs(sv.vwap[5] - want) < 1e-9);
  assert.ok(sv.dev[5] > 0 && Math.abs(sv.u1[5] - (sv.vwap[5] + sv.dev[5])) < 1e-9 && Math.abs(sv.l2[5] - (sv.vwap[5] - 2 * sv.dev[5])) < 1e-9);
  assert.equal(sv.vwap[6], 200, "the next day starts again");
  assert.equal(sv.start[6], true);
  assert.equal(B.sessionVWAP([{ d: "2026-12-01", o: 1, h: 1, l: 1, c: 1, v: 1 }]).vwap[0], null, "daily bars: none");
  // the square: day 1 climbs, so the last bar is well above its session VWAP; day 2 falls
  const cb = B.computeBoard([...Array.from({ length: 30 }, (_, k) => ({ d: `2026-11-30T${pad(Math.floor((570 + 5 * k) / 60))}:${pad((570 + 5 * k) % 60)}`, o: 100, h: 100.5, l: 99.5, c: 100, v: 1000 })), ...bars]);
  const up = B.boardAt([...Array(30), ...bars].map((x, i) => x || { d: "", o: 100, h: 100, l: 100, c: 100, v: 1 }), cb, 35);
  assert.ok(up.svwap.s > 0.2 && /\+1σ|\+2σ/.test(up.svwap.mark), JSON.stringify(up.svwap));
  const down = B.boardAt([...Array(30), ...bars].map((x) => x || { d: "", o: 100, h: 100, l: 100, c: 100, v: 1 }), cb, 41);
  assert.ok(down.svwap.s < -0.2);
  assert.match(down.svwap.text, /σ from session VWAP/);
});

test("time-of-day cumulative RVOL: today's running volume against earlier sessions' at the same bar", () => {
  const pad = (n) => String(n).padStart(2, "0");
  const day = (date, vols) => vols.map((v, k) => ({ d: `${date}T${pad(Math.floor((570 + 5 * k) / 60))}:${pad((570 + 5 * k) % 60)}`, o: 100, h: 100, l: 100, c: 100, v }));
  const bars = [...day("2026-12-01", [100, 100, 100]), ...day("2026-12-02", [300, 100, 100]), ...day("2026-12-03", [400, 400, 400])];
  const r = B.todRVOL(bars);
  assert.equal(r.rvol[0], null, "the first session has nothing to compare with");
  assert.equal(r.rvol[3], 3, "day 2 bar 1: 300 vs 100");
  assert.equal(r.rvol[5], 500 / 300, "day 2 bar 3: 500 vs 300 cumulative");
  // day 3 bar 2: 800 vs the average of 200 and 400
  assert.equal(r.rvol[7], 800 / 300);
  assert.equal(r.slot[7], 1);
  assert.equal(B.todRVOL(day("2026-12-01", [1]).map((b) => ({ ...b, d: b.d.slice(0, 10) }))).rvol[0], null, "daily bars: none");
  // only the previous `lookback` sessions count
  const many = [];
  for (let k = 1; k <= 25; k++) many.push(...day(`2026-11-${pad(k)}`, [k <= 3 ? 1000 : 100]));
  assert.equal(B.todRVOL(many, 20).rvol.at(-1), 1, "the 1000s fell out of the last 20");
  // squares at the script's thresholds
  const flat = Array.from({ length: 30 }, (_, k) => ({ d: "", o: 1, h: 1, l: 1, c: 1 + (k % 2) * 0.01, v: 1 }));
  const sq = (rv) => B.boardAt(flat, { vwap: [], ema9: [], rvol: { rvol: Array(30).fill(rv), slot: Array(30).fill(4) } }, 25).rvol;
  assert.equal(B.stateOf(sq(1.5).s), 1, "green from 1.5");
  assert.equal(B.stateOf(sq(1.45).s), 0);
  assert.equal(B.stateOf(sq(0.79).s), -1, "red under 0.8");
  assert.equal(B.stateOf(sq(0.81).s), 0);
  assert.equal(sq(2.1).mark, "2×");
  assert.equal(sq(2.5).s, 1);
  assert.match(sq(1.6).text, /1\.60× .* ELEVATED/);
});

test("fixed-range volume profile: POC, value area grown towards the busier side, and the square", () => {
  // 20 bars: 10 heavy ones sitting at 100-101, the rest light and spread up to 110
  const bars = [];
  for (let k = 0; k < 10; k++) bars.push({ d: `a${k}`, o: 100.2, h: 100.9, l: 100, c: 100.8, v: 1000 });
  for (let k = 0; k < 10; k++) bars.push({ d: `b${k}`, o: 101 + k * 0.9, h: 101 + k * 0.9 + 0.9, l: 101 + k * 0.9, c: 101 + k * 0.9 + 0.1, v: 10 });
  const p = B.volumeProfile(bars, bars.length - 1, { lookback: 100, rows: 10, valueArea: 70, min: 20 });
  assert.equal(p.lo, 100); assert.ok(Math.abs(p.hi - 110) < 1e-9);
  assert.equal(p.rowH, 1);
  assert.equal(p.pocRow, 0, "the heavy bars sit in the bottom row");
  assert.equal(p.poc, 100.5);
  const all = p.total.reduce((a, x) => a + x, 0);
  assert.ok(Math.abs(all - 10 * 1000 - 10 * 10) < 1e-9, "every share counted once");
  assert.equal(p.down[0], 0, "up bars land in up");
  assert.equal(p.vaLowRow, 0); assert.equal(p.vaHighRow, 0, "the bottom row alone holds over 70%");
  assert.equal(p.val, 100); assert.equal(p.vah, 101);
  assert.equal(B.volumeProfile(bars.slice(0, 19)), null, "not before 20 bars");
  // a tie grows the value area upwards
  const flat = Array.from({ length: 20 }, (_, k) => ({ d: `f${k}`, o: 0, h: 3, l: 0, c: 1, v: 30 }));
  const q = B.volumeProfile(flat, 19, { lookback: 100, rows: 3, valueArea: 50, min: 20 });
  assert.equal(q.pocRow, 0); assert.equal(q.vaHighRow, 1); assert.equal(q.vaLowRow, 0);
  // the square
  const s = B.frvpSeries(bars);
  assert.equal(s.poc[18], null); assert.ok(Math.abs(s.poc[19] - (100 + 0.5 / 3)) < 1e-9, "30 rows by default");
  const at = (c) => { const b = Array.from({ length: 30 }, (_, k) => ({ d: "", o: 100, h: 100, l: 100, c: k === 25 ? c : 100 + (k % 2) * 0.01, v: 1 })); return B.boardAt(b, { vwap: [], ema9: [], frvp: { poc: Array(30).fill(100), vah: Array(30).fill(102), val: Array(30).fill(98), rowH: Array(30).fill(0.5) } }, 25).frvp; };
  assert.equal(B.stateOf(at(102.1).s), 1, "above the value area");
  assert.equal(at(104).s, 1);
  assert.equal(B.stateOf(at(97.9).s), -1, "below it");
  assert.equal(B.stateOf(at(101.9).s), 0, "inside it");
  assert.ok(at(101).s > 0 && at(99).s < 0, "leaning to the POC's side");
  assert.equal(at(100.1).mark, "POC");
  assert.match(at(103).text, /above the value area .*POC 100\.00/);
});

test("the tab's TREND cards come from the board: a steady climb is an uptrend", () => {
  const pad = (n) => String(n).padStart(2, "0"), up = [];
  for (let d = 1; d <= 3; d++) for (let k = 0; k < 60; k++) {
    const m = 570 + 5 * k, c = 100 + (d - 1) * 6 + k * 0.1 + (k % 3 === 0 ? -0.05 : 0.05);
    up.push({ d: `2026-12-0${d}T${pad(Math.floor(m / 60))}:${pad(m % 60)}`, o: c - 0.05, h: c + 0.1, l: c - 0.1, c, v: 1000 });
  }
  const r = B.readBoard(up);
  assert.equal(r.verdict.value, "UPTREND", JSON.stringify(r.verdict));
  assert.equal(r.vwap.tone, "up"); assert.equal(r.ema9.value, "ABOVE");
  assert.equal(r.short.tone, r.ema9.tone, "the short term is EMA 9");
  assert.match(r.verdict.text, /of 3 \(VWAP, S-VWAP, EMA 9\)/);
  assert.equal(B.readBoard(up.slice(0, 20)), null, "not before 30 bars");
  const down = up.map((b, i, a) => ({ ...a[a.length - 1 - i], d: b.d }));
  assert.equal(B.readBoard(down).verdict.value, "DOWNTREND");
  // daily bars: no S-VWAP, the other two decide
  const daily = up.slice(0, 120).map((b, i) => ({ ...b, d: `2026-${pad(1 + Math.floor(i / 28))}-${pad(1 + (i % 28))}` }));
  const rd = B.readBoard(daily);
  assert.equal(rd.svwap, undefined); assert.match(rd.verdict.text, /of 2/); assert.equal(rd.verdict.value, "UPTREND");
});

test("simulated closes become bars at the next bar times; events fire on the board's indicators", () => {
  const ext = B.extendBars([{ d: "2026-12-04T15:55", o: 1, h: 1, l: 1, c: 10, v: 100 }], [11, 9], "5m", 2);
  assert.deepEqual(ext.map((b) => b.d), ["2026-12-04T15:55", "2026-12-07T09:30", "2026-12-07T09:35"], "Friday's close, then Monday's open");
  assert.deepEqual([ext[1].o, ext[1].h, ext[1].l, ext[1].v, ext[2].l], [10, 11, 10, 200, 9]);
  assert.deepEqual(B.extendBars([{ d: "2026-12-04", o: 1, h: 1, l: 1, c: 1, v: 1 }], [2], "1w").map((b) => b.d), ["2026-12-04", "2026-12-11"]);
  const pad = (n) => String(n).padStart(2, "0"), bars = [];
  for (let k = 0; k < 60; k++) { const m = 570 + 5 * k; bars.push({ d: `2026-12-01T${pad(Math.floor(m / 60))}:${pad(m % 60)}`, o: 100, h: 100.2, l: 99.8, c: 100 + (k % 2) * 0.01, v: 1000 }); }
  bars[59].c = 99.85;                                  // the last real bar closes under both lines
  const all = B.extendBars(bars, [101, 102], "5m");
  const ev = B.boardEvents(all, 60, { resistance: 101.5 });
  const labels = ev.map((e) => e.label);
  assert.ok(labels.includes("CROSSES ABOVE VWAP") && labels.includes("CROSSES ABOVE EMA 9") && labels.includes("BREAKS RESISTANCE"), labels.join(", "));
  assert.ok(ev.every((e) => e.i >= 60));
});
