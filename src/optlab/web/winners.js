// Winners: every past bar tried as a call entry and as a put entry, kept where the option would have gained the target
// (10% by default) before losing the stop; then what the indicators looked like at those moments, and whether that
// look actually came before winners more often than before losers. Pure functions; tested with node --test.
//
// THE OPTION   at the money (strike = the price at entry), with `dte` calendar days left, priced by Black-Scholes at the
//              stock's realized volatility over the 20 days before (no historical option prices are free). Its value
//              is followed on every later bar of the entry timeframe: the bar's high is the best a call saw and its
//              low the worst (the reverse for a put), with time decay charged by the calendar.
// A WIN        the value reached entry x (1 + target) before it fell to entry x (1 - stop) (both in one bar: the stop
//              counts) and before the time ran out: 15:45 the same day for day trades, or the holding days for swings.
//              With no target (take-profit off) the trade runs to the stop or the time, and wins if it's up then.
//              exitGain is the option's gain when the trade ended (+target, -stop, or its value at the time limit).
// HINDSIGHT    picking winners after the fact always looks good. The question is whether an indicator picture came
//              before winners more often than before everything else: each state's win rate is compared with the
//              overall rate, and two-condition combinations found on the first 70% of the history are checked on the
//              last 30%, which they never saw.
import * as E from "./entry.js";
import { bsPrice } from "./sim.js";

export const SNAP_TFS = ["1m", "5m", "15m", "1h", "1d"];
export const KEYS = [["vwap", "VWAP"], ["zone", "S&D ZONE"], ["bias", "BIAS"], ["ema9", "EMA 9"], ["vol", "VOL"]];
// learn: the timeframes whose bars reach back as far as the entry bars do. A timeframe with less history (1-minute
// bars reach 5 days, 5-minute 10, 15-minute a month) is only known for the latest moments, so "it has a reading" would
// really mean "it's recent": learning from it would learn the dates, not the indicators.
export const MODES = {
  day5: { tf: "5m", days: 0, label: "5 MIN ENTRIES · DAY TRADE", learn: ["5m", "15m", "1h", "1d"] },
  day15: { tf: "15m", days: 0, label: "15 MIN ENTRIES · DAY TRADE", learn: ["15m", "1h", "1d"] },
  swing: { tf: "1h", days: 3, label: "HOURLY ENTRIES · UP TO 3 DAYS", learn: ["1h", "1d"] },
};
const OPEN = 570, LAST_ENTRY = 915, LAST_CALL = 945;

// Realized volatility (annual) over the 20 daily closes before `day`; 25% when there's too little.
export function realizedVol(daily, day) {
  const closes = daily.filter((b) => b.d < day).slice(-21).map((b) => b.c);
  if (closes.length < 10) return 0.25;
  const r = closes.slice(1).map((c, i) => Math.log(c / closes[i]));
  const m = r.reduce((a, b) => a + b, 0) / r.length;
  const sd = Math.sqrt(r.reduce((a, b) => a + (b - m) ** 2, 0) / (r.length - 1));
  return Math.max(0.05, sd * Math.sqrt(252));
}

// One entry followed forward. Returns {win, gain (best % seen), at (bar index of the win or the stop), premium}.
export function simulate(S, i, side, { target = 0.1, stop = 0.1, dte = 7, days = 0, sigma = 0.25 } = {}) {
  const b0 = S.bars[i], S0 = b0.c, K = S0, isCall = side > 0, t0 = S.ends[i];
  const T0 = dte / 365, p0 = bsPrice(S0, K, T0, sigma, isCall);
  if (!(p0 > 0)) return null;
  const day = Math.floor(t0 / 1440), up = target == null ? Infinity : p0 * (1 + target), down = stop == null ? -Infinity : p0 * (1 - stop);
  let best = 0, last = 0, tradingDays = new Set([day]);
  const timeUp = (j) => ({ win: target == null ? last > 0 : false, gain: best, exitGain: last, at: j, premium: p0, how: "time" });
  for (let j = i + 1; j < S.bars.length; j++) {
    const tj = S.ends[j], dj = Math.floor(tj / 1440);
    tradingDays.add(dj);
    if (!days && (dj !== day || tj % 1440 > LAST_CALL)) return timeUp(j - 1);
    if (days && tradingDays.size > days + 1) return timeUp(j - 1);
    const T = Math.max(T0 - (tj - t0) / 1440 / 365, 1e-5), b = S.bars[j];
    const hi = bsPrice(isCall ? b.h : b.l, K, T, sigma, isCall), lo = bsPrice(isCall ? b.l : b.h, K, T, sigma, isCall);
    best = Math.max(best, hi / p0 - 1);
    last = bsPrice(b.c, K, T, sigma, isCall) / p0 - 1;
    if (lo <= down) return { win: false, gain: best, exitGain: -stop, at: j, premium: p0, how: "stop" };
    if (hi >= up) return { win: true, gain: hi / p0 - 1, exitGain: target, at: j, premium: p0, how: "target" };
  }
  return null;                                                 // ran out of data before an answer
}

