// What happens after a square changes colour. Pure functions; tested with node --test.
//
// A flip is a candle where a square turns green or red (from another colour, after its warm-up). It's traded the way
// you could have traded it live: in at the NEXT candle's open, in the colour's direction (green long, red short), less
// COST for the round trip. Over the next 3, 6 and 12 candles: the move to the window's last close, the best and the
// worst move along the way (from the highs and lows). The yardstick is the same trade from every candle in the same
// stretch ("normal"): a flip only means something if it does better than just being in the market then.
// Each flip is also graded the way SCORES grades a signal: a target and a stop 1 ATR either side of the entry, 20
// candles to reach one, a candle that reaches both counts as the stop.
//
// Everything is kept as sums, so tickers pool by adding (ALL MONITOR TICKERS). Under MIN_N flips a number is shown
// greyed: too few to go on.
import * as TL from "./timelapse.js";

export const HORIZONS = [3, 6, 12];
export const COST = 0.02;                 // % of the price, in and out together
export const MIN_N = 30;
export const GRADE = 20;                  // candles to reach the target or the stop (SCORES' horizon)
const TF_MIN = { "1m": 1, "5m": 5, "15m": 15, "30m": 30, "1h": 60 };

// Each square's colour on every candle (null before its warm-up or with no reading), from a timeline over all bars.
export function series(bars, tf, tl = TL.timeline(bars, tf, bars.length)) {
  const out = {};
  for (const [k] of TL.KEYS) {
    const s = new Array(bars.length).fill(null);
    for (const r of tl.runs[k]) for (let i = r.i0; i <= r.i1; i++) s[i] = r.state;
    out[k] = s;
  }
  return out;
}

// Wilder's 14-candle ATR at every candle.
export function atr(bars, n = 14) {
  const out = new Array(bars.length).fill(null);
  let a = null;
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i], pc = bars[i - 1].c, tr = Math.max(b.h - b.l, Math.abs(b.h - pc), Math.abs(b.l - pc));
    a = a == null ? tr : (a * (n - 1) + tr) / n;
    if (i >= n) out[i] = a;
  }
  return out;
}

// The trade after candle i in direction dir over h candles: {ret, best, worst} in %, or null past the data.
export function outcome(bars, i, h, dir, cost = COST) {
  if (i + h >= bars.length) return null;
  const e = bars[i + 1].o;
  if (!(e > 0)) return null;
  let hi = -Infinity, lo = Infinity;
  for (let j = i + 1; j <= i + h; j++) { hi = Math.max(hi, bars[j].h); lo = Math.min(lo, bars[j].l); }
  const up = (x) => 100 * (x / e - 1);
  return { ret: dir * up(bars[i + h].c) - cost, best: dir > 0 ? up(hi) : -up(lo), worst: dir > 0 ? up(lo) : -up(hi) };
}

// SCORES' grade of a trade after candle i: 1 target first, -1 stop first (or both in one candle), 0 neither in time,
// null past the data or without an ATR.
export function grade(bars, i, dir, a, horizon = GRADE) {
  if (!(a > 0) || i + 1 >= bars.length) return null;
  const e = bars[i + 1].o, tgt = e + dir * a, stop = e - dir * a;
  for (let j = i + 1; j <= i + horizon; j++) {
    if (j >= bars.length) return null;
    const b = bars[j];
    const hitStop = dir > 0 ? b.l <= stop : b.h >= stop, hitTgt = dir > 0 ? b.h >= tgt : b.l <= tgt;
    if (hitStop) return -1;
    if (hitTgt) return 1;
  }
  return 0;
}

const blank = () => ({ n: 0, h: Object.fromEntries(HORIZONS.map((h) => [h, { n: 0, ret: 0, ret2: 0, best: 0, worst: 0, up: 0 }])), win: 0, loss: 0 });
function add(acc, bars, i, dir, a, cost) {
  acc.n++;
  for (const h of HORIZONS) {
    const o = outcome(bars, i, h, dir, cost);
    if (!o) continue;
    const x = acc.h[h];
    x.n++; x.ret += o.ret; x.ret2 += o.ret * o.ret; x.best += o.best; x.worst += o.worst; if (o.ret > 0) x.up++;
  }
  const g = grade(bars, i, dir, a);
  if (g === 1) acc.win++;
  else if (g === -1) acc.loss++;
}

// Add one ticker's flips to `acc` (a fresh {} or one from earlier tickers): acc[name][dir] for every series in `sets`
// ({name: colours per candle}), and acc.base[dir], the same trade from every candle. `keep(i)` picks the candles of
// the stretch looked at (the linked period).
export function collect(bars, sets, { keep = () => true, cost = COST, acc = {} } = {}) {
  const a = atr(bars);
  acc.base ||= { 1: blank(), "-1": blank() };
  for (let i = 1; i < bars.length - 1; i++) {
    if (!keep(i)) continue;
    add(acc.base[1], bars, i, 1, a[i], cost);
    add(acc.base[-1], bars, i, -1, a[i], cost);
  }
  for (const [name, s] of Object.entries(sets)) {
    const row = (acc[name] ||= { 1: blank(), "-1": blank() });
    for (let i = 1; i < bars.length - 1; i++) {
      const st = s[i], was = s[i - 1];
      if (!st || was == null || was === st || !keep(i)) continue;      // a change to green or red, after warm-up
      add(row[st], bars, i, st, a[i], cost);
    }
  }
  return acc;
}

