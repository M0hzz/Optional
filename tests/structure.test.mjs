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

test("level identity: a level that drifts as touches are added keeps one id", () => {
  // support near 100, then new touches a little higher pull its average up
  const bars = around([101.5, { o: 101.5, h: 101.8, l: 100.45, c: 101.4 }, 102.5, 103.5, 102, { o: 102, h: 102.2, l: 100.5, c: 101.2 }, 102, 103, 102.5]);
  const cb = B.computeBoard(bars), T = ST.tracker(), seen = [];
  for (let i = 25; i < bars.length; i++) {
    const P = ST.track(T, bars, "1d", cb, i);
    const s = P.list.filter((p) => p.kind === "level" && Math.abs(p.price - 100.2) < 0.6)[0];
    if (s) seen.push([s.id, s.price]);
  }
  const ids = new Set(seen.map((x) => x[0])), prices = seen.map((x) => x[1]);
  assert.ok(Math.max(...prices) - Math.min(...prices) > 0.05, `the level drifted (${[...new Set(prices)]})`);
  assert.equal(ids.size, 1, `one id: ${[...ids]}`);
});

test("cooldowns are keyed to the place's id", () => {
  const ev = ST.scan(candles(3, 8), "5m", { from: 60 });
  assert.ok(ev.length && ev.every((e) => e.place.id), "every behaviour names its place's id");
  const last = new Map();
  for (const e of ev) {
    const k = `${e.kind}|${e.dir}|${e.place.id}`;
    if (last.has(k)) assert.ok(e.i - last.get(k) >= ST.S.cool, `${k} repeated after ${e.i - last.get(k)} candles`);
    last.set(k, e.i);
  }
});

test("a failed break is judged against the level as it stood when the break started", () => {
  const bars = around([100.5, 98.8, 101.2]), cb = B.computeBoard(bars), i = bars.length - 1;
  const run = (shift) => {
    const T = ST.tracker();
    for (let j = 25; j < i; j++) ST.track(T, bars, "1d", cb, j);
    if (shift) for (const [id, h] of T.hist) if (id.startsWith("L")) for (const j of [i - 1, i - 2, i - 3]) {
      const r = h.get(j); if (r && Math.abs(r.price - 100) < 0.6) h.set(j, { ...r, price: 98 });
    }
    return ST.eventsAt(bars, "1d", cb, i, T).filter((e) => e.kind === "failed-break" && e.place.kind === "level");
  };
  const ok = run(false);
  assert.equal(ok.length, 1, "fires against the level at the break");
  assert.ok(Math.abs(ok[0].place.price - 100) < 0.6, "and names that level");
  assert.equal(run(true).length, 0, "had the level been at 98 when the break started, 98.8 was never beyond it");
});

test("rejection needs a real candle: a tiny one with a wick into support doesn't count", () => {
  const tiny = around([101.5, { o: 100.62, h: 100.65, l: 100.1, c: 100.64 }]);
  const a = B.computeBoard(tiny).atr[tiny.length - 2];
  assert.ok(0.55 < ST.S.minBar * a, `the test candle is under the minimum (ATR ${a.toFixed(2)})`);
  assert.ok(!kinds(tiny, 40).includes(`rejection+@${tiny.length - 1}`), kinds(tiny, 40).join(" "));
});

