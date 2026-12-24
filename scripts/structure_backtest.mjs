// Which structure behaviours have been worth anything: every behaviour structure.js finds (the same code the browser
// runs), its forward move in ATRs after 1, 3, 6, 12 and 24 candles, against the same ticker's own drift over the same
// days in the same direction, with behaviours that fired together on correlated tickers counted once
// (structstats.js has the method).
//
//   node scripts/structure_backtest.mjs [--base http://127.0.0.1:8000] [--tf 5m,15m,1h,1d] [--by kind|place|vol]
//                                       [--days 3660] [--seed 1] [--json out.json] [--emit impact.js] SPY ...
//
// --by linked splits each behaviour into LINKED (another intraday timeframe had a behaviour the same way at the same
// time, structure.js curate(), whose candle had already closed: no look-ahead) and SOLO, counted only over the days every intraday timeframe has candles for that
// ticker. The +LINKED and +SOLO rows (all behaviours together) are always printed: does confluence add impact?
// --emit writes the results as src/optlab/web/impact.js for the Omni-Console to grade alerts with.
//
// Needs optlab running (it reads /api/bars; --days adds the candle store's intraday history). Behaviours are read
// from candle 100 on, so levels and zones have history behind them.
import * as B from "../src/optlab/web/board.js";
import * as ST from "../src/optlab/web/structure.js";
import * as SS from "../src/optlab/web/structstats.js";
import { writeFileSync } from "node:fs";

const args = process.argv.slice(2);
let seed = 1, base = "http://127.0.0.1:8000", tfs = ["5m", "15m", "1h", "1d"], by = "kind", days = 3660, json = null, emit = null;
for (;;) {
  const [k, v] = args;
  if (k === "--base") base = v; else if (k === "--tf") tfs = v.split(","); else if (k === "--by") by = v;
  else if (k === "--days") days = +v; else if (k === "--seed") seed = +v; else if (k === "--json") json = v; else if (k === "--emit") emit = v; else break;
  args.splice(0, 2);
}
const syms = args.length ? args : ["SPY", "QQQ", "IWM", "DIA", "AAPL", "MSFT", "NVDA", "TSLA", "AMZN", "META", "GOOGL", "AMD",
  "JPM", "XOM", "UNH", "KO", "GLD", "TLT", "XLE", "COIN"];
const keyOf = by === "place" ? (e) => `${SS.keyKind(e)}|${e.place?.kind}`
  : by === "vol" ? (e) => `${SS.keyKind(e)}|${e.vol >= 1.5 ? "heavy" : "normal"}`
  : by === "linked" ? (e) => (e.linked == null ? null : `${SS.keyKind(e)}|${e.linked ? "linked" : "solo"}`) : SS.keyKind;
const INTRADAY = new Set(["1m", "5m", "15m", "30m", "1h"]);

let rs = (seed * 2654435761) % 2 ** 32;
const rand = () => ((rs = (rs * 1664525 + 1013904223) % 2 ** 32) / 2 ** 32);
const get = async (sym, tf) => {
  const q = tf === "1d" || tf === "1w" ? "" : `&days=${days}`;
  return (await (await fetch(`${base}/api/bars/${encodeURIComponent(sym)}?tf=${tf}${q}`)).json()).bars || [];
};

// pass 1: every ticker's candles and behaviours on every timeframe
const got = {}, spans = {};
for (const tf of tfs) for (const sym of syms) {
  const bars = await get(sym, tf);
  if (bars.length < 150) continue;
  const cb = B.computeBoard(bars), events = ST.scan(bars, tf, { cb, from: 100 }).map((e) => ({ ...e, tf }));
  (got[tf] ||= {})[sym] = { bars, cb, events };
  const [a, z] = spans[tf] || [bars[100].d, bars.at(-1).d];
  spans[tf] = [bars[100].d < a ? bars[100].d : a, bars.at(-1).d > z ? bars.at(-1).d : z];
  process.stderr.write(`${tf} ${sym} ${bars.length} candles, ${events.length} behaviours\n`);
}
// pass 2: linked or solo, per ticker, over the days every intraday timeframe covers (null outside them or on daily)
const itfs = tfs.filter((t) => INTRADAY.has(t));
for (const sym of syms) {
  const have = itfs.filter((t) => got[t]?.[sym]);
  if (have.length < 2) continue;
  const from = have.map((t) => got[t][sym].bars[100].d.slice(0, 10)).sort().at(-1);
  const evs = have.flatMap((t) => got[t][sym].events.filter((e) => e.d.slice(0, 10) >= from));
  const cur = ST.curate(evs);
  // linked only by partners already closed when this candle closed: what a live alert could know at that moment
  cur.forEach((c, k) => { evs[k].linked = c.links.some((j) => INTRADAY.has(cur[j].tf) && cur[j].span[1] <= c.span[1]); });
}
const all = [];
for (const tf of tfs) {
  const series = {}, rows = [];
  for (const [sym, { bars, cb, events }] of Object.entries(got[tf] || {})) {
    series[sym] = bars;
    rows.push(...SS.eventRows(sym, tf, bars, cb.atr, events, { keyOf }).filter((r) => r.key != null));
    const lk = events.filter((e) => e.linked != null);
    rows.push(...SS.eventRows(sym, tf, bars, cb.atr, lk, { keyOf: (e) => (e.linked ? "+LINKED (2+ timeframes)" : "+SOLO (one timeframe)") }));
    rows.push(...SS.eventRows(sym, tf, bars, cb.atr, lk, { keyOf: (e) => `+${SS.keyKind(e)}|${e.linked ? "linked" : "solo"}` }));
    // the placebo: as many random candles, random directions; the method should find nothing here
    const fake = events.map(() => { const i = 100 + Math.floor(rand() * (bars.length - 100)); return { i, d: bars[i].d, kind: "~placebo", dir: rand() < 0.5 ? 1 : -1 }; });
    rows.push(...SS.eventRows(sym, tf, bars, cb.atr, fake, { keyOf: () => "~placebo (random)" }));
  }
  all.push(...SS.group(rows, SS.correlations(series)));
}

