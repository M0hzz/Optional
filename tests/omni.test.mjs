import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as O from "../src/optlab/web/omni.js";
import * as ST from "../src/optlab/web/structure.js";
import { IMPACT } from "../src/optlab/web/impact.js";
import { candles } from "./replay.test.mjs";

const row = (verdict, e6, half = [e6, e6], n = 100) => ({ e: { 1: 0, 3: 0, 6: e6, 12: 0, 24: 0 }, ci: 0.1, n, events: n, verdict, half });
const I = {
  main: 6,
  tf: {
    "1h|reentry|dn": row("WORKS", 0.5), "5m|retest-held|dn": row("BACKWARDS", -0.45), "5m|reentry|up": row("UNCLEAR", -0.2),
    "15m|reentry|up": row("UNCLEAR", 0.1), "1m|break-hold|up": row("UNCLEAR", 0.12, [0.1, 0.14]),
    "1m|break-hold|dn": row("UNCLEAR", 0.12, [0.3, -0.05]), "30m|rejection|up": row("TOO FEW", 0.9, [0.9, 0.9], 10),
  },
  all: { "reentry|up": row("WORKS", 0.24), "rejection|up": row("UNCLEAR", 0.02) },
};

test("grades: its own timeframe first, all timeframes when its own doesn't disagree", () => {
  assert.equal(O.grade("1h", "reentry", -1, I).tier, "proven");
  assert.equal(O.grade("1h", "reentry", -1, I).where, "tf");
  assert.equal(O.grade("5m", "retest-held", -1, I).tier, "against");
  const pooled = O.grade("15m", "reentry", 1, I);
  assert.equal(pooled.tier, "proven"); assert.equal(pooled.where, "all"); assert.equal(pooled.edge, 0.24);
  assert.notEqual(O.grade("5m", "reentry", 1, I).tier, "proven", "its own timeframe pointing the other way blocks the pooled WORKS");
  assert.equal(O.grade("1m", "break-hold", 1, I).tier, "leans", "+0.12 both halves");
  assert.equal(O.grade("1m", "break-hold", -1, I).tier, "unproven", "one half the wrong way");
  assert.equal(O.grade("30m", "rejection", 1, I).tier, "unproven", "too few on its own: falls back to the pooled row");
  const none = O.grade("1d", "gap-held", 1, I);
  assert.equal(none.tier, "unproven"); assert.equal(none.edge, null);
});

test("the real impact file: every key is a structure behaviour, and the proven rows the backtest found grade PROVEN", () => {
  const kinds = new Set(ST.KINDS);
  for (const k of [...Object.keys(IMPACT.tf).map((k) => k.split("|").slice(1).join("|")), ...Object.keys(IMPACT.all)]) {
    const [kind, d] = k.split("|");
    assert.ok(kinds.has(kind) && (d === "up" || d === "dn"), k);
  }
  for (const [k, r] of Object.entries(IMPACT.tf)) if (r.verdict === "WORKS") {
    const [tf, kind, d] = k.split("|");
    assert.equal(O.grade(tf, kind, d === "up" ? 1 : -1).tier, "proven", k);
  }
  assert.ok(IMPACT.confluence?.linked && IMPACT.confluence?.solo, "the confluence measurement is kept");
});

test("horizon in words", () => {
  assert.equal(O.horizonText("1m"), "6 min");
  assert.equal(O.horizonText("5m"), "30 min");
  assert.equal(O.horizonText("15m"), "1.5 hours");
  assert.equal(O.horizonText("1h"), "6 hours");
  assert.equal(O.horizonText("1d"), "6 days");
});

// curated-looking behaviours at given minutes (span end = start + tf length)
const ev = (tf, start, dir = 1) => ({ tf, dir, span: [start, start + (O.TF_MIN[tf] || 390)], links: [] });
function link(cur) { for (let a = 0; a < cur.length; a++) for (let b = 0; b < cur.length; b++) if (a !== b && cur[a].tf !== cur[b].tf && cur[a].dir === cur[b].dir) cur[a].links.push(b); return cur; }

test("links count only partners already closed: no look-ahead", () => {
  const cur = link([ev("1m", 603), ev("5m", 605)]);            // 1m closes 10:04, the 5m 10:10
  const L = O.knownLinks(cur);
  assert.deepEqual(L[0], [], "the 1-minute alert couldn't know the 5-minute candle yet");
  assert.deepEqual(L[1], ["1m"], "the 5-minute alert could");
});

test("a 1-minute run is known at its 3rd behaviour, not before", () => {
  const cur = [ev("1m", 600), ev("1m", 603), ev("1m", 606), ev("1m", 620), ev("1m", 622, -1)];
  assert.deepEqual(O.runSoFar(cur), [1, 2, 3, 1, 1]);
});

