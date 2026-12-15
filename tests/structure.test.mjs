import test from "node:test";
import assert from "node:assert/strict";
import * as ST from "../src/optlab/web/structure.js";
import * as B from "../src/optlab/web/board.js";
import { candles } from "./replay.test.mjs";

// daily candles around a flat line at 100, then the closes we script (each candle: open at the last close)
function around(script, base = 40) {
  const out = [];
  let p = 101;
  const day = (k) => { const d = new Date(Date.UTC(2026, 0, 1) + k * 86400e3); return d.toISOString().slice(0, 10); };
  for (let k = 0; k < base; k++) {                       // swings touching 100 (support) and 104 (resistance)
    const c = [101, 100.2, 101, 102.5, 103.8, 102.5, 101][k % 7];
    out.push({ d: day(k), o: p, h: Math.max(p, c) + 0.2, l: Math.min(p, c) - 0.2, c, v: 1000 });
    p = c;
  }
  for (const [k, x] of script.entries()) {
    const c = typeof x === "number" ? x : x.c;
    out.push({ d: day(base + k), o: x.o ?? p, h: x.h ?? Math.max(p, c) + 0.1, l: x.l ?? Math.min(p, c) - 0.1, c, v: x.v ?? 1000 });
    p = c;
  }
  return out;
}
const kinds = (bars, from) => ST.scan(bars, "1d", { from }).filter((e) => e.place.kind === "level").map((e) => `${e.kind}${e.dir > 0 ? "+" : "-"}@${e.i}`);

test("the places: swing levels with 2+ touches, the value area, from candles before the one read", () => {
  const bars = around([101]);
  const P = ST.placesAt(bars, "1d", B.computeBoard(bars), bars.length - 1);
  const lv = P.list.filter((p) => p.kind === "level").map((p) => p.price);
  assert.ok(lv.some((x) => Math.abs(x - 100) < 0.3), `support near 100 (${lv})`);
  assert.ok(lv.some((x) => Math.abs(x - 104) < 0.3), `resistance near 104 (${lv})`);
  assert.ok(P.vah > P.val, "a value area");
});

test("failed break: below support, back above within 3 candles", () => {
  const bars = around([100.5, 98.8, 101.2]);
  assert.ok(kinds(bars, 40).includes(`failed-break+@${bars.length - 1}`), kinds(bars, 40).join(" "));
});

test("break and hold: two closes below after sitting above", () => {
  const bars = around([100.8, 101, 98.6, 98.3]);
  assert.ok(kinds(bars, 40).includes(`break-hold-@${bars.length - 1}`), kinds(bars, 40).join(" "));
});

test("rejection: a wick into support, closed back well above", () => {
  const bars = around([101.5, { o: 101.4, h: 101.7, l: 99.9, c: 101.6 }]);
  assert.ok(kinds(bars, 40).includes(`rejection+@${bars.length - 1}`), kinds(bars, 40).join(" "));
});

test("the reading: where price is, in words", () => {
  const bars = around([100.5, 98.8, 101.2]);
  const r = ST.read(bars, "1d");
  assert.equal(r.last.kind, "failed-break");
  assert.match(ST.eventLine(r.last, r.ago), /^FAILED BREAK DOWN level \(\d+ touches\) 100\.\d\d ▲ · 1\.0× vol · this candle$/);
  assert.match(ST.whereLine(r.where), /value/);
});

test("no look-ahead: every behaviour is found the same on only the candles up to it", () => {
  for (const [bars, tf] of [[candles(3, 8), "5m"], [candles(3, 160, "1d"), "1d"]]) {
    const full = ST.scan(bars, tf, { from: 60 }).map((e) => `${e.kind}|${e.dir}|${e.i}|${e.place.kind}|${e.place.price.toFixed(3)}`);
    assert.ok(full.length > 5, `${tf}: some behaviours (${full.length})`);
    for (let n = 80; n <= bars.length; n += 37) {
      const cut = bars.slice(0, n);
      const part = ST.scan(cut, tf, { from: 60 }).map((e) => `${e.kind}|${e.dir}|${e.i}|${e.place.kind}|${e.place.price.toFixed(3)}`);
      assert.deepEqual(part, full.filter((x) => +x.split("|")[2] < n), `${tf}: up to candle ${n}`);
    }
  }
});

test("only closed candles are read", () => {
  const bars = [{ d: "2026-12-15T09:30" }, { d: "2026-12-15T09:35" }, { d: "2026-12-15T09:40" }];
  assert.equal(ST.closedOnly(bars, "5m", { day: "2026-12-15", minute: 582 }).length, 2, "at 09:42 the 09:40 candle is still forming");
  assert.equal(ST.closedOnly(bars, "5m", { day: "2026-12-15", minute: 585 }).length, 3);
});
