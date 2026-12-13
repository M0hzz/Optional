// Walk-forward check of the level read's break odds (src/optlab/web/levelread.js).
//
//   node scripts/level_backtest.mjs [--base http://127.0.0.1:8000] SPY QQQ AAPL ...
//
// Needs optlab running (it reads /api/bars). At every 30-minute bar it runs the read on only the bars known by then;
// for each support or resistance test (one per test, not one per bar) it then looks at the next 16 fifteen-minute
// closes (4 hours): BREAK if price closes 3 bands beyond the level first, HOLD if it closes 3 bands back on the near
// side first. It prints how often tests broke, by the chance the read gave. A read that is honest has break rates
// close to the chances it gave; if it isn't, refit W in levelread.js.
import { levelRead } from "../src/optlab/web/levelread.js";

const args = process.argv.slice(2);
let base = "http://127.0.0.1:8000";
if (args[0] === "--base") { base = args[1]; args.splice(0, 2); }
const syms = args.length ? args : ["SPY", "QQQ", "IWM", "AAPL", "MSFT", "NVDA", "TSLA", "AMZN", "META", "GOOGL", "AMD", "JPM"];
const X = 3, AHEAD = 16;
const mins = (d) => { const [h, m] = d.split("T")[1].split(":").map(Number); return h * 60 + m; };

const rows = [];
for (const sym of syms) {
  const get = async (tf) => (await (await fetch(`${base}/api/bars/${encodeURIComponent(sym)}?tf=${tf}`)).json()).bars || [];
  let h1, m15;
  try { [h1, m15] = await Promise.all(["1h", "15m"].map(get)); } catch (e) { console.error(sym, e.message); continue; }
  let last = null;
  for (let j = 80; j < m15.length - AHEAD; j++) {
    const b = m15[j];
    if ((mins(b.d) - 570) % 30 !== 15) continue;              // the second half of a 30-minute slot: the slot closes
    const day = b.d.slice(0, 10), T = mins(b.d) + 15;
    const m15s = m15.slice(0, j + 1);
    const h1s = h1.filter((x) => x.d.slice(0, 10) < day || (x.d.slice(0, 10) === day && mins(x.d) + 60 <= T));
    const r = levelRead({ h1: h1s, m15: m15s }, m15s.at(-1).c);
    const e = r?.event;
    if (!e || !e.kind.endsWith("test") || !r.odds) { last = null; continue; }
    const key = `${e.kind}@${e.level.toFixed(2)}`;
    if (key === last) continue;
    last = key;
    const away = e.kind === "support-test" ? -1 : 1;
    let out = null;
    for (const x of m15.slice(j + 1, j + 1 + AHEAD)) {
      const past = ((x.c - e.level) * away) / r.band;
      if (past >= X) { out = 1; break; }
      if (past <= -X) { out = 0; break; }
    }
    if (out != null) rows.push({ sym, chance: r.odds.chance, out });
  }
}

const rate = (g) => (g.length ? `${Math.round((100 * g.reduce((a, r) => a + r.out, 0)) / g.length)}%` : "—");
console.log(`${rows.length} tests decided within 4 hours, ${syms.length} tickers: ${rate(rows)} broke`);
for (const [a, z] of [[0, 40], [40, 47], [47, 53], [53, 60], [60, 101]]) {
  const g = rows.filter((r) => r.chance >= a && r.chance < z);
  console.log(`  read gave ${String(a).padStart(2)}–${Math.min(z, 100) - 1}%: ${String(g.length).padStart(4)} tests, ${rate(g)} broke`);
}