test("analyze on real-shaped candles: ids unique, 1-minute rule, impact only when graded", () => {
  const byTf = { "5m": candles(3, 12, "5m"), "1d": candles(3, 200, "1d") };
  const last = byTf["1d"].at(-1).d, clock = { day: last.slice(0, 10), minute: 16 * 60 + 1 };
  const al = O.analyze("TEST", byTf, clock);
  assert.ok(al.length > 0, "found behaviours");
  assert.equal(new Set(al.map((a) => a.id)).size, al.length);
  for (const a of al) {
    assert.ok(O.TIERS.includes(a.grade.tier));
    assert.equal(a.impact != null, (a.grade.tier === "proven" || a.grade.tier === "leans") && a.grade.edge != null && !!a.atr, a.id);
    assert.equal(a.inPlay, a.age < 6);
    if (a.tf !== "1m") assert.ok(a.shown);
  }
  for (let k = 1; k < al.length; k++) assert.ok(al[k - 1].at >= al[k].at, "newest first");
  const cache = new Map();
  assert.deepEqual(O.analyze("TEST", byTf, clock, IMPACT, cache), al, "a cache gives the same answer");
  const again = O.analyze("TEST", byTf, clock, IMPACT, cache);
  assert.deepEqual(again, al, "and again, from the cache");
  assert.equal(cache.size, 2);
});

const A = (tier, dir, edge, extra = {}) => ({ id: Math.random() + "", dir, inPlay: true, shown: true, age: 0, grade: { tier, edge }, ...extra });
test("ticker read: proven counts, leans half, against flips, unproven none", () => {
  assert.equal(O.readTicker([]).state, "QUIET");
  assert.equal(O.readTicker([A("unproven", 1, 0.3)]).state, "UNPROVEN ONLY");
  assert.equal(O.readTicker([A("proven", 1, 0.5)]).state, "BACKED UP");
  assert.equal(O.readTicker([A("leans", -1, 0.2)]).state, "LEANS DOWN");
  const flip = O.readTicker([A("against", -1, 0.45)]);
  assert.equal(flip.dir, 1, "a behaviour that has gone the other way counts the other way");
  assert.equal(O.readTicker([A("proven", 1, 0.5), A("proven", -1, 0.4)]).state, "MIXED");
  assert.equal(O.readTicker([A("proven", 1, 0.5, { inPlay: false })]).state, "QUIET", "out of play");
  assert.equal(O.readTicker([A("proven", 1, 0.5, { shown: false })]).state, "QUIET", "an unbacked 1-minute one");
});

test("fresh: first sweep only remembers; later only shown, latest-candle news; loud floors", () => {
  const seen = new Set(), a = A("proven", 1, 0.5, { id: "x" }), b = A("unproven", 1, 0, { id: "y", age: 4 });
  assert.deepEqual(O.fresh([a], seen, true), []);
  assert.deepEqual(O.fresh([a, b, A("proven", 1, 0.5, { id: "z", shown: false })], seen).map((x) => x.id), [], "y is late, z unbacked");
  assert.deepEqual(O.fresh([A("leans", 1, 0.2, { id: "w" })], seen).map((x) => x.id), ["w"]);
  assert.ok(O.loud(A("against", 1, 0.4)) && O.loud(A("proven", 1, 0.4)));
  assert.ok(!O.loud(A("leans", 1, 0.2)) && O.loud(A("leans", 1, 0.2), "leans"));
  assert.ok(!O.loud(A("unproven", 1, 0), "leans") && O.loud(A("unproven", 1, 0), "all"));
});

test("omni.js stays pure: no page, storage or network", () => {
  const src = readFileSync(new URL("../src/optlab/web/omni.js", import.meta.url), "utf8");
  for (const bad of ["document", "window", "localStorage", "fetch("]) assert.ok(!src.includes(bad), bad);
});

test("room to run: blocked when the next level that way is closer than the expected move", () => {
  const lv = { support: [{ price: 95 }], resistance: [{ price: 103 }] };
  assert.deepEqual(O.room(1, 100, 4.89, lv), { kind: "blocked", side: "R", need: 4.89, level: 103, dist: 3 });
  assert.equal(O.room(1, 100, 2, lv).kind, "room");
  assert.equal(O.room(-1, 100, 6, lv).kind, "blocked", "down: support 5 away");
  assert.equal(O.room(-1, 100, -2, lv).kind, "room", "the size of the move, whatever its sign");
  assert.equal(O.room(1, 100, 2, { support: [], resistance: [] }).kind, "open");
  assert.equal(O.room(1, 100, null, lv), null, "no impact, no check");
});

test("order: strongest read first either way, others keep their place", () => {
  const reads = new Map([["A", { score: 0.1 }], ["B", { score: -0.5 }], ["C", { score: 0 }], ["D", { score: 0.3 }]]);
  assert.deepEqual(O.order(["A", "B", "C", "D", "E"], reads), ["B", "D", "A", "C", "E"]);
});
