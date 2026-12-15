// The timelapse: every square of the signal board replayed bar by bar, so you can see when each indicator changed
// colour on each timeframe and how long each colour lasted. Pure functions; tested with node --test.
// (Structure behaviours are not colours: timelapseui.js marks them from structure.js scan().)
//
// Every indicator only looks back, so its reading at a past bar is exactly what the board would have shown when that
// bar closed. The colours use the board's rule (B.stateOf, with its dead band), and VOL is that bar's volume against
// normal for it (the same time slot on earlier days for intraday bars; the 20 bars before for daily and weekly),
// coloured by the bar's direction.
import * as B from "./board.js";
import * as V from "./vol.js";

export const KEYS = [...B.BOARD];                     // [key, label]
const TF_MIN = { "1m": 1, "5m": 5, "15m": 15, "30m": 30, "1h": 60 };
// How many of a timeframe's most recent bars the timelapse shows (indicators warm up on all of them).
export const SHOW = { "1m": 780, "5m": 390, "15m": 260, "30m": 130, "1h": 147, "1d": 252, "1w": 156 };

const median = (a) => { const b = a.filter((x) => x > 0).sort((x, y) => x - y); if (!b.length) return null; const h = b.length >> 1; return b.length % 2 ? b[h] : (b[h - 1] + b[h]) / 2; };
const clamp01 = (x) => Math.max(0, Math.min(1, x));

// VOL scores for every bar, worked out the way the live board's VOL square does it (vol.js): the same time slot on
// earlier days for intraday bars (median, at least V.MIN_DAYS of them), the 20 bars before for daily and weekly (average).
export function volScores(bars, tf) {
  const out = new Array(bars.length).fill(null);
  if (TF_MIN[tf]) {
    const bySlot = new Map();                       // "HH:MM" -> volumes of earlier days, oldest first
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i], slot = b.d.slice(11), seen = bySlot.get(slot) || [];
      const { normal, days } = V.slotNormal(seen);
      out[i] = V.volRead(b, b.o, normal, true, days);
      seen.push(b.v);
      bySlot.set(slot, seen);
    }
  } else {
    for (let i = 1; i < bars.length; i++) {
      const { normal, days } = V.barNormal(bars.slice(Math.max(0, i - V.LOOKBACK), i).map((b) => b.v));
      out[i] = V.volRead(bars[i], bars[i - 1].c, normal, false, days);
    }
  }
  return out;
}

// Warm-up: how many candles of history each square needs before its colour stops depending on where the history
// starts. Measured with scripts/replay_check.mjs on real candles (the share of candles whose colour changes when the
// history starts a session later): VWAP, session VWAP and EMA 9 settle within 25 candles, the volume profile once its
// 100-candle window is full; the zones and their BIAS carry memory of zones formed and broken long before, so they need
// more on fine timeframes; RVOL compares with earlier sessions, so it waits for RVOL_SESSIONS of them. VOL gates itself
// (V.MIN_DAYS earlier days for the slot). Before that a square shows as warming up, not as a colour.
export const WARM = { vwap: 25, svwap: 25, ema9: 25, frvp: 100, vol: 0, rvol: 0 };
export const WARM_ZONES = { "1m": 800, "5m": 400, "15m": 100, "30m": 100, "1h": 100, "1d": 400, "1w": 100 };
export const RVOL_SESSIONS = 3;
export function readyAt(bars, tf) {
  const out = { ...WARM, zone: WARM_ZONES[tf] ?? 200, bias: WARM_ZONES[tf] ?? 200 };
  let rv = bars.length, seen = 0, day = null;
  if (TF_MIN[tf]) {
    for (let i = 0; i < bars.length; i++) {
      const d = bars[i].d.slice(0, 10);
      if (d !== day) { day = d; if (seen++ === RVOL_SESSIONS) { rv = i; break; } }
    }
  }
  out.rvol = rv;
  return out;
}
export const warmWhy = (k, tf) => k === "rvol" ? `needs ${RVOL_SESSIONS} earlier sessions to compare with`
  : `needs ${({ zone: WARM_ZONES[tf], bias: WARM_ZONES[tf] })[k] ?? WARM[k]} candles of history before its colour can be trusted`;

