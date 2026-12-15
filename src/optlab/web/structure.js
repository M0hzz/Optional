// STRUCTURE: where price is among the places that matter, and what it just did at one. Not a colour: a place and a
// behaviour. Pure functions; tested with node --test.
//
// PLACES, from the candles before the one being read (so a candle never makes the level it's judged against):
//   level    swing support/resistance on this timeframe (levels.js findLevels, the chart's own range)
//   demand   an unbroken demand zone, supply an unbroken supply zone (board.js computeBoard)
//   VAH VAL  the edges of the value area: where 70% of the last 100 candles' volume traded (POC: the busiest price)
//   OR       intraday: the opening range, the first 30 minutes' high and low (from 10:00 that day)
//   PD       intraday: the previous session's high and low (and its close, for gaps)
// BEHAVIOURS at a place, read when the candle that completes them closes:
//   failed break   closed beyond it, then back on the original side within 3 candles   (go the way it came back)
//   break & hold   two closes beyond it after sitting on the other side                  (go with the break)
//   retest held    after a break & hold, came back to it and pushed away again           (go with the break)
//   rejection      a wick into it, closed back out at least a quarter ATR away            (go away from it)
//   back in value  two closes outside the value area, then two back inside                (toward the far edge)
//   gap held       a gap of 1%+ still beyond the open's side at 10:00, unfilled          (go with the gap)
//   gap filled     a gap of 1%+ came back to the previous close                           (information)
// Each behaviour says which way it points (dir), the place, and the candle's volume against the 20 before it.
import * as B from "./board.js";
import { findLevels, TF_TOL } from "./levels.js";

export const LOOK = { "1m": 390, "5m": 156, "15m": 130, "30m": 130, "1h": 147, "1d": 126, "1w": 52 };   // candles for levels
const TF_MIN = { "1m": 1, "5m": 5, "15m": 15, "30m": 30, "1h": 60 };
export const S = { band: 0.15, at: 0.3, away: 0.25, push: 0.5, gap: 1, cool: 6, near: 4 };       // in ATRs, % for gap
export const WORDS = {
  "failed-break": ["FAILED BREAK DOWN", "FAILED BREAK UP"], "break-hold": ["BROKE ABOVE, HELD", "BROKE BELOW, HELD"],
  "retest-held": ["RETEST HELD", "RETEST HELD"], rejection: ["BOUNCED OFF", "REJECTED AT"],
  reentry: ["BACK IN VALUE FROM BELOW", "BACK IN VALUE FROM ABOVE"], "gap-held": ["GAP UP HELD", "GAP DOWN HELD"],
  "gap-filled": ["GAP DOWN FILLED", "GAP UP FILLED"],
};
export const KINDS = Object.keys(WORDS);
export const word = (kind, dir) => WORDS[kind]?.[dir > 0 ? 0 : 1] ?? kind;
const PRI = { demand: 5, supply: 5, level: 4, VAH: 3, VAL: 3, "OR high": 2, "OR low": 2, "PD high": 2, "PD low": 2, "PD close": 1 };
const minute = (d) => +d.slice(11, 13) * 60 + +d.slice(14, 16);
const f2 = (x) => x.toFixed(2);
export const placeText = (p) => (p.lo != null && p.hi != null && p.hi - p.lo > 1e-9 ? `${p.name} ${f2(p.lo)}–${f2(p.hi)}` : `${p.name} ${f2(p.price)}`);