const f = (x, d = 2) => (Number.isNaN(x) || x == null ? "—" : `${x >= 0 ? "+" : ""}${x.toFixed(d)}`);
const show = (title, lines) => {
  console.log(`\n${title}`);
  console.log(`${"TF".padEnd(4)} ${"BEHAVIOUR".padEnd(34)} ${"EVENTS".padStart(6)} ${"GROUPS".padStart(6)}  ` +
    SS.HORIZONS.map((h) => `+${h}`.padStart(6)).join(" ") + `   EDGE @${SS.OPT.main} ±95%   HALVES        VERDICT`);
  for (const L of lines) {
    const m = L.at[SS.OPT.main];
    console.log(`${L.tf.padEnd(4)} ${L.key.replace(/\|/g, " ").padEnd(34)} ${String(L.events).padStart(6)} ${String(L.groups).padStart(6)}  ` +
      SS.HORIZONS.map((h) => f(L.at[h].m).padStart(6)).join(" ") +
      `   ${f(m.m).padStart(6)} ±${Number.isNaN(m.ci) ? "—" : m.ci.toFixed(2)}`.padEnd(18) +
      `${f(L.half[0])} ${f(L.half[1])}`.padEnd(14) + L.verdict);
  }
};
console.log(`Structure backtest: ${syms.length} tickers. Edge = forward move in ATRs in the behaviour's direction minus the`);
console.log(`same ticker's average move that way over the same days (within max(50 candles, 2 days) either side). Groups: same behaviour,`);
console.log(`same timeframe, within ${SS.OPT.gap} candle, same or correlated (ρ ≥ ${SS.OPT.rho}) tickers, counted once.`);
for (const tf of tfs) if (spans[tf]) console.log(`  ${tf}: ${spans[tf][0].slice(0, 10)} to ${spans[tf][1].slice(0, 10)}`);
const perTf = SS.summarize(all), pooled = SS.summarize(all, { byTf: false });
const shown = (L) => by === "linked" || !/^\+[a-z]/.test(L.key);      // per-behaviour linked/solo rows: only with --by linked
show("BY TIMEFRAME (edge in ATRs at each horizon, in candles)", perTf.filter(shown));
show("ALL TIMEFRAMES TOGETHER", pooled.filter(shown));
const real = (L) => !/^[~+]/.test(L.key);
const count = (v) => perTf.filter((L) => L.verdict === v && real(L)).length;
console.log(`\n${perTf.filter(real).length} rows: ${count("WORKS")} WORKS, ${count("BACKWARDS")} BACKWARDS, ${count("NOTHING")} NOTHING, ` +
  `${count("UNCLEAR")} UNCLEAR, ${count("TOO FEW")} TOO FEW. With this many rows, about ${Math.round(perTf.length * 0.05)} could pass by luck alone;`);
console.log("the halves check (both halves of the period on the same side) is there to catch those. ~placebo rows are");
console.log("random candles in random directions: if they ever read WORKS or BACKWARDS, distrust the whole table.");
if (json) writeFileSync(json, JSON.stringify({ syms, tfs, by, spans, perTf, pooled }, null, 1));
if (emit) {
  const pack = (L) => ({ e: Object.fromEntries(SS.HORIZONS.map((h) => [h, L.at[h].m == null || Number.isNaN(L.at[h].m) ? null : +L.at[h].m.toFixed(3)])),
    ci: Number.isNaN(L.at[SS.OPT.main].ci) ? null : +L.at[SS.OPT.main].ci.toFixed(3), n: L.groups, events: L.events, verdict: L.verdict,
    half: L.half.map((x) => (Number.isNaN(x) ? null : +x.toFixed(3))) });
  const out = { made: new Date().toISOString().slice(0, 10), by, main: SS.OPT.main, tickers: syms.length,
    spans: Object.fromEntries(Object.entries(spans).map(([t, [a, z]]) => [t, [a.slice(0, 10), z.slice(0, 10)]])),
    tf: Object.fromEntries(perTf.filter(real).map((L) => [`${L.tf}|${L.key}`, pack(L)])),
    all: Object.fromEntries(pooled.filter(real).map((L) => [L.key, pack(L)])),
    // does a link to another timeframe (already closed when this one closed) add anything? measured, not assumed
    confluence: Object.fromEntries(pooled.filter((L) => /^\+(LINKED|SOLO)/.test(L.key)).map((L) => [L.key.startsWith("+LINKED") ? "linked" : "solo", pack(L)])),
    placebo: Object.fromEntries(perTf.filter((L) => L.key.startsWith("~")).map((L) => [L.tf, pack(L)])) };
  writeFileSync(emit, `// What each structure behaviour has been worth: written by\n//   node scripts/structure_backtest.mjs --by ${by} --emit ${emit}\n` +
    `// (edge in ATRs after 1/3/6/12/24 candles against the same ticker's drift; see structstats.js). Don't edit by hand.\n` +
    `export const IMPACT = ${JSON.stringify(out, null, 1)};\n`);
  console.log(`\nwrote ${emit}`);
}