test("opening range and yesterday's range use the regular session only", () => {
  const bars = [], pad = (n) => String(n).padStart(2, "0");
  const add = (day, m, h, l) => bars.push({ d: `${day}T${pad(Math.floor(m / 60))}:${pad(m % 60)}`, o: (h + l) / 2, h, l, c: (h + l) / 2, v: 1000 });
  for (let m = 570; m < 960; m += 5) add("2026-12-14", m, 101, 99);
  for (let m = 960; m < 1200; m += 5) add("2026-12-14", m, 120, 80);        // after hours: wild, must be ignored
  for (let m = 240; m < 570; m += 5) add("2026-12-15", m, 130, 70);         // pre-market: wild, must be ignored
  for (let m = 570; m < 600; m += 5) add("2026-12-15", m, 100.5, 99.5);
  for (let m = 600; m < 700; m += 5) add("2026-12-15", m, 100.2, 99.8);
  const P = ST.placesAt(bars, "5m", B.computeBoard(bars), bars.length - 1);
  const at = (k) => P.list.find((p) => p.kind === k)?.price;
  assert.deepEqual([at("OR high"), at("OR low")], [100.5, 99.5], "opening range from 09:30–10:00");
  assert.deepEqual([at("PD high"), at("PD low"), at("PD close")], [101, 99, 100], "yesterday's regular session");
  const pre = ST.placesAt(bars, "5m", B.computeBoard(bars), bars.findIndex((b) => b.d === "2026-12-15T05:00"));
  assert.ok(!pre.list.some((p) => p.kind.startsWith("OR") || p.kind.startsWith("PD")), "no session places outside the session");
  // a day missing its 09:30 candle has no opening range (and no gap)
  const late = bars.filter((b) => b.d !== "2026-12-15T09:30");
  const L = ST.placesAt(late, "5m", B.computeBoard(late), late.length - 1);
  assert.ok(!L.list.some((p) => p.kind.startsWith("OR") || p.kind === "PD close"), "no opening range without the open");
});

test("timelapse list: 1-minute behaviours only with another timeframe or in a run", () => {
  const ev = (tf, d, dir) => ({ tf, d, dir, kind: "failed-break" });
  const c = ST.curate([
    ev("1m", "2026-12-15T10:31", 1),            // inside the 10:30 5-minute candle, same way → with 5m
    ev("5m", "2026-12-15T10:30", 1),
    ev("1m", "2026-12-15T11:02", -1),           // alone → left out
    ev("1m", "2026-12-15T12:00", 1), ev("1m", "2026-12-15T12:03", 1), ev("1m", "2026-12-15T12:07", 1),   // a run of 3
    ev("1m", "2026-12-15T13:00", -1),           // a 5-minute behaviour nearby but the other way → left out
    ev("5m", "2026-12-15T13:00", 1),
    ev("1m", "2026-12-15T14:10", 1),            // same day as a daily behaviour pointing the same way
    ev("1d", "2026-12-16", 1), ev("1m", "2026-12-16T15:59", 1),   // a daily behaviour alone doesn't back a 1-minute one
  ]);
  const keep = c.filter((e) => e.tf === "1m").map((e) => `${e.d.slice(11)}:${e.keep ? "Y" : "n"}`);
  assert.deepEqual(keep, ["10:31:Y", "11:02:n", "12:00:Y", "12:03:Y", "12:07:Y", "13:00:n", "14:10:n", "15:59:n"]);
  assert.deepEqual(c[1].with, ["1m"], "the 5-minute one knows the 1-minute agreed");
  assert.equal(c.find((e) => e.d === "2026-12-15T12:03").run, 3);
  assert.ok(c.filter((e) => e.tf !== "1m").every((e) => e.keep), "5 minutes and up are always listed");
  assert.ok(ST.TF_RANK["1d"] > ST.TF_RANK["1h"] && ST.TF_RANK["1h"] > ST.TF_RANK["5m"]);
});

test("linked behaviours group under the longest timeframe, without snowballing", () => {
  const ev = (tf, d, dir) => ({ tf, d, dir, kind: "break-hold" });
  const c = ST.curate([
    ev("1h", "2026-12-15T10:30", 1), ev("15m", "2026-12-15T10:45", 1), ev("5m", "2026-12-15T10:50", 1), ev("1m", "2026-12-15T10:52", 1),
    ev("5m", "2026-12-15T13:00", 1), ev("1m", "2026-12-15T13:02", 1),        // a separate pair later
    ev("15m", "2026-12-15T13:00", -1),                                         // other direction: on its own
    ev("1d", "2026-12-15", 1),                                                  // daily stays on its own row
  ]);
  const g = ST.linkGroups(c).map((x) => x.members.map((e) => `${e.tf}@${e.d.slice(11) || "day"}`).join(" "));
  assert.deepEqual(g.sort(), ["15m@13:00", "1d@day", "1h@10:30 15m@10:45 5m@10:50 1m@10:52", "5m@13:00 1m@13:02"].sort());
});
