// The signal board's squares: VWAP, supply & demand zones, their bias, EMA 9 and volume. Pure; tested.
//
// From two TradingView scripts:
//   "VWAP Supply & Demand Zones PRO" (default settings: VWAP length 20, zone width 0.5%, 5 zones per type)
//     VWAP      a moving VWAP: the 20-bar average of HLC3 x volume over the 20-bar average volume.
//     zones     a SUPPLY zone forms when the close crosses under VWAP on a bar with volume over 1.2x its 20-bar average
//               and a body bigger than half the 14-bar ATR (and more than 40 bars of history): from the bar's high
//               + 0.5% down to VWAP. A DEMAND zone forms the same way on a cross over VWAP: from VWAP down to the bar's
//               low - 0.5%. At most 5 of each are kept, oldest dropped first. A close above a supply zone's top, or
//               below a demand zone's bottom, breaks it for good. A bar "in" a zone overlaps an unbroken one.
//     bias      BULL when more demand zones than supply zones are unbroken, BEAR the other way (the script's HUD).
//   "Exponential moving average" (length 9): EMA 9 of the close.
//   "Regular-Session VWAP + Bands": a VWAP that starts again at each 09:30 open and runs through the session (HLC3 x
//     volume over volume, all since the open), with bands at 1 and 2 volume-weighted standard deviations. Intraday
//     bars only: on daily and weekly bars each bar is its own session, so there's nothing to average.
//   "Time-of-Day Cumulative RVOL" (20 previous sessions; 1.5 high, 0.8 low): the volume since the 09:30 open divided by
//     the average of the same running total at the same bar of the previous sessions that reached it. Intraday only.
//   "Fixed-Range Volume Profile" (100 bars, 30 rows, 70% value area): the last 100 bars' range cut into 30 price rows;
//     each bar's volume is shared evenly across the rows its high-low touches. The POC is the busiest row; the value
//     area grows out from it, a row at a time towards the busier neighbour (above on a tie), until it holds 70%.
//
// Squares (s from -1 to 1; the board turns green at +0.2 and red at -0.2, see stateOf):
//   VWAP      close above VWAP is green, below red (the script colours bars the same way), deeper the further away
//   S-VWAP    close above the session VWAP green, below red, full colour at the 1-sigma band; marked +1σ / +2σ (or
//             -1σ / -2σ) beyond the bands
//   S&D ZONE  inside an unbroken demand zone green, inside a supply zone red, neither (or both) white
//   BIAS      unbroken demand zones minus supply zones, a third of the scale per zone
//   EMA 9     close above EMA 9 green, below red, deeper the further away
//   VOL       the bar's volume against normal for it, signed by its direction (vol.js / timelapse.js)
//   RVOL      time-of-day cumulative RVOL: green at 1.5x or more (deepest, marked 2x, at 2 or more), red under 0.8x,
//             white between: how busy the session is so far, not which way it's going
//   FRVP      close above the value area green, below it red (full colour half a value area beyond); inside it white,
//             leaning towards the side of the POC it's on; marked POC when the close is in the POC's row
import { ema, sma } from "./ind.js";

export const BOARD = [["vwap", "VWAP"], ["svwap", "S-VWAP"], ["zone", "S&D ZONE"], ["bias", "BIAS"], ["ema9", "EMA 9"], ["vol", "VOL"], ["rvol", "RVOL"], ["frvp", "FRVP"]];
export const FRVP = { lookback: 100, rows: 30, valueArea: 70, min: 20 };
export const RVOL = { lookback: 20, high: 1.5, low: 0.8 };
export const SETTINGS = { vwapLength: 20, zoneWidth: 0.5, maxZones: 5 };

// The colour a score shows (1 green, -1 red, 0 white), with a dead band so a reading at the edge doesn't flicker.
export function stateOf(s, prev = 0) {
  if (prev === 1) return s >= 0.1 ? 1 : s <= -0.2 ? -1 : 0;
  if (prev === -1) return s <= -0.1 ? -1 : s >= 0.2 ? 1 : 0;
  return s >= 0.2 ? 1 : s <= -0.2 ? -1 : 0;
}

// Wilder's smoothing, seeded with the simple average (TradingView's ta.rma).
function rma(x, n) {
  const out = new Array(x.length).fill(null);
  let prev = null;
  for (let i = 0; i < x.length; i++) {
    if (prev == null) { if (i >= n - 1) { prev = x.slice(i - n + 1, i + 1).reduce((a, b) => a + b, 0) / n; out[i] = prev; } continue; }
    prev = (prev * (n - 1) + x[i]) / n;
    out[i] = prev;
  }
  return out;
}

