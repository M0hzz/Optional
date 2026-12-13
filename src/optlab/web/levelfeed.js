// The bars the level read needs for each ticker, downloaded at most every 25 seconds (daily and weekly every 10
// minutes), and the read worked out from them on demand: 1 to 30 minutes and 1 hour for the levels on each
// timeframe and the trend, daily for the levels the timeframes share, weekly only when asked for.
import { levelRead, levelSets, sharedWith } from "./levelread.js";

const BASE = ["1m", "5m", "15m", "30m", "1h", "1d"];
// The live price is folded into each read, so the candles themselves can be a little older: the short ones every
// minute, 15m to 1h every 2 to 3 minutes. (Every 25 s for all of them was about 9 Yahoo calls a minute per ticker.)
const FRESH = { "1m": 60000, "5m": 60000, "15m": 120000, "30m": 150000, "1h": 180000 };
const FRESH_MS = (tf) => FRESH[tf] || 600000;

export function createLevelFeed(api) {
  const store = new Map();                    // "SYM|tf" -> {bars, at, err}
  const memo = new Map();                     // "SYM|tf|n" -> {stamp, read}

  async function refresh(syms, extra = []) {
    const now = Date.now(), jobs = [];
    for (const sym of syms) for (const tf of new Set([...BASE, ...extra])) {
      const k = `${sym}|${tf}`, d = store.get(k);
      if (d && now - d.at < FRESH_MS(tf)) continue;
      jobs.push(api(`/api/bars/${encodeURIComponent(sym)}?tf=${tf}`)
        .then((b) => store.set(k, { bars: b.bars, at: Date.now() }))
        .catch((e) => store.set(k, { ...(d || {}), at: Date.now(), err: e.message })));
    }
    await Promise.all(jobs);
  }

  function barsFor(sym) {
    const bars = {}, stamps = [];
    for (const [k, d] of store) {
      const [s, tf] = k.split("|");
      if (s === sym && d.bars?.length) { bars[tf] = d.bars; stamps.push(`${tf}:${d.at}`); }
    }
    return { bars, stamp: stamps.sort().join(",") };
  }

  // The read for a ticker at a price on a timeframe's levels (opts {tf, n}), or null until its bars are in.
  function read(sym, price, opts = {}) {
    const { bars, stamp: s0 } = barsFor(sym);
    if (!bars["1h"] || !bars["15m"]) return null;
    const key = `${sym}|${opts.tf || "1h"}|${opts.n || ""}`, stamp = `${s0}|${price}`, hit = memo.get(key);
    if (hit && hit.stamp === stamp) return hit.read;
    let r = null;
    try { r = levelRead(bars, price, opts); } catch (e) { console.warn("level read failed", sym, e); }
    memo.set(key, { stamp, read: r });
    return r;
  }

  // Which other timeframes share each of these levels ({price, touches}, found on `tf`): for the chart.
  function shared(sym, price, tf, levels) {
    const { bars, stamp: s0 } = barsFor(sym);
    if (!Object.keys(bars).length) return levels.map(() => []);
    const key = `${sym}|sets`, stamp = `${s0}|${Math.round(price * 100)}`;
    let hit = memo.get(key);
    if (!hit || hit.stamp !== stamp) { hit = { stamp, read: levelSets(bars, price) }; memo.set(key, hit); }
    return levels.map((l) => sharedWith(l, tf, hit.read, price));
  }

  const error = (sym) => store.get(`${sym}|1h`)?.err || store.get(`${sym}|15m`)?.err || null;
  const barsOf = (sym, tf) => store.get(`${sym}|${tf}`)?.bars || null;
  const stampOf = (sym, tf) => store.get(`${sym}|${tf}`)?.at || 0;
  return { refresh, read, shared, error, barsOf, stampOf };
}
