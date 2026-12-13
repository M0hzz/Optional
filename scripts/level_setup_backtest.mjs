// Walk-forward check of the level setups (setup.js) and the GOOD SETUP rule against random entries, graded the way
// SIGNALS → SCORES grades live signals: target 1 ATR (of the levels' timeframe) in the setup's direction, stop 1 ATR
// against, 20 candles of the levels' timeframe to get there (watched on the finer bars), both in one bar = stop.
//
//   node scripts/level_setup_backtest.mjs [--base http://127.0.0.1:8000] [--tf 1h] [--seed 1] SPY QQQ AAPL ...
//
// Needs optlab running (it reads /api/bars). At every bar of the timeframe the levels are watched on, the read and the
// setup are worked out from bars finished by then (the market's mood from SPY's 30-minute bars the same way; no
// VIX, volume or earnings history, so those reasons are missing). A setup counts once, when it first appears.
import { levelRead, WATCH, BAR_MIN } from "../src/optlab/web/levelread.js";
import { evaluateSetup, efficiency, marketMood, MOOD } from "../src/optlab/web/setup.js";
import { levelDir } from "../src/optlab/web/scores.js";
import { atr } from "../src/optlab/web/levels.js";

const args = process.argv.slice(2);
let base = "http://127.0.0.1:8000", tf = "1h", seed = 1;
for (;;) {
  if (args[0] === "--base") { base = args[1]; args.splice(0, 2); } else if (args[0] === "--tf") { tf = args[1]; args.splice(0, 2); }
  else if (args[0] === "--seed") { seed = +args[1]; args.splice(0, 2); } else break;
}
const syms = args.length ? args : ["SPY", "QQQ", "IWM", "AAPL", "MSFT", "NVDA", "TSLA", "AMZN", "META", "GOOGL", "AMD", "JPM"];
const wtf = WATCH[tf], AHEAD = 20 * Math.max(1, Math.round((BAR_MIN[tf] || 390) / (BAR_MIN[wtf] || 390)));
const TFS = [...new Set(["1m", "5m", "15m", "30m", "1h", "1d", tf])];
let rs = (seed * 2654435761) % 2 ** 32;
const rand = () => ((rs = (rs * 1664525 + 1013904223) % 2 ** 32) / 2 ** 32);
const endOf = (d, t) => {
  if (d.length <= 10) return `${d}T16:00`;
  const m = Math.min(960, +d.slice(11, 13) * 60 + +d.slice(14, 16) + BAR_MIN[t]), p = (x) => String(x).padStart(2, "0");
  return `${d.slice(0, 10)}T${p(Math.floor(m / 60))}:${p(m % 60)}`;
};
function gradeAt(bars, j, dir, a) {
  const entry = bars[j].c;
  for (let k = j + 1; k <= Math.min(j + AHEAD, bars.length - 1); k++) {
    const up = bars[k].h >= entry + a, dn = bars[k].l <= entry - a;
    if (up || dn) return up && dn ? -1 : (up ? 1 : -1) * dir;
  }
  if (j + AHEAD >= bars.length) return null;
  return Math.max(-1, Math.min(1, ((bars[j + AHEAD].c - entry) / a) * dir)) * 0.999;
}
const get = async (sym, t) => (await (await fetch(`${base}/api/bars/${encodeURIComponent(sym)}?tf=${t}`)).json()).bars || [];