// The timeline of one timeframe: for each indicator, its colour runs [{state, from, to, i0, i1, peak, text, p0, p1,
// move, pct, ongoing}] over the last `show` bars (from/to are bar times; i0/i1 bar indexes into `bars`), and every
// change, newest first. The price move of a run is while that colour showed: from the close where the indicator turned
// it (bar i0) to the close where it changed again (bar i1 + 1), or to the latest close if it still holds.
export function timeline(bars, tf, show = SHOW[tf] ?? 300) {
  const closes = bars.map((b) => b.c), cb = B.computeBoard(bars), vol = volScores(bars, tf);
  const start = Math.max(21, bars.length - show);
  const runs = Object.fromEntries(KEYS.map(([k]) => [k, []]));
  const prev = {}, ready = readyAt(bars, tf), warm = {};
  for (let i = 21; i < bars.length; i++) {
    const sc = B.boardAt(bars, cb, i);
    if (vol[i]) sc.vol = vol[i];
    for (const [k] of KEYS) {
      const v = sc[k];
      if (!v && k === "vol" && TF_MIN[tf] && i >= start && !runs.vol.length && !prev.vol) {
        const w = (warm.vol ||= { i0: i, i1: i, why: `needs ${V.MIN_DAYS} earlier days of the same time slot` }); w.i1 = i;
      }
      if (!v) continue;
      if (i < ready[k]) { if (i >= start) { const w = (warm[k] ||= { i0: i, i1: i, why: warmWhy(k, tf) }); w.i1 = i; } continue; }
      const st = B.stateOf(v.s, prev[k] ?? 0);
      prev[k] = st;
      if (i < start) { runs[k].pre = st; continue; }          // warm-up: only the state carried into the window
      const list = runs[k], last = list.at(-1);
      if (last && last.state === st && last.i1 === i - 1) { last.i1 = i; last.to = bars[i].d; if (Math.abs(v.s) > Math.abs(last.peak)) last.peak = v.s; last.text = v.text; }
      else list.push({ state: st, i0: i, i1: i, from: bars[i].d, to: bars[i].d, peak: v.s, text: v.text,
                       was: last ? last.state : runs[k].pre ?? null });
    }
  }
  const changes = [];
  for (const [k, label] of KEYS) {
    const list = runs[k];
    list.forEach((r, j) => {
      if (j === 0 && (r.was == null || r.was === r.state)) return;          // the window's edge, not a change
      const before = j > 0 ? list[j - 1] : null;
      changes.push({ key: k, label, at: r.from, i: r.i0, from: r.was, to: r.state, text: r.text,
                     after: before ? { bars: before.i1 - before.i0 + 1, from: before.from } : null });
    });
    delete list.pre;
  }
  const n = closes.length;
  for (const [k] of KEYS) {
    for (const r of runs[k]) {
      r.ongoing = r.i1 === n - 1;
      r.p0 = closes[r.i0];
      r.p1 = closes[Math.min(r.i1 + 1, n - 1)];
      r.move = r.p1 - r.p0;
      r.pct = r.p0 ? (100 * r.move) / r.p0 : 0;
    }
  }
  for (const c of changes) {
    const list = runs[c.key], j = list.findIndex((r) => r.i0 === c.i);
    if (j > 0) c.after = { ...c.after, move: list[j - 1].move, pct: list[j - 1].pct };
  }
  changes.sort((a, b) => b.i - a.i || KEYS.findIndex(([k]) => k === a.key) - KEYS.findIndex(([k]) => k === b.key));
  return { runs, changes, start, end: bars.length - 1, warm };
}

// A length in bars, said in trading time: "45 min", "3h 20m", "6 days", "4 weeks".
export function lasted(nBars, tf) {
  if (TF_MIN[tf]) {
    const m = nBars * TF_MIN[tf];
    if (m < 60) return `${m} min`;
    const h = Math.floor(m / 60), r = m % 60;
    if (h < 6.5 || m < 390) return r ? `${h}h ${r}m` : `${h}h`;
    const d = m / 390;
    return `${d.toFixed(d < 10 ? 1 : 0)} trading days`;
  }
  if (tf === "1w") return `${nBars} week${nBars === 1 ? "" : "s"}`;
  return `${nBars} day${nBars === 1 ? "" : "s"}`;
}