// The regular-session VWAP and its bands, bar by bar: {vwap, dev, u1, l1, u2, l2, start} (null outside the session and
// on daily or weekly bars; start[i] is true on a session's first bar). Bars are "YYYY-MM-DDTHH:MM", New York time.
export function sessionVWAP(bars, m1 = 1, m2 = 2) {
  const n = bars.length, out = { vwap: [], dev: [], u1: [], l1: [], u2: [], l2: [], start: [] };
  const push = (v, d, st) => {
    out.vwap.push(v); out.dev.push(d); out.start.push(st);
    out.u1.push(v == null ? null : v + d * m1); out.l1.push(v == null ? null : v - d * m1);
    out.u2.push(v == null ? null : v + d * m2); out.l2.push(v == null ? null : v - d * m2);
  };
  if (!n || bars[0].d.length <= 10) { for (let i = 0; i < n; i++) push(null, null, false); return out; }
  let day = null, pv = 0, v = 0, p2v = 0;
  for (const b of bars) {
    const minute = +b.d.slice(11, 13) * 60 + +b.d.slice(14, 16);
    if (minute < 570 || minute >= 960) { push(null, null, false); continue; }
    const src = (b.h + b.l + b.c) / 3, vol = b.v || 0, first = b.d.slice(0, 10) !== day;
    if (first) { day = b.d.slice(0, 10); pv = 0; v = 0; p2v = 0; }
    pv += src * vol; v += vol; p2v += src * src * vol;
    if (!(v > 0)) { push(null, null, first); continue; }
    const vw = pv / v;
    push(vw, Math.sqrt(Math.max(p2v / v - vw * vw, 0)), first);
  }
  return out;
}

// Time-of-day cumulative RVOL, bar by bar: {rvol, slot, avg, cum} (null outside the session, before there's an
// earlier session to compare with, and on daily or weekly bars). A bar's slot is its count since the session's first
// bar; the average is over the previous `lookback` sessions that reached that slot.
export function todRVOL(bars, lookback = RVOL.lookback) {
  const n = bars.length, out = { rvol: new Array(n).fill(null), slot: new Array(n).fill(null), avg: new Array(n).fill(null), cum: new Array(n).fill(null) };
  if (!n || bars[0].d.length <= 10) return out;
  const past = [];                                 // previous sessions' running totals, oldest first
  let day = null, cur = null;
  for (let i = 0; i < n; i++) {
    const b = bars[i], minute = +b.d.slice(11, 13) * 60 + +b.d.slice(14, 16);
    if (minute < 570 || minute >= 960) continue;
    if (b.d.slice(0, 10) !== day) {
      if (cur) { past.push(cur); if (past.length > lookback) past.shift(); }
      day = b.d.slice(0, 10); cur = [];
    }
    const slot = cur.length, cum = (slot ? cur[slot - 1] : 0) + (b.v || 0);
    cur.push(cum);
    const seen = past.filter((s) => s.length > slot).map((s) => s[slot]);
    const avg = seen.length ? seen.reduce((a, x) => a + x, 0) / seen.length : null;
    out.slot[i] = slot; out.cum[i] = cum; out.avg[i] = avg;
    out.rvol[i] = avg > 0 ? cum / avg : null;
  }
  return out;
}

// The volume profile of the `lookback` bars ending at bar `end` (as the script draws it on the last bar), or null:
// {start, end, lo, hi, rowH, up, down, total, pocRow, poc, vaLowRow, vaHighRow, val, vah}
export function volumeProfile(bars, end = bars.length - 1, opt = FRVP) {
  const start = Math.max(0, end - opt.lookback + 1), rows = opt.rows;
  if (end < 0 || end - start + 1 < Math.min(opt.min, opt.lookback)) return null;
  let lo = Infinity, hi = -Infinity;
  for (let j = start; j <= end; j++) { lo = Math.min(lo, bars[j].l); hi = Math.max(hi, bars[j].h); }
  const rowH = (hi - lo) / rows;
  if (!(rowH > 0)) return null;
  const up = new Array(rows).fill(0), down = new Array(rows).fill(0), total = new Array(rows).fill(0);
  const row = (p) => Math.max(0, Math.min(rows - 1, Math.floor((p - lo) / rowH)));
  for (let j = start; j <= end; j++) {
    const b = bars[j], r0 = row(b.l), r1 = row(b.h), share = (b.v || 0) / Math.max(1, r1 - r0 + 1), side = b.c >= b.o ? up : down;
    for (let r = r0; r <= r1; r++) side[r] += share;
  }
  let all = 0, pocRow = 0;
  for (let r = 0; r < rows; r++) { total[r] = up[r] + down[r]; all += total[r]; if (total[r] > total[pocRow]) pocRow = r; }
  let vl = pocRow, vh = pocRow, acc = total[pocRow];
  const target = all * opt.valueArea / 100;
  while (acc < target && (vl > 0 || vh < rows - 1)) {
    const below = vl > 0 ? total[vl - 1] : -1, above = vh < rows - 1 ? total[vh + 1] : -1;
    if (above >= below && vh < rows - 1) acc += total[++vh];
    else if (vl > 0) acc += total[--vl];
  }
  return { start, end, lo, hi, rowH, up, down, total, pocRow, poc: lo + (pocRow + 0.5) * rowH,
    vaLowRow: vl, vaHighRow: vh, val: lo + vl * rowH, vah: lo + (vh + 1) * rowH };
}