// Every indicator on every timeframe as it stood at time t (only bars that had closed).
export function snapshot(ser, t) {
  const out = {};
  for (const tf of SNAP_TFS) {
    const S = ser[tf];
    if (!S) continue;
    const i = E.lastClosed(S, t);
    if (i < 0) continue;
    out[tf] = Object.fromEntries(KEYS.map(([k]) => [k, S.st[k][i] ?? null]));
  }
  return out;
}

// Every bar of the entry timeframe tried both ways: [{i, t, d, side, win, gain, at, atD, premium, snap}].
export function scan(ser, mode, opts = {}) {
  const S = ser[mode.tf], daily = ser["1d"]?.bars || [];
  if (!S) return [];
  const out = [], vols = new Map();
  for (let i = 30; i < S.bars.length - 1; i++) {
    const t = S.ends[i], m = t % 1440;
    if (!mode.days && (m < OPEN + 5 || m > LAST_ENTRY)) continue;
    const day = S.bars[i].d.slice(0, 10);
    if (!vols.has(day)) vols.set(day, realizedVol(daily, day));
    const snap = snapshot(ser, t);
    for (const side of [1, -1]) {
      const r = simulate(S, i, side, { ...opts, days: mode.days, sigma: vols.get(day) });
      if (r) out.push({ i, t, d: S.bars[i].d, price: S.bars[i].c, side, ...r, atD: S.bars[r.at]?.d, snap, sigma: vols.get(day) });
    }
  }
  return out;
}

// Winners one per move: of entries a few bars apart on the same side, only the first is kept.
export function distinct(cands, side, gap = 3) {
  const out = [];
  for (const c of cands) {
    if (c.side !== side || !c.win) continue;
    if (out.length && c.i - out.at(-1).i <= gap) continue;
    out.push(c);
  }
  return out;
}

// For one side: the overall win rate, and the win rate for each indicator state on each timeframe.
export function rates(cands, side) {
  const all = cands.filter((c) => c.side === side);
  const base = { n: all.length, wins: all.filter((c) => c.win).length };
  const cells = {};
  for (const tf of SNAP_TFS) {
    cells[tf] = {};
    for (const [k] of KEYS) {
      cells[tf][k] = { 1: { n: 0, wins: 0 }, 0: { n: 0, wins: 0 }, "-1": { n: 0, wins: 0 } };
      for (const c of all) {
        const s = c.snap[tf]?.[k];
        if (s == null) continue;
        cells[tf][k][s].n++;
        if (c.win) cells[tf][k][s].wins++;
      }
    }
  }
  return { base, cells };
}

// The best two-condition pictures for one side, found on the first `split` of the history and checked on the rest.
// A condition is [tf, key, state]. Returns the top `top` by win rate found, with their rate on the unseen part.
export function combos(cands, side, { split = 0.7, minN = 15, top = 8 } = {}) {
  const all = cands.filter((c) => c.side === side).sort((a, b) => a.t - b.t);
  if (all.length < 40) return { found: [], cut: null };
  const cutT = all[Math.floor(all.length * split)].t;
  const train = all.filter((c) => c.t < cutT), testSet = all.filter((c) => c.t >= cutT);
  const conds = [];
  for (const tf of SNAP_TFS) for (const [k] of KEYS) for (const s of [1, -1]) conds.push([tf, k, s]);
  const has = (c, [tf, k, s]) => c.snap[tf]?.[k] === s;
  const rateOf = (set, a, b) => { const m = set.filter((c) => has(c, a) && has(c, b)); return { n: m.length, wins: m.filter((c) => c.win).length }; };
  const found = [];
  for (let x = 0; x < conds.length; x++) {
    for (let y = x + 1; y < conds.length; y++) {
      if (conds[x][0] === conds[y][0] && conds[x][1] === conds[y][1]) continue;
      const r = rateOf(train, conds[x], conds[y]);
      if (r.n < minN) continue;
      found.push({ a: conds[x], b: conds[y], train: r, rate: r.wins / r.n });
    }
  }
  found.sort((p, q) => q.rate - p.rate || q.train.n - p.train.n);
  const base = { train: rate(train), test: rate(testSet) };
  return { cut: cutT, base, found: found.slice(0, top).map((f) => ({ ...f, test: rateOf(testSet, f.a, f.b) })) };
}
const rate = (set) => ({ n: set.length, wins: set.filter((c) => c.win).length });