// The places known when candle i opens (built from candles up to i-1).
export function placesAt(bars, tf, cb, i) {
  const out = [], prev = bars[i - 1];
  if (!prev) return out;
  const a = cb.atr[i - 1] || 0;
  // swing levels on this timeframe
  const lv = findLevels(bars.slice(0, i), LOOK[tf] || 150, prev.c, 6, TF_TOL[tf] ?? 0.004);
  for (const l of lv.levels.filter((x) => x.touches >= 2)) out.push({ kind: "level", name: `level (${l.touches} touch${l.touches === 1 ? "" : "es"})`, price: l.price, touches: l.touches });
  // unbroken zones at that moment
  for (const z of cb.created) {
    if (z.born > i - 1 || (z.brokeAt != null && z.brokeAt <= i - 1) || (z.dropped != null && z.dropped <= i - 1)) continue;
    out.push({ kind: z.kind, name: `${z.kind} zone`, price: (z.top + z.bottom) / 2, lo: z.bottom, hi: z.top });
  }
  // the value area
  const vah = cb.frvp?.vah[i - 1], val = cb.frvp?.val[i - 1], poc = cb.frvp?.poc[i - 1];
  if (vah != null) { out.push({ kind: "VAH", name: "value high", price: vah }, { kind: "VAL", name: "value low", price: val }); }
  // intraday: the opening range and the previous session
  if (TF_MIN[tf] && TF_MIN[tf] <= 30) {
    const day = bars[i].d.slice(0, 10);
    let s = i - 1;
    while (s >= 0 && bars[s].d.slice(0, 10) === day) s--;
    const first = s + 1;
    if (minute(bars[i].d) >= 600 && first <= i - 1) {
      let hi = -Infinity, lo = Infinity;
      for (let j = first; j < i && minute(bars[j].d) < 600; j++) { hi = Math.max(hi, bars[j].h); lo = Math.min(lo, bars[j].l); }
      if (hi > -Infinity) out.push({ kind: "OR high", name: "opening-range high", price: hi }, { kind: "OR low", name: "opening-range low", price: lo });
    }
    if (s >= 0) {
      const pday = bars[s].d.slice(0, 10);
      let hi = -Infinity, lo = Infinity;
      for (let j = s; j >= 0 && bars[j].d.slice(0, 10) === pday; j--) { hi = Math.max(hi, bars[j].h); lo = Math.min(lo, bars[j].l); }
      out.push({ kind: "PD high", name: "yesterday's high", price: hi }, { kind: "PD low", name: "yesterday's low", price: lo },
               { kind: "PD close", name: "yesterday's close", price: bars[s].c, first });
    }
  }
  return { list: out, atr: a, poc, vah, val };
}

// Which side of a place a close is on: +1 above, -1 below, 0 within its band.
function sideOf(c, p, band) {
  const lo = (p.lo ?? p.price) - band, hi = (p.hi ?? p.price) + band;
  return c > hi ? 1 : c < lo ? -1 : 0;
}

