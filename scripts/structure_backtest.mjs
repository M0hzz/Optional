// Which structure behaviours have been worth anything: every behaviour structure.js finds (the same code the browser
// runs), its forward move in ATRs after 1, 3, 6, 12 and 24 candles, against the same ticker's own drift over the same
// days in the same direction, with behaviours that fired together on correlated tickers counted once
// (structstats.js has the method).
//
//   node scripts/structure_backtest.mjs [--base http://127.0.0.1:8000] [--tf 5m,15m,1h,1d] [--by kind|place|vol]
//                                       [--days 3660] [--seed 1] [--json out.json] SPY QQQ AAPL ...
//
// Needs optlab running (it reads /api/bars; --days adds the candle store's intraday history). Behaviours are read
// from candle 100 on, so levels and zones have history behind them.
import * as B from "../src/optlab/web/board.js";
import * as ST from "../src/optlab/web/structure.js";
import * as SS from "../src/optlab/web/structstats.js";
import { writeFileSync } from "node:fs";

const args = process.argv.slice(2);
let seed = 1, base = "http://127.0.0.1:8000", tfs = ["5m", "15m", "1h", "1d"], by = "kind", days = 3660, json = null;
for (;;) {
  const [k, v] = args;
  if (k === "--base") base = v; else if (k === "--tf") tfs = v.split(","); else if (k === "--by") by = v;
  else if (k === "--days") days = +v; else if (k === "--seed") seed = +v; else if (k === "--json") json = v; else break;
  args.splice(0, 2);
}
const syms = args.length ? args : ["SPY", "QQQ", "IWM", "DIA", "AAPL", "MSFT", "NVDA", "TSLA", "AMZN", "META", "GOOGL", "AMD",
  "JPM", "XOM", "UNH", "KO", "GLD", "TLT", "XLE", "COIN"];
const keyOf = by === "place" ? (e) => `${SS.keyKind(e)}|${e.place?.kind}`
  : by === "vol" ? (e) => `${SS.keyKind(e)}|${e.vol >= 1.5 ? "heavy" : "normal"}` : SS.keyKind;

let rs = (seed * 2654435761) % 2 ** 32;
const rand = () => ((rs = (rs * 1664525 + 1013904223) % 2 ** 32) / 2 ** 32);
const get = async (sym, tf) => {
  const q = tf === "1d" || tf === "1w" ? "" : `&days=${days}`;
  return (await (await fetch(`${base}/api/bars/${encodeURIComponent(sym)}?tf=${tf}${q}`)).json()).bars || [];
};

const all = [], spans = {};
for (const tf of tfs) {
  const series = {}, rows = [];
  for (const sym of syms) {
    const bars = await get(sym, tf);
    if (bars.length < 150) continue;
    series[sym] = bars;
    const cb = B.computeBoard(bars), events = ST.scan(bars, tf, { cb, from: 100 });
    rows.push(...SS.eventRows(sym, tf, bars, cb.atr, events, { keyOf }));
    // the placebo: as many random candles, random directions; the method should find nothing here
    const fake = events.map(() => { const i = 100 + Math.floor(rand() * (bars.length - 100)); return { i, d: bars[i].d, kind: "~placebo", dir: rand() < 0.5 ? 1 : -1 }; });
    rows.push(...SS.eventRows(sym, tf, bars, cb.atr, fake, { keyOf: () => "~placebo (random)" }));
    const [a, z] = spans[tf] || [bars[100].d, bars.at(-1).d];
    spans[tf] = [bars[100].d < a ? bars[100].d : a, bars.at(-1).d > z ? bars.at(-1).d : z];
    process.stderr.write(`${tf} ${sym} ${bars.length} candles, ${events.length} behaviours\n`);
  }
  const corr = SS.correlations(series);
  all.push(...SS.group(rows, corr));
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
show("BY TIMEFRAME (edge in ATRs at each horizon, in candles)", perTf);
show("ALL TIMEFRAMES TOGETHER", pooled);
const count = (v) => perTf.filter((L) => L.verdict === v && !L.key.startsWith("~")).length;
console.log(`\n${perTf.filter((L) => !L.key.startsWith("~")).length} rows: ${count("WORKS")} WORKS, ${count("BACKWARDS")} BACKWARDS, ${count("NOTHING")} NOTHING, ` +
  `${count("UNCLEAR")} UNCLEAR, ${count("TOO FEW")} TOO FEW. With this many rows, about ${Math.round(perTf.length * 0.05)} could pass by luck alone;`);
console.log("the halves check (both halves of the period on the same side) is there to catch those. ~placebo rows are");
console.log("random candles in random directions: if they ever read WORKS or BACKWARDS, distrust the whole table.");
if (json) writeFileSync(json, JSON.stringify({ syms, tfs, by, spans, perTf, pooled }, null, 1));