// ------------------------------------------------------------------ learning from the winners
// Each indicator state on each timeframe gets a weight: how much more (or less) often it came before a win than any
// moment did, in log-odds, pulled toward zero when it was seen only a few times (as if every state had also been seen
// PRIOR extra times at the overall rate). A moment's chance is the overall rate moved by its states' weights, scaled
// down because the states overlap (VWAP and EMA 9 often say the same thing).
const PRIOR = 20, SCALE = 0.35;
const logit = (p) => Math.log(p / (1 - p)), unlogit = (x) => 1 / (1 + Math.exp(-x));
const feats = (snap, tfs = SNAP_TFS) => tfs.flatMap((tf) => KEYS.map(([k]) => [tf, k, snap[tf]?.[k]])).filter((f) => f[2] != null);

export function learn(cands, side, tfs = SNAP_TFS) {
  const rows = cands.filter((c) => c.side === side);
  const n = rows.length, wins = rows.filter((c) => c.win).length;
  if (n < 40 || !wins || wins === n) return null;
  const p = wins / n, count = new Map();
  for (const c of rows) {
    for (const [tf, k, s] of feats(c.snap, tfs)) {
      const key = `${tf}|${k}|${s}`, x = count.get(key) || { n: 0, wins: 0 };
      x.n++; if (c.win) x.wins++;
      count.set(key, x);
    }
  }
  const w = {};
  for (const [key, x] of count) {
    const pf = (x.wins + PRIOR * p) / (x.n + PRIOR);
    w[key] = { lift: logit(pf) - logit(p), n: x.n, rate: x.wins / x.n };
  }
  return { side, base: p, n, w, tfs, from: rows[0]?.t, to: rows.at(-1)?.t };
}

export function chance(model, snap) {
  if (!model) return null;
  let sum = 0;
  for (const [tf, k, s] of feats(snap, model.tfs)) sum += model.w[`${tf}|${k}|${s}`]?.lift ?? 0;
  return unlogit(logit(model.base) + SCALE * sum);
}

// The states that move the chance most, strongest first: [{tf, k, s, lift, n, rate}].
export function drivers(model, top = 6) {
  if (!model) return [];
  return Object.entries(model.w).filter(([, x]) => x.n >= 20)
    .map(([key, x]) => { const [tf, k, s] = key.split("|"); return { tf, k, s: +s, ...x }; })
    .sort((a, b) => Math.abs(b.lift) - Math.abs(a.lift)).slice(0, top);
}

// The proof: learn on the first `split` of the history, then let it pick entries on the rest (where its chance is at
// least `edge` above the overall rate it learned), one per move, and see how those picks did against any moment there.
export function proof(cands, side, { split = 0.7, edge = 0.1, gap = 3, tfs = SNAP_TFS } = {}) {
  const rows = cands.filter((c) => c.side === side).sort((a, b) => a.t - b.t);
  if (rows.length < 60) return null;
  const cutT = rows[Math.floor(rows.length * split)].t;
  const model = learn(rows.filter((c) => c.t < cutT), side, tfs);
  if (!model) return null;
  const unseen = rows.filter((c) => c.t >= cutT);
  const picks = [];
  for (const c of unseen) {
    if (chance(model, c.snap) < model.base + edge) continue;
    if (picks.length && c.i - picks.at(-1).i <= gap) continue;
    picks.push(c);
  }
  const any = { n: unseen.length, wins: unseen.filter((c) => c.win).length };
  return { cut: cutT, model, picks, wins: picks.filter((c) => c.win).length, any, from: unseen[0]?.t, to: unseen.at(-1)?.t };
}