const rows = {};
const push = (k, r, dir) => { if (r !== null) (rows[k] ||= []).push({ r, dir }); };
const spy30 = await get("SPY", "30m");
for (const sym of syms) {
  const all = {};
  try { await Promise.all(TFS.map(async (t) => { all[t] = await get(sym, t); })); } catch (e) { console.error(sym, e.message); continue; }
  const w = all[wtf], ptr = Object.fromEntries(TFS.map((t) => [t, 0]));
  let spyPtr = 0, lastKey = null, lastGood = null;
  for (let j = 60; j < w.length - 1; j++) {
    const now = endOf(w[j].d, wtf), bars = {};
    for (const t of TFS) {
      while (ptr[t] < all[t].length && endOf(all[t][ptr[t]].d, t) <= now) ptr[t]++;
      if (ptr[t]) bars[t] = all[t].slice(0, ptr[t]);
    }
    while (spyPtr < spy30.length && endOf(spy30[spyPtr].d, "30m") <= now) spyPtr++;
    if (!bars[tf]) continue;
    const a = atr(bars[tf]);
    if (!(a > 0)) continue;
    const rd = rand() < 0.5 ? 1 : -1;
    push("RANDOM", gradeAt(w, j, rd, a), rd);
    const r = levelRead(bars, w[j].c, { tf });
    const e = r?.event;
    const mood = marketMood({ spy30: spy30.slice(Math.max(0, spyPtr - MOOD.n30 - 1), spyPtr) });
    const s = evaluateSetup(r, { sym, mood, tickerMood: efficiency(bars[tf]), atr: a });
    const key = e ? `${e.kind}@${e.level.toFixed(2)}` : null;
    if (key && key !== lastKey) {
      const dir = levelDir(e.kind, r.odds?.chance);
      if (dir) push(e.kind, gradeAt(w, j, dir, a), dir);
      if (dir) push("ALL LEVEL EVENTS", gradeAt(w, j, dir, a), dir);
      if (s?.state === "confirmed" && s.dir) push(`CONFIRMED (any reasons)`, gradeAt(w, j, s.dir, a), s.dir);
    }
    lastKey = key;
    const gk = s?.good ? `${s.kind}@${s.level.toFixed(2)}` : null;
    if (gk && gk !== lastGood) { push("GOOD SETUP", gradeAt(w, j, s.dir, a), s.dir); push(`GOOD ${s.kind}`, gradeAt(w, j, s.dir, a), s.dir); }
    lastGood = gk;
  }
  process.stderr.write(`${sym} `);
}
process.stderr.write("\n");

const stat = (xs = []) => {
  const t = xs.filter((x) => x.r === 1).length, s = xs.filter((x) => x.r === -1).length, d = t + s, p = d ? t / d : 0;
  return { n: xs.length, d, win: p, up: xs.filter((x) => x.dir > 0).length, r: xs.length ? xs.reduce((y, x) => y + x.r, 0) / xs.length : 0 };
};
// random entries split by direction: a setup is compared with random entries in the same mix of long and short,
// so a falling (or rising) market alone doesn't look like an edge
const rnd = stat(rows.RANDOM), rUp = stat(rows.RANDOM.filter((x) => x.dir > 0)), rDn = stat(rows.RANDOM.filter((x) => x.dir < 0));
console.log(`${tf} levels watched on ${wtf} bars, ${syms.length} tickers. WIN % = targets / (targets + stops).`);
console.log(`Random entries: long ${(100 * rUp.win).toFixed(1)}%, short ${(100 * rDn.win).toFixed(1)}%. "vs SAME-DIRECTION RANDOM" compares each row with random entries in its own mix of long and short.`);
console.log("SETUP".padEnd(26), "SIGNALS".padStart(8), "LONG".padStart(5), "WIN %".padStart(12), "AVG R".padStart(7), "vs RANDOM".padStart(14), "vs SAME-DIR RANDOM".padStart(19));
const v = (p, d) => (d ? (p * (1 - p)) / d : 0);
for (const k of ["RANDOM", "ALL LEVEL EVENTS", "support-test", "resistance-test", "support-bounce", "resistance-failed", "resistance-broke",
  "support-broke", "CONFIRMED (any reasons)", "GOOD SETUP", "GOOD support-bounce", "GOOD resistance-failed", "GOOD resistance-broke", "GOOD support-broke"]) {
  if (!rows[k]) continue;
  const s = stat(rows[k]), sv = v(s.win, s.d), share = s.n ? s.up / s.n : 0.5;
  const fmt = (diff, m) => `${diff >= 0 ? "+" : ""}${(100 * diff).toFixed(1)} ±${(100 * m).toFixed(1)}`;
  const base = share * rUp.win + (1 - share) * rDn.win, bv = share ** 2 * v(rUp.win, rUp.d) + (1 - share) ** 2 * v(rDn.win, rDn.d);
  console.log(k.padEnd(26), String(s.n).padStart(8), `${Math.round(100 * share)}%`.padStart(5), `${(100 * s.win).toFixed(1)} ±${(100 * 1.96 * Math.sqrt(sv)).toFixed(1)}`.padStart(12),
    s.r.toFixed(3).padStart(7), k === "RANDOM" ? "" : fmt(s.win - rnd.win, 1.96 * Math.sqrt(sv + v(rnd.win, rnd.d))).padStart(14),
    k === "RANDOM" ? "" : fmt(s.win - base, 1.96 * Math.sqrt(sv + bv)).padStart(19));
}
