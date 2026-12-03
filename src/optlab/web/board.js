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
//
// Squares (s from -1 to 1; the board turns green at +0.2 and red at -0.2, see stateOf):
//   VWAP      close above VWAP is green, below red (the script colours bars the same way), deeper the further away
//   S&D ZONE  inside an unbroken demand zone green, inside a supply zone red, neither (or both) white
//   BIAS      unbroken demand zones minus supply zones, a third of the scale per zone
//   EMA 9     close above EMA 9 green, below red, deeper the further away
//   VOL       the bar's volume against normal for it, signed by its direction (vol.js / timelapse.js)
import { ema, sma } from "./ind.js";

export const BOARD = [["vwap", "VWAP"], ["zone", "S&D ZONE"], ["bias", "BIAS"], ["ema9", "EMA 9"], ["vol", "VOL"]];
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
  return { vwap, ema9, atr, inZone, activeS, activeD, zoneAt, created, supply, demand };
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
