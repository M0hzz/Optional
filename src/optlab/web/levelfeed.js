// The bars the level read needs for each ticker (1h and 15m for the higher timeframes, 5m and 1m for the check
// against the short ones), downloaded at most every 25 seconds, and the read worked out from them on demand.
import { levelRead } from "./levelread.js";

const TFS = ["1h", "15m", "5m", "1m"];
const KEY = { "1h": "h1", "15m": "m15", "5m": "m5", "1m": "m1" };
const FRESH_MS = 25000;

export function createLevelFeed(api) {
  const store = new Map();                    // "SYM|tf" -> {bars, at, err}
  const memo = new Map();                     // SYM -> {stamp, read}

  async function refresh(syms) {
    const now = Date.now(), jobs = [];
    for (const sym of syms) for (const tf of TFS) {
      const k = `${sym}|${tf}`, d = store.get(k);
      if (d && now - d.at < FRESH_MS) continue;
      jobs.push(api(`/api/bars/${encodeURIComponent(sym)}?tf=${tf}`)
        .then((b) => store.set(k, { bars: b.bars, at: Date.now() }))
        .catch((e) => store.set(k, { ...(d || {}), at: Date.now(), err: e.message })));
    }
    await Promise.all(jobs);
  }

  // The read for a ticker at a price, or null until its bars are in (or when there isn't enough history).
  function read(sym, price) {
    const bars = {}, stamps = [];
    for (const tf of TFS) {
      const d = store.get(`${sym}|${tf}`);
      if (d?.bars?.length) { bars[KEY[tf]] = d.bars; stamps.push(d.at); }
    }
    if (!bars.h1 || !bars.m15) return null;
    const stamp = `${stamps.join(",")}|${price}`, hit = memo.get(sym);
    if (hit && hit.stamp === stamp) return hit.read;
    let r = null;
    try { r = levelRead(bars, price); } catch (e) { console.warn("level read failed", sym, e); }
    memo.set(sym, { stamp, read: r });
    return r;
  }

  const error = (sym) => store.get(`${sym}|1h`)?.err || store.get(`${sym}|15m`)?.err || null;
  return { refresh, read, error };
}