// POC and value area at every bar (each bar's own last-100-bar profile)
export function frvpSeries(bars, opt = FRVP) {
  const n = bars.length, out = { poc: new Array(n).fill(null), vah: new Array(n).fill(null), val: new Array(n).fill(null), rowH: new Array(n).fill(null) };
  for (let i = 0; i < n; i++) {
    const p = volumeProfile(bars, i, opt);
    if (p) { out.poc[i] = p.poc; out.vah[i] = p.vah; out.val[i] = p.val; out.rowH[i] = p.rowH; }
  }
  return out;
}

// Everything the squares need, bar by bar: VWAP, EMA 9, the zones' life story, and each bar's zone state.
export function computeBoard(bars, opt = SETTINGS) {
  const n = bars.length, L = opt.vwapLength, W = opt.zoneWidth / 100;
  const close = bars.map((b) => b.c), vol = bars.map((b) => b.v || 0);
  const pv = bars.map((b) => ((b.h + b.l + b.c) / 3) * (b.v || 0));
  const num = sma(pv, L), den = sma(vol, L);
  const vwap = num.map((x, i) => (x != null && den[i] ? x / den[i] : null));
  const ema9 = ema(close, 9), volMA = sma(vol, 20);
  const tr = bars.map((b, i) => (i ? Math.max(b.h - b.l, Math.abs(b.h - bars[i - 1].c), Math.abs(b.l - bars[i - 1].c)) : b.h - b.l));
  const atr = rma(tr, 14);
  const supply = [], demand = [];                // {top, bottom, born, touches, broken, brokeAt}
  const inZone = new Array(n).fill(0), activeS = new Array(n).fill(0), activeD = new Array(n).fill(0);
  const zoneAt = new Array(n).fill(null), created = [];
  for (let i = 0; i < n; i++) {
    const b = bars[i], v = vwap[i], pvw = i ? vwap[i - 1] : null;
    const ready = i > L * 2 && v != null && pvw != null;
    const crossUp = ready && b.c > v && close[i - 1] <= pvw, crossDown = ready && b.c < v && close[i - 1] >= pvw;
    const volOk = volMA[i] != null && b.v > volMA[i] * 1.2, momOk = atr[i] != null && Math.abs(b.c - b.o) > atr[i] * 0.5;
    if (crossDown && volOk && momOk) {
      supply.push({ top: b.h * (1 + W), bottom: v, born: i, touches: 0, broken: false });
      if (supply.length > opt.maxZones) supply.shift();
      created.push({ i, kind: "supply", top: b.h * (1 + W), bottom: v });
    }
    if (crossUp && volOk && momOk) {
      demand.push({ top: v, bottom: b.l * (1 - W), born: i, touches: 0, broken: false });
      if (demand.length > opt.maxZones) demand.shift();
      created.push({ i, kind: "demand", top: v, bottom: b.l * (1 - W) });
    }
    for (const z of supply) {
      if (z.broken) continue;
      if (b.h >= z.bottom && b.h <= z.top) z.touches++;
      if (b.c > z.top) { z.broken = true; z.brokeAt = i; }
    }
    for (const z of demand) {
      if (z.broken) continue;
      if (b.l <= z.top && b.l >= z.bottom) z.touches++;
      if (b.c < z.bottom) { z.broken = true; z.brokeAt = i; }
    }
    const live = (zs) => zs.filter((z) => !z.broken);
    activeS[i] = live(supply).length;
    activeD[i] = live(demand).length;
    const inS = live(supply).find((z) => b.h >= z.bottom && b.l <= z.top), inD = live(demand).find((z) => b.h >= z.bottom && b.l <= z.top);
    inZone[i] = inD && !inS ? 1 : inS && !inD ? -1 : 0;
    zoneAt[i] = inS || inD ? { supply: inS ? { ...inS } : null, demand: inD ? { ...inD } : null } : null;
  }
  return { vwap, ema9, atr, inZone, activeS, activeD, zoneAt, created, supply, demand, session: sessionVWAP(bars), rvol: todRVOL(bars), frvp: frvpSeries(bars) };
}

