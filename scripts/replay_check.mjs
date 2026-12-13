// Does the timelapse show what the board could have shown live? Two checks on real candles (needs optlab running).
//
//   node scripts/replay_check.mjs [--base http://127.0.0.1:8000] [--warm] SPY QQQ ...
//
// 1. LOOK-AHEAD: at 60 random candles, the squares computed on only the candles up to it must equal the squares
//    computed on the full history. Any difference means the replay shows something nobody could have seen then.
// 2. STARTING POINT: the live board computed on whatever history Yahoo returned at the time; the replay computes on
//    what Yahoo returns now, which starts later. Indicators with memory (EMA, the 5-zone cap and zones already
//    broken, the volume profile's window, the colour's dead band) can differ with the start. This compares the colour
//    each candle gets from the full history with the colour it gets from a history starting one session (daily: 60
//    days) later, by how many candles the later history has had to warm up.
import * as B from "../src/optlab/web/board.js";
import * as TL from "../src/optlab/web/timelapse.js";

const args = process.argv.slice(2);
const gate = args.includes("--warm");                  // apply the timelapse's warm-up (TL.readyAt): what it now shows
if (gate) args.splice(args.indexOf("--warm"), 1);
let base = "http://127.0.0.1:8000";
if (args[0] === "--base") { base = args[1]; args.splice(0, 2); }
const syms = args.length ? args : ["SPY", "QQQ", "NVDA", "AAPL", "TSLA", "AMD"];
const TFS = { "1m": 390, "5m": 78, "15m": 26, "30m": 13, "1h": 7, "1d": 60 };
const WARM = [0, 25, 50, 100, 200, 400, 800];
let s = 7;
const rand = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);

// the colour of every candle, the way the timelapse works it out (with the dead band carried from candle to candle)
function states(bars, tf, gate) {
  const cb = B.computeBoard(bars), vol = TL.volScores(bars, tf), prev = {}, out = [], ready = gate ? TL.readyAt(bars, tf) : {};
  for (let i = 0; i < bars.length; i++) {
    const sc = i >= 21 ? B.boardAt(bars, cb, i) : {};
    if (vol[i]) sc.vol = vol[i];
    const row = {};
    for (const [k] of B.BOARD) if (sc[k] && !(i < ready[k])) { prev[k] = B.stateOf(sc[k].s, prev[k] ?? 0); row[k] = prev[k]; }
    out.push(row);
  }
  return out;
}

let cheats = 0;
const diff = {};                                  // tf -> key -> warm bucket -> [differ, total]
for (const sym of syms) {
  for (const [tf, shift] of Object.entries(TFS)) {
    let bars;
    try { bars = (await (await fetch(`${base}/api/bars/${sym}?tf=${tf}`)).json()).bars; } catch { continue; }
    if (!bars || bars.length < shift + 100) continue;
    const full = B.computeBoard(bars);
    for (let n = 0; n < 60; n++) {
      const i = 21 + Math.floor(rand() * (bars.length - 21)), cut = bars.slice(0, i + 1);
      if (JSON.stringify(B.boardAt(cut, B.computeBoard(cut), i)) !== JSON.stringify(B.boardAt(bars, full, i))) { cheats++; console.log("LOOK-AHEAD", sym, tf, bars[i].d); }
    }
    const a = states(bars, tf, gate), b = states(bars.slice(shift), tf, gate);
    for (let j = 0; j < b.length; j++) {
      const w = WARM.filter((x) => j >= x).at(-1);
      for (const [k] of B.BOARD) {
        if (a[j + shift][k] === undefined || b[j][k] === undefined) continue;
        const c = ((diff[tf] ||= {})[k] ||= {})[w] ||= [0, 0];
        c[1]++;
        if (a[j + shift][k] !== b[j][k]) c[0]++;
      }
    }
  }
  process.stderr.write(`${sym} `);
}
process.stderr.write("\n");
console.log(`LOOK-AHEAD: ${cheats ? `${cheats} candles differ` : "none"} (60 random candles per ticker and timeframe, ${syms.length} tickers)`);
console.log(`\nSTARTING POINT${gate ? " (after the timelapse's warm-up)" : ""}: % of candles whose colour changes when the history starts later, by candles of warm-up`);
console.log("tf   indicator ".padEnd(20) + WARM.map((w) => `${w}+`.padStart(7)).join(""));
for (const [tf, keys] of Object.entries(diff)) {
  for (const [k, by] of Object.entries(keys)) {
    console.log(`${tf.padEnd(4)} ${k.padEnd(14)}` + WARM.map((w) => (by[w]?.[1] ? `${(100 * by[w][0] / by[w][1]).toFixed(1)}`.padStart(7) : "–".padStart(7))).join(""));
  }
}
