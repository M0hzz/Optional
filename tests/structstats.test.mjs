import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as SS from "../src/optlab/web/structstats.js";

const near = (a, b, e = 1e-9) => Math.abs(a - b) <= e;

test("shared code: structure.js and everything it imports run outside the browser (no DOM, storage or network)", () => {
  const seen = new Set(), todo = ["structure.js", "structstats.js"];
  while (todo.length) {
    const f = todo.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    const src = readFileSync(new URL(`../src/optlab/web/${f}`, import.meta.url), "utf8");
    const code = src.replace(/\/\/.*$/gm, "");
    assert.doesNotMatch(code, /\b(document|window|localStorage|sessionStorage|fetch|navigator)\b/, `${f} touches the browser`);
    for (const m of code.matchAll(/from\s+"\.\/([^"]+)"/g)) todo.push(m[1]);
  }
  assert.ok(seen.has("board.js") && seen.has("levels.js"), [...seen].join(" "));
});

test("forward moves are in ATRs from the behaviour's close", () => {
  const bars = [10, 11, 13, 12].map((c) => ({ c })), F = SS.forwardMoves(bars, [2, 2, 2, 2], [1, 2]);
  assert.deepEqual([...F[1]].slice(0, 3), [0.5, 1, -0.5]);
  assert.ok(Number.isNaN(F[1][3]) && Number.isNaN(F[2][2]), "unknown past the end");
});

test("the baseline is the window's average leaving out the candle itself", () => {
  const f = Float64Array.from([1, 2, NaN, 4, 10]), mean = SS.windowMean(f);
  assert.ok(near(mean(1, 1), 1), "neighbours 1 and NaN → 1");
  assert.ok(near(mean(3, 1), 10), "neighbours NaN and 10");
  assert.ok(near(mean(2, 2), (1 + 2 + 4 + 10) / 4), "a NaN centre leaves nothing out");
  assert.ok(near(mean(4, 4, 2, 0), (1 + 2) / 2), "leaving out the 2 before as well");
});

test("edge takes out the ticker's own drift: a ▲ in a steady climb is worth nothing extra", () => {
  const bars = Array.from({ length: 200 }, (_, i) => ({ c: 100 + i, d: String(i).padStart(4, "0") }));
  const atr = bars.map(() => 2), ev = [{ i: 100, d: "0100", kind: "x", dir: 1 }, { i: 120, d: "0120", kind: "x", dir: -1 }];
  const [up, dn] = SS.eventRows("A", "1d", bars, atr, ev, { H: [6] });
  assert.equal(up.raw[6], 3); assert.ok(near(up.edge[6], 0), "the climb alone");
  assert.equal(dn.raw[6], -3); assert.ok(near(dn.edge[6], 0), "against the climb: bad raw, but no edge either way");
});

test("the move that made a behaviour doesn't leak into its baseline", () => {
  // flat, a 5-candle surge to the behaviour's candle, flat again: going up from just before the surge looks great
  const cs = [...Array(100).fill(100), 101, 102, 103, 104, 105, ...Array(100).fill(105)];
  const bars = cs.map((c, i) => ({ c, d: String(i).padStart(4, "0") })), atr = bars.map(() => 1);
  const [r] = SS.eventRows("A", "1d", bars, atr, [{ i: 104, d: "0104", kind: "x", dir: 1 }], { H: [6] });
  assert.equal(r.raw[6], 0, "nothing happened after it");
  assert.ok(near(r.edge[6], 0), `so no edge either way (baseline ${r.base[6]})`);
});

test("grouping: the same behaviour at the same moment on correlated tickers is one try; uncorrelated stay apart", () => {
  const row = (sym, d, e) => ({ sym, tf: "1h", d, key: "failed-break|up", edge: { 6: e }, raw: { 6: e } });
  const corr = new Map([["A|B", 0.9], ["B|A", 0.9], ["A|C", 0.1], ["C|A", 0.1], ["B|C", 0.1], ["C|B", 0.1]]);
  const rows = [row("A", "t1", 1), row("B", "t1", 0), row("C", "t1", -1), row("A", "t5", 2), row("A", "t2", 3)];
  rows.push({ ...row("B", "t3", 0), d: "t3" }, { ...row("B", "t4", 0), d: "t4" });
  const g = SS.group(rows, corr, { gap: 1 });
  const at = (sym, d) => g.find((x) => x.members.some((m) => m.sym === sym && m.d === d));
  assert.equal(at("A", "t1"), at("B", "t1"), "A and B together");
  assert.notEqual(at("A", "t1"), at("C", "t1"), "C on its own");
  assert.equal(at("A", "t2"), at("A", "t1"), "the next candle joins (gap 1)");
  assert.notEqual(at("A", "t5"), at("A", "t1"), "four candles later is a new try");
  assert.ok(near(at("A", "t1").edge[6], (1 + 0 + 3) / 3), "the group's edge is its members' average");
});

test("verdicts: works, backwards, nothing, too few", () => {
  const mk = (key, vals) => vals.map((e, k) => ({ tf: "1h", key, d: String(k).padStart(4, "0"), members: [{ raw: { 6: e } }], edge: { 6: e } }));
  const wobble = (m, n) => Array.from({ length: n }, (_, k) => m + (k % 2 ? 0.3 : -0.3));
  const L = SS.summarize([...mk("good", wobble(0.4, 40)), ...mk("bad", wobble(-0.4, 40)), ...mk("flat", wobble(0, 400)), ...mk("few", wobble(1, 10))], { H: [6] });
  const v = Object.fromEntries(L.map((x) => [x.key, x.verdict]));
  assert.deepEqual(v, { good: "WORKS", bad: "BACKWARDS", flat: "NOTHING", few: "TOO FEW" });
});

test("same-day groups count together for the range", () => {
  const v = [1, 1, 1, 1, -1, -1, -1, -1];
  const plain = SS.meanCI(v), lumped = SS.meanCI(v, ["a", "a", "a", "a", "b", "b", "b", "b"]);
  assert.equal(plain.m, lumped.m);
  assert.ok(lumped.ci > 2 * plain.ci, `two days, not eight tries (${plain.ci.toFixed(2)} → ${lumped.ci.toFixed(2)})`);
  assert.equal(SS.blockOf("1d", "2026-12-17"), "2026-12-14", "daily: the week's Monday");
  assert.equal(SS.blockOf("5m", "2026-12-17T10:05"), "2026-12-17");
});

test("correlations line up by candle time", () => {
  const a = [1, 2, 1, 2, 1, 2].map((c, k) => ({ d: `d${k}`, c })), b = a.map((x) => ({ ...x, c: x.c * 3 })), c = a.map((x, k) => ({ ...x, c: k % 3 ? 1 : 2 }));
  const r = SS.correlations({ a, b, c }, 3);
  assert.ok(near(r.get("a|b"), 1)); assert.ok(r.get("a|c") < 0.9);
});