// The squares at bar i (what the board showed when that bar closed).
export function boardAt(bars, cb, i) {
  const out = {}, c = bars[i]?.c;
  if (c == null || i < 21) return out;
  const r = [];
  for (let j = i - 19; j <= i; j++) r.push(Math.log(bars[j].c / bars[j - 1].c));
  const m = r.reduce((a, b) => a + b, 0) / r.length;
  const unit = c * (Math.sqrt(r.reduce((a, b) => a + (b - m) ** 2, 0) / (r.length - 1)) || 1e-4);
  const clamp = (x) => Math.max(-1, Math.min(1, x));
  const off = (a, b) => `${a >= b ? "+" : "−"}${Math.abs(100 * (a / b - 1)).toFixed(2)}%`;
  const v = cb.vwap[i];
  if (v != null) out.vwap = { s: clamp((c - v) / (2 * unit)), text: `price ${off(c, v)} vs VWAP ${v.toFixed(2)}` };
  const sv = cb.session?.vwap[i];
  if (sv != null) {
    const dev = cb.session.dev[i], z = dev > 0 ? (c - sv) / dev : 0;
    const f = (x) => x.toFixed(2);
    out.svwap = {
      s: dev > 0 ? clamp(z) : 0,
      mark: z >= 2 ? "+2σ" : z >= 1 ? "+1σ" : z <= -2 ? "−2σ" : z <= -1 ? "−1σ" : "",
      text: dev > 0 ? `price ${z >= 0 ? "+" : "−"}${Math.abs(z).toFixed(2)}σ from session VWAP ${f(sv)} (±1σ ${f(cb.session.l1[i])}–${f(cb.session.u1[i])}, ±2σ ${f(cb.session.l2[i])}–${f(cb.session.u2[i])})`
        : `session VWAP ${f(sv)}: the session's first bar, no bands yet`,
    };
  }
  const rv = cb.rvol?.rvol[i];
  if (rv != null) {
    // the square turns at the script's thresholds: green from 1.5, red under 0.8 (the board's colours start at 0.2)
    const { high, low } = RVOL;
    const s = rv >= high ? 0.2 + 0.8 * Math.min(1, (rv - high) / (2 - high)) : rv < low ? -(0.2 + 0.8 * Math.min(1, (low - rv) / 0.4))
      : 0.19 * (rv >= 1 ? (rv - 1) / (high - 1) : -(1 - rv) / (1 - low));
    const word = rv >= 2 ? "EXCEPTIONAL" : rv >= high ? "ELEVATED" : rv < low ? "LOW" : "NORMAL";
    const n = cb.rvol.slot[i] + 1;
    out.rvol = { s, mark: rv >= 2 ? "2×" : "", text: `${rv.toFixed(2)}× the volume by this point of the session (bar ${n}) than the average of the previous sessions: ${word}` };
  }
  const poc = cb.frvp?.poc[i];
  if (poc != null) {
    const vah = cb.frvp.vah[i], val = cb.frvp.val[i], va = Math.max(vah - val, 1e-9), f = (x) => x.toFixed(2);
    const s = c > vah ? 0.2 + 0.8 * Math.min(1, (c - vah) / (va / 2)) : c < val ? -(0.2 + 0.8 * Math.min(1, (val - c) / (va / 2)))
      : 0.19 * Math.max(-1, Math.min(1, c >= poc ? (c - poc) / Math.max(vah - poc, 1e-9) : -(poc - c) / Math.max(poc - val, 1e-9)));
    const where = c > vah ? "above the value area" : c < val ? "below the value area" : `inside the value area, ${c >= poc ? "above" : "below"} the POC`;
    out.frvp = { s, mark: Math.abs(c - poc) <= cb.frvp.rowH[i] / 2 ? "POC" : "",
      text: `price ${where} (VAH ${f(vah)}, POC ${f(poc)}, VAL ${f(val)}; volume profile of the last ${FRVP.lookback} bars)` };
  }
  const e = cb.ema9[i];
  if (e != null) out.ema9 = { s: clamp((c - e) / (1.5 * unit)), text: `price ${off(c, e)} vs EMA 9 ${e.toFixed(2)}` };
  if (i > SETTINGS.vwapLength * 2) {
    const z = cb.zoneAt[i], st = cb.inZone[i];
    const zt = (q) => `${q.bottom.toFixed(2)}–${q.top.toFixed(2)}`;
    out.zone = { s: st * 0.7, text: st > 0 ? `in a demand zone ${zt(z.demand)}` : st < 0 ? `in a supply zone ${zt(z.supply)}`
      : z ? `in both a supply ${zt(z.supply)} and a demand zone ${zt(z.demand)}` : "not in a zone" };
    const dS = cb.activeS[i], dD = cb.activeD[i];
    out.bias = { s: clamp((dD - dS) / 3), text: `${dD} demand vs ${dS} supply zone${dS === 1 ? "" : "s"} unbroken: ${dD > dS ? "BULL" : dS > dD ? "BEAR" : "NEUTRAL"}` };
  }
  return out;
}

export const boardScores = (bars) => boardAt(bars, computeBoard(bars), bars.length - 1);
