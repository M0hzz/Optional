// Walk-forward check of a setup against random entries, graded the way SIGNALS → SCORES grades live signals:
// target 1 ATR in the signal's direction, stop 1 ATR against it, 20 bars to get there, a bar reaching both counts
// as the stop, a timeout scores where price ended (in ATRs, -1 to +1).
//
//   node scripts/setup_backtest.mjs [--base http://127.0.0.1:8000] [--tf 1h] [--seed 1] SPY QQQ AAPL ...
//
// Needs optlab running (it reads /api/bars). Setup tested: WITH THE TREND, the bar's TREND vote (readBoard: 3 or
// more of VWAP, S-VWAP, EMA 9, FRVP and BIAS) turning to agree with the daily trend (close above its 50-day average
// and above where it was 20 sessions ago for up; the mirror for down; days finished before this bar only).
// Rows printed:
//   RANDOM          every bar, a random direction: the baseline any setup must beat
//   TREND ANY TIME  every bar with a daily trend, in its direction: what the daily trend alone is worth
//   WITH THE TREND  the setup
//   AGAINST TREND   the vote turning against the daily trend, traded its way: the opposite idea, for contrast
import { readBoard } from "../src/optlab/web/board.js";
import { atr } from "../src/optlab/web/levels.js";

const args = process.argv.slice(2);
let base = "http://127.0.0.1:8000", tf = "1h", seed = 1;
for (;;) {
  if (args[0] === "--base") { base = args[1]; args.splice(0, 2); } else if (args[0] === "--tf") { tf = args[1]; args.splice(0, 2); }
  else if (args[0] === "--seed") { seed = +args[1]; args.splice(0, 2); } else break;
}
const syms = args.length ? args : ["SPY", "QQQ", "IWM", "AAPL", "MSFT", "NVDA", "TSLA", "AMZN", "META", "GOOGL", "AMD", "JPM"];
const HORIZON = 20;
let rs = seed * 2654435761 % 2 ** 32;
const rand = () => ((rs = (rs * 1664525 + 1013904223) % 2 ** 32) / 2 ** 32);

export function gradeAt(bars, j, dir, a) {
  const entry = bars[j].c;
  for (let k = j + 1; k <= Math.min(j + HORIZON, bars.length - 1); k++) {
    const up = bars[k].h >= entry + a, dn = bars[k].l <= entry - a;
    if (up || dn) return up && dn ? -1 : (up ? 1 : -1) * dir;
  }
  if (j + HORIZON >= bars.length) return null;
  return Math.max(-1, Math.min(1, ((bars[j + HORIZON].c - entry) / a) * dir)) * 0.999;   // timeout: never exactly ±1
}

function dailyTrend(daily, day) {
  let i = daily.length - 1;
  while (i >= 0 && daily[i].d >= day) i--;                  // days finished before this one
  if (i < 50) return 0;
  const c = daily[i].c, sma = daily.slice(i - 49, i + 1).reduce((s, b) => s + b.c, 0) / 50, past = daily[i - 20].c;
  return c > sma && c > past ? 1 : c < sma && c < past ? -1 : 0;
}

const rows = { RANDOM: [], "TREND ANY TIME": [], "WITH THE TREND": [], "AGAINST TREND": [] };
for (const sym of syms) {
  let bars, daily;
  try {
    const get = async (t) => (await (await fetch(`${base}/api/bars/${encodeURIComponent(sym)}?tf=${t}`)).json()).bars || [];
    [bars, daily] = await Promise.all([get(tf), get("1d")]);
  } catch (e) { console.error(sym, e.message); continue; }
  let prev = null;
  for (let j = 60; j < bars.length - 1; j++) {
    const a = atr(bars.slice(0, j + 1));
    if (!(a > 0)) continue;
    const trend = dailyTrend(daily, bars[j].d.slice(0, 10));
    const v = readBoard(bars.slice(Math.max(0, j - 399), j + 1))?.verdict.tone, tone = v === "up" ? 1 : v === "down" ? -1 : 0;
    const add = (row, dir) => { const r = gradeAt(bars, j, dir, a); if (r !== null) rows[row].push(r); };
    add("RANDOM", rand() < 0.5 ? 1 : -1);
    if (trend) add("TREND ANY TIME", trend);
    if (prev !== null && tone !== prev && tone) {
      if (tone === trend) add("WITH THE TREND", trend);
      else if (trend && tone === -trend) add("AGAINST TREND", tone);
    }
    prev = tone;
  }
  process.stderr.write(`${sym} `);
}
process.stderr.write("\n");

const stat = (xs) => {
  const t = xs.filter((r) => r === 1).length, s = xs.filter((r) => r === -1).length, d = t + s, p = d ? t / d : 0;
  return { n: xs.length, d, win: p, m: d ? 1.96 * Math.sqrt(p * (1 - p) / d) : 0, r: xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0 };
};
const rnd = stat(rows.RANDOM);
console.log(`${tf} bars, ${syms.length} tickers. WIN % = targets / (targets + stops); vs RANDOM = difference, with its 95% margin.`);
console.log("SETUP".padEnd(16), "SIGNALS".padStart(8), "WIN %".padStart(12), "AVG R".padStart(7), "vs RANDOM".padStart(16));
for (const [k, xs] of Object.entries(rows)) {
  const s = stat(xs), diff = s.win - rnd.win, m = 1.96 * Math.sqrt(s.win * (1 - s.win) / (s.d || 1) + rnd.win * (1 - rnd.win) / (rnd.d || 1));
  console.log(k.padEnd(16), String(s.n).padStart(8), `${(100 * s.win).toFixed(1)} ±${(100 * s.m).toFixed(1)}`.padStart(12),
    s.r.toFixed(3).padStart(7), k === "RANDOM" ? "".padStart(16) : `${diff >= 0 ? "+" : ""}${(100 * diff).toFixed(1)} ±${(100 * m).toFixed(1)}`.padStart(16));
}
