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
  assert.deepEqual(B.BOARD.map(([k]) => k), ["vwap", "zone", "bias", "ema9", "vol"]);
});