// The behaviours completed by candle i, one per place at most, strongest place first.
export function eventsAt(bars, tf, cb, i, P = placesAt(bars, tf, cb, i)) {
  const b = bars[i], a = P.atr;
  if (!b || !(a > 0) || i < 25) return [];
  const band = S.band * a, out = [];
  let vs = 0;
  for (let j = i - 20; j < i; j++) vs += bars[j].v || 0;
  const vol = vs > 0 ? (b.v || 0) / (vs / 20) : null;
  const add = (kind, dir, p) => out.push({ i, d: b.d, kind, dir, place: p, vol, word: word(kind, dir) });
  for (const p of P.list) {
    if (p.kind === "PD close") continue;
    const sd = (j) => sideOf(bars[j].c, p, band);
    const si = sd(i), s1 = sd(i - 1);
    // failed break: beyond within the last 3 candles, back on the original side now (first candle back)
    if (si !== 0 && s1 !== si) {
      let beyond = false, j = i - 1;
      for (; j >= i - 3; j--) { const s = sd(j); if (s === -si) beyond = true; else if (s === si) break; }
      if (beyond && j >= i - 4 && sd(j) === si && sd(j - 1) === si) { add("failed-break", si, p); continue; }
    }
    // break & hold: two closes beyond after at least 3 of the 5 before on the other side
    if (si !== 0 && s1 === si && sd(i - 2) !== si) {
      let other = 0;
      for (let j = i - 7; j <= i - 2; j++) if (sd(j) === -si) other++;
      if (other >= 3) { add("break-hold", si, p); continue; }
    }
    // retest held: a break & hold in the last 20 candles, never closed back, touched within the last 5, pushed away now
    const edge = (dir) => (dir > 0 ? (p.hi ?? p.price) : (p.lo ?? p.price));
    if (si !== 0) {
      const away = (j) => si * (bars[j].c - edge(si));
      if (away(i) >= S.push * a && away(i - 1) < S.push * a) {
        let broke = -1;
        for (let j = i - 2; j >= Math.max(2, i - 20); j--) {
          if (sd(j) === -si) { broke = sd(j + 1) === si && sd(j + 2) === si ? j + 1 : -1; break; }
        }
        let touched = false;
        for (let j = Math.max(broke, i - 5); broke > 0 && j < i; j++) if (si * ((si > 0 ? bars[j].l : bars[j].h) - edge(si)) <= band) touched = true;
        if (broke > 0 && touched && broke < i - 2) { add("retest-held", si, p); continue; }
      }
    }
    // rejection: came from one side, a wick into the place, closed back out a quarter ATR away with a long wick
    if (s1 !== 0 && si === s1) {
      const into = s1 > 0 ? b.l <= edge(1) + band : b.h >= edge(-1) - band;
      const backOut = s1 * (b.c - edge(s1)) >= S.away * a;
      const wick = s1 > 0 ? Math.min(b.o, b.c) - b.l : b.h - Math.max(b.o, b.c);
      if (into && backOut && wick >= 0.5 * (b.h - b.l)) { add("rejection", s1, p); continue; }
    }
  }
  // back in value: two closes outside on one side, then two inside
  if (P.vah != null) {
    const pos = (j) => (bars[j].c > P.vah ? 1 : bars[j].c < P.val ? -1 : 0);
    const u = pos(i - 2);
    if (u !== 0 && pos(i - 3) === u && pos(i - 1) === 0 && pos(i) === 0) add("reentry", -u, { kind: u > 0 ? "VAH" : "VAL", name: "value area", price: u > 0 ? P.vah : P.val, lo: P.val, hi: P.vah });
  }
  // gaps (intraday)
  const pc = P.list.find((p) => p.kind === "PD close");
  if (pc) {
    const open = bars[pc.first].o, g = 100 * (open / pc.price - 1);
    if (Math.abs(g) >= S.gap) {
      const day = bars.slice(pc.first, i + 1), touched = (x) => (g > 0 ? x.l <= pc.price : x.h >= pc.price);
      const before = day.slice(0, -1).some(touched);
      if (!before && touched(b)) add("gap-filled", -Math.sign(g), pc);
      if (!before && !touched(b) && minute(b.d) + (TF_MIN[tf] || 0) >= 600 && minute(b.d) < 600 && Math.sign(b.c - open) !== -Math.sign(g)) add("gap-held", Math.sign(g), pc);
    }
  }
  // one behaviour per kind and direction: the strongest place, the others as "also"
  const best = new Map();
  for (const e of out) {
    const k = `${e.kind}|${e.dir}`, cur = best.get(k);
    if (!cur) best.set(k, { ...e, also: [] });
    else if ((PRI[e.place.kind] || 0) > (PRI[cur.place.kind] || 0)) best.set(k, { ...e, also: [cur.place, ...cur.also] });
    else cur.also.push(e.place);
  }
  return [...best.values()];
}