// ------------------------------------------------------------------ a period shared by every timeframe
// Linked mode puts every timeframe on one axis: the trading days from `from` to `to` (YYYY-MM-DD, weekdays), each the
// same width, intraday bars at their time of day. A moment sits at the same place in every block.
export function tradingDays(from, to) {
  const out = [];
  if (!from || !to || from > to) return out;
  for (let d = new Date(from + "T12:00:00Z"); d.toISOString().slice(0, 10) <= to && out.length < 400; d.setUTCDate(d.getUTCDate() + 1)) {
    const wd = d.getUTCDay();
    if (wd > 0 && wd < 6) out.push(d.toISOString().slice(0, 10));
  }
  return out;
}
const OPEN = 570, DAY = 390;
// Where a bar starts and ends on the axis (0 = the period's first open, 1 = its last close); null when it's outside.
export function placeBar(d, tf, days) {
  const n = days.length;
  if (!n) return null;
  const idx = (day) => days.indexOf(day);
  if (TF_MIN[tf]) {
    const i = idx(d.slice(0, 10));
    if (i < 0) return null;
    const m = +d.slice(11, 13) * 60 + +d.slice(14, 16) - OPEN;
    return [(i + m / DAY) / n, (i + Math.min(m + TF_MIN[tf], DAY) / DAY) / n];
  }
  if (tf === "1d") { const i = idx(d); return i < 0 ? null : [i / n, (i + 1) / n]; }
  // a weekly bar: its weekdays inside the period
  const mon = new Date(d + "T12:00:00Z");
  mon.setUTCDate(mon.getUTCDate() - ((mon.getUTCDay() + 6) % 7));
  const wk = Array.from({ length: 5 }, (_, k) => { const x = new Date(mon); x.setUTCDate(x.getUTCDate() + k); return x.toISOString().slice(0, 10); });
  const inside = wk.map(idx).filter((i) => i >= 0);
  return inside.length ? [Math.min(...inside) / n, (Math.max(...inside) + 1) / n] : null;
}
// A timeline cut to the period: each run's stretch inside it ([x0, x1] on the axis), and the changes inside it.
export function inPeriod(tl, bars, tf, days) {
  const runs = {};
  for (const [k] of KEYS) {
    runs[k] = [];
    for (const r of tl.runs[k]) {
      let x0 = null, x1 = null;
      for (let i = r.i0; i <= r.i1; i++) {
        const p = placeBar(bars[i].d, tf, days);
        if (!p) continue;
        if (x0 == null) x0 = p[0];
        x1 = p[1];
      }
      if (x0 != null) runs[k].push({ ...r, x0, x1 });
    }
  }
  const warm = {};
  for (const [k, w] of Object.entries(tl.warm || {})) {
    let x0 = null, x1 = null;
    for (let i = w.i0; i <= w.i1; i++) { const p = placeBar(bars[i].d, tf, days); if (!p) continue; x0 ??= p[0]; x1 = p[1]; }
    if (x0 != null) warm[k] = { ...w, x0, x1 };
  }
  const changes = tl.changes.filter((c) => placeBar(c.at, tf, days));
  const covered = bars.some((b) => placeBar(b.d, tf, days));
  return { runs, changes, covered, first: bars[0]?.d, warm };
}

// Each indicator's average price move while it showed each colour (finished runs only), over the runs given.
export function colourStats(runs) {
  const out = {};
  for (const [k] of KEYS) {
    const acc = { 1: [], 0: [], "-1": [] };
    for (const r of runs[k] || []) if (!r.ongoing) acc[r.state].push(r.pct);
    out[k] = Object.fromEntries(Object.entries(acc).map(([st, xs]) => [st, xs.length ? { n: xs.length, avg: xs.reduce((a, b) => a + b, 0) / xs.length, up: xs.filter((x) => x > 0).length / xs.length } : null]));
  }
  return out;
}

// "+$2.31 (+0.31%)"
export function moveText(move, pct) {
  const sign = move > 0 ? "+" : move < 0 ? "−" : "";
  return `${sign}$${Math.abs(move).toFixed(2)} (${sign}${Math.abs(pct).toFixed(2)}%)`;
}