// A pooled sum, read: {n, low (under MIN_N), h: {3: {n, avg, best, worst, up, se}}, win, decided}
export function read(x) {
  if (!x) return null;
  const h = {};
  for (const k of HORIZONS) {
    const y = x.h[k];
    if (!y.n) { h[k] = null; continue; }
    const avg = y.ret / y.n, v = y.n > 1 ? Math.max(0, (y.ret2 - y.n * avg * avg) / (y.n - 1)) : 0;
    h[k] = { n: y.n, avg, best: y.best / y.n, worst: y.worst / y.n, up: y.up / y.n, se: Math.sqrt(v / y.n) };
  }
  const decided = x.win + x.loss;
  return { n: x.n, low: x.n < MIN_N, h, win: decided ? x.win / decided : null, decided };
}

const pct = (x) => `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(2)}%`;
// "5m VWAP → green: +0.08% vs +0.03% normal · n=42" (over the next h candles)
export function line(label, tf, dir, flip, base, h = 6) {
  const f = read(flip)?.h[h], b = read(base)?.h[h];
  const head = `${tf} ${label} → ${dir > 0 ? "green" : "red"}`;
  if (!f) return `${head}: no changes · n=${flip?.n ?? 0}`;
  return `${head}: ${pct(f.avg)} vs ${b ? pct(b.avg) : "?"} normal · n=${flip.n}`;
}

// ------------------------------------------------------------------ several timeframes on one clock
// When a candle's reading was final, in minutes since 1970 (New York wall clock): intraday at its close (capped at
// 16:00), daily at 16:00 that day, weekly at 16:00 on the Friday of its week.
export function closeAt(d, tf) {
  const day = Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 60000;
  if (TF_MIN[tf]) return day + Math.min(+d.slice(11, 13) * 60 + +d.slice(14, 16) + TF_MIN[tf], 960);
  if (tf === "1w") { const wd = new Date(day * 60000).getUTCDay(); return day + ((5 - wd + 7) % 7) * 1440 + 960; }
  return day + 960;
}

// Map a coarser timeframe's colours onto a finer one's candles: at each fine candle's close, the colour of the latest
// coarse candle already closed (no peeking at a coarse candle still forming).
export function onto(fine, fineTf, coarse, coarseTf, colours) {
  const out = new Array(fine.length).fill(null);
  let j = -1;
  for (let i = 0; i < fine.length; i++) {
    const t = closeAt(fine[i].d, fineTf);
    while (j + 1 < coarse.length && closeAt(coarse[j + 1].d, coarseTf) <= t) j++;
    out[i] = j >= 0 ? colours[j] : null;
  }
  return out;
}

// All timeframes aligned: green where every one is green, red where every one is red, white otherwise (null while
// any is still warming up). `feeds`: [{tf, bars, series}], the finest first; answers on the finest's candles.
export function aligned(feeds, key) {
  const [f, ...rest] = feeds;
  const mapped = [f.series[key], ...rest.map((g) => onto(f.bars, f.tf, g.bars, g.tf, g.series[key]))];
  return f.bars.map((_, i) => {
    const v = mapped.map((m) => m[i]);
    if (v.some((x) => x == null)) return null;
    return v.every((x) => x === 1) ? 1 : v.every((x) => x === -1) ? -1 : 0;
  });
}

// Does a flip on the fine timeframe spread to a coarser one, and how fast? For every fine flip to green or red while
// the coarser one shows another colour: did the coarser one turn the same way before the fine one changed again, and
// after how many minutes. -> {n, spread, minutes: sorted list}
export function spread(fine, fineTf, fineColours, coarseMapped, { keep = () => true, acc = { n: 0, spread: 0, minutes: [] } } = {}) {
  const s = fineColours;
  for (let i = 1; i < fine.length; i++) {
    const st = s[i];
    if (!st || s[i - 1] == null || s[i - 1] === st || !keep(i) || coarseMapped[i] == null || coarseMapped[i] === st) continue;
    acc.n++;
    for (let j = i + 1; j < fine.length && s[j] === st; j++) {
      if (coarseMapped[j] === st) {
        acc.spread++;
        acc.minutes.push(closeAt(fine[j].d, fineTf) - closeAt(fine[i].d, fineTf));
        break;
      }
    }
  }
  return acc;
}
export const median = (xs) => { if (!xs.length) return null; const b = [...xs].sort((x, y) => x - y), m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };

// ------------------------------------------------------------------ which squares are the same thing
// For every pair of squares on one timeframe: on the candles where both have a colour, how often it's the same.
// -> {"vwap|ema9": [same, both]}, added into acc (pools across tickers).
export function agreement(sets, { keep = () => true, acc = {} } = {}) {
  const keys = Object.keys(sets);
  for (let a = 0; a < keys.length; a++) for (let b = a + 1; b < keys.length; b++) {
    const x = sets[keys[a]], y = sets[keys[b]], c = (acc[`${keys[a]}|${keys[b]}`] ||= [0, 0]);
    for (let i = 0; i < x.length; i++) {
      if (x[i] == null || y[i] == null || !keep(i)) continue;
      c[1]++;
      if (x[i] === y[i]) c[0]++;
    }
  }
  return acc;
}