// Where price is when candle i closes: inside a zone or at a place (within S.at ATR), and the nearest above and below.
export function whereAt(bars, tf, cb, i, P = placesAt(bars, tf, cb, i)) {
  const c = bars[i]?.c, a = P.atr;
  if (c == null || !(a > 0)) return null;
  const lines = P.list.filter((p) => p.kind !== "PD close");
  const inside = lines.find((p) => p.lo != null && c >= p.lo && c <= p.hi && (p.kind === "demand" || p.kind === "supply"));
  const at = inside || lines.filter((p) => Math.abs(c - p.price) <= S.at * a).sort((x, y) => (PRI[y.kind] || 0) - (PRI[x.kind] || 0))[0] || null;
  const dist = (p) => (p.price - c) / a;
  const above = lines.filter((p) => p !== at && dist(p) > 0).sort((x, y) => x.price - y.price)[0] || null;
  const below = lines.filter((p) => p !== at && dist(p) < 0).sort((x, y) => y.price - x.price)[0] || null;
  const value = P.vah == null ? null : c > P.vah ? "above value" : c < P.val ? "below value" : "in value";
  return { c, atr: a, inside: !!inside, at, above: above && { ...above, atrs: dist(above) }, below: below && { ...below, atrs: -dist(below) }, value, poc: P.poc };
}

// Every behaviour from candle `from` to the last, with a cooldown so one place doesn't repeat the same thing.
export function scan(bars, tf, { cb = B.computeBoard(bars), from = 25, to = bars.length - 1 } = {}) {
  const events = [], last = new Map();
  for (let i = Math.max(25, from); i <= to; i++) {
    for (const e of eventsAt(bars, tf, cb, i)) {
      const k = `${e.kind}|${e.dir}|${Math.round(e.place.price / ((cb.atr[i] || 1) * 0.5))}`;
      if (last.has(k) && i - last.get(k) < S.cool) continue;
      last.set(k, i);
      events.push(e);
    }
  }
  return events;
}

// The reading for the board: where price is now, and the latest behaviour within the last `recent` candles.
export function read(bars, tf, { recent = 12, cb = B.computeBoard(bars) } = {}) {
  const n = bars.length;
  if (n < 40) return null;
  const events = scan(bars, tf, { cb, from: n - recent });
  const where = whereAt(bars, tf, cb, n - 1);
  const last = events.at(-1) || null;
  return { where, last, events, ago: last ? n - 1 - last.i : null };
}

// "REJECTED AT supply zone 262.10–262.90 ▼ · 1.8× vol · 2 candles ago"
export function eventLine(e, ago = null) {
  if (!e) return "";
  return `${e.word} ${placeText(e.place)} ${e.dir > 0 ? "▲" : "▼"}${e.vol != null ? ` · ${e.vol.toFixed(1)}× vol` : ""}${ago != null ? ` · ${ago === 0 ? "this candle" : `${ago} candle${ago === 1 ? "" : "s"} ago`}` : ""}`;
}
// "inside demand zone 255.10–256.30 · in value" / "between level 262.33 (+0.8 ATR) and VAL 255.80 (−1.2 ATR)"
export function whereLine(w) {
  if (!w) return "not enough candles yet";
  const near = (p, s) => (p && p.atrs <= S.near ? `${placeText(p)} (${s}${p.atrs.toFixed(1)} ATR)` : null);
  const head = w.at ? `${w.inside ? "inside" : "at"} ${placeText(w.at)}` : "between places";
  const around = [near(w.above, "+"), near(w.below, "−")].filter(Boolean).join(" / ");
  return `${head}${around ? ` · ${w.at ? "next " : ""}${around}` : " · nothing close"}${w.value ? ` · ${w.value}` : ""}`;
}

// Only the candles that have closed by the clock ({day, minute}), so a behaviour isn't read off a candle still forming.
export function closedOnly(bars, tf, clock) {
  if (!bars?.length || !clock) return bars || [];
  if (tf === "1w") return bars.slice(0, -1);
  const pad = (x) => String(x).padStart(2, "0"), now = `${clock.day}T${pad(Math.floor(clock.minute / 60))}:${pad(clock.minute % 60)}`;
  const end = (d) => {
    if (d.length <= 10) return `${d}T16:00`;
    const m = Math.min(960, minute(d) + (TF_MIN[tf] || 0));
    return `${d.slice(0, 10)}T${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
  };
  let n = bars.length;
  while (n > 0 && end(bars[n - 1].d) > now) n--;
  return n === bars.length ? bars : bars.slice(0, n);
}
