// Walk-forward check of the level read's break odds (src/optlab/web/levelread.js).
//
//   node scripts/level_backtest.mjs [--base http://127.0.0.1:8000] [--tf 1h] SPY QQQ AAPL ...
//
// Needs optlab running (it reads /api/bars). --tf is the timeframe whose levels are read (5m, 15m, 30m or 1h). At
// every bar of the timeframe the levels are watched on, it runs the read on only the bars finished by then; for each
// support or resistance test (one per test, not one per bar) it then follows the next 8 of those bars plus as many
// again: BREAK if price closes 3 bands beyond the level first, HOLD if it closes 3 bands back on the near side
// first. It prints how often tests broke by the chance the read gave, and for levels other timeframes share (★)
// against those only one has. A read that is honest has break rates close to the chances it gave; if it isn't,
// refit W in levelread.js.
import { levelRead, WATCH, BAR_MIN } from "../src/optlab/web/levelread.js";

const args = process.argv.slice(2);
let base = "http://127.0.0.1:8000", tf = "1h";
for (;;) {
  if (args[0] === "--base") { base = args[1]; args.splice(0, 2); } else if (args[0] === "--tf") { tf = args[1]; args.splice(0, 2); } else break;
}
const syms = args.length ? args : ["SPY", "QQQ", "IWM", "AAPL", "MSFT", "NVDA", "TSLA", "AMZN", "META", "GOOGL", "AMD", "JPM"];
const X = 3, AHEAD = 16, wtf = WATCH[tf];
const TFS = [...new Set(["1m", "5m", "15m", "30m", "1h", "1d", tf])];
const endOf = (d, t) => {
  if (d.length <= 10) return `${d}T16:00`;
  const m = Math.min(960, +d.slice(11, 13) * 60 + +d.slice(14, 16) + BAR_MIN[t]), p = (x) => String(x).padStart(2, "0");
  return `${d.slice(0, 10)}T${p(Math.floor(m / 60))}:${p(m % 60)}`;
};

const rows = [];
for (const sym of syms) {
  const all = {};
  try {
    await Promise.all(TFS.map(async (t) => { all[t] = (await (await fetch(`${base}/api/bars/${encodeURIComponent(sym)}?tf=${t}`)).json()).bars || []; }));
  } catch (e) { console.error(sym, e.message); continue; }
  const w = all[wtf];
  const ptr = Object.fromEntries(TFS.map((t) => [t, 0]));
  let last = null;
  for (let j = 60; j < w.length - AHEAD; j++) {
    const now = endOf(w[j].d, wtf), bars = {};
    for (const t of TFS) {
      // bars finished by now (a daily bar only once its day is over); the 1-minute series only covers 5 days
      while (ptr[t] < all[t].length && endOf(all[t][ptr[t]].d, t) <= now) ptr[t]++;
      if (ptr[t]) bars[t] = all[t].slice(0, ptr[t]);
    }
    if (!bars[tf]) { last = null; continue; }
    const r = levelRead(bars, w[j].c, { tf });
    const e = r?.event;
    if (!e || !e.kind.endsWith("test") || !r.odds) { last = null; continue; }
    const key = `${e.kind}@${e.level.toFixed(2)}`;
    if (key === last) continue;
    last = key;
    const away = e.kind === "support-test" ? -1 : 1;
    let out = null;
    for (const x of w.slice(j + 1, j + 1 + AHEAD)) {
      const past = ((x.c - e.level) * away) / r.band;
      if (past >= X) { out = 1; break; }
      if (past <= -X) { out = 0; break; }
    }
    if (out != null) rows.push({ sym, chance: r.odds.chance, shared: (e.shared || []).length, out });
  }
}

const rate = (g) => (g.length ? `${Math.round((100 * g.reduce((a, r) => a + r.out, 0)) / g.length)}%` : "—");
console.log(`${tf} levels watched on ${wtf} bars: ${rows.length} tests decided, ${syms.length} tickers: ${rate(rows)} broke`);
for (const [a, z] of [[0, 40], [40, 47], [47, 53], [53, 60], [60, 101]]) {
  const g = rows.filter((r) => r.chance >= a && r.chance < z);
  console.log(`  read gave ${String(a).padStart(2)}–${Math.min(z, 100) - 1}%: ${String(g.length).padStart(4)} tests, ${rate(g)} broke`);
}
for (const [label, f] of [["★ shared with 1+ timeframes", (r) => r.shared > 0], ["  shared with 2+", (r) => r.shared > 1], ["  this timeframe only", (r) => !r.shared]]) {
  const g = rows.filter(f);
  console.log(`  ${label}: ${g.length} tests, ${rate(g)} broke`);
}
