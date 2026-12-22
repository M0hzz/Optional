// STRUCTURE: where price is among the places that matter, and what it just did at one. Not a colour: a place and a
// behaviour. Pure functions; tested with node --test.
//
// PLACES, from the candles before the one being read (so a candle never makes the level it's judged against):
//   level    swing support/resistance on this timeframe (levels.js findLevels, the chart's own range)
//   demand   an unbroken demand zone, supply an unbroken supply zone (board.js computeBoard)
//   VAH VAL  the edges of the value area: where 70% of the last 100 candles' volume traded (POC: the busiest price)
//   OR       intraday: the opening range, 09:30-10:00's high and low (from 10:00, on a day with its 09:30 candle)
//   PD       intraday: the previous session's high and low (and its close, for gaps)
// BEHAVIOURS at a place, read when the candle that completes them closes:
//   failed break   closed beyond it, then back on the original side within 3 candles   (go the way it came back)
//   break & hold   two closes beyond it after sitting on the other side                  (go with the break)
//   retest held    after a break & hold, came back to it and pushed away again           (go with the break)
//   rejection      a wick into it, closed back out at least a quarter ATR away, on a candle at least half an ATR
//                  from high to low                                                       (go away from it)
//   back in value  two closes outside the value area, then two back inside                (toward the far edge)
//   gap held       a gap of 1%+ still beyond the open's side at 10:00, unfilled          (go with the gap)
//   gap filled     a gap of 1%+ came back to the previous close                           (information)
// Each behaviour says which way it points (dir), the place, and the candle's volume against the 20 before it.
// Places carry ids (a drifting level keeps its id; cooldowns key on it), and every multi-candle pattern is judged
// against the place as it stood when the pattern started (the tracker's history). Session places use 09:30-16:00 only.
import * as B from "./board.js";
import { findLevels, TF_TOL } from "./levels.js";

export const LOOK = { "1m": 390, "5m": 156, "15m": 130, "30m": 130, "1h": 147, "1d": 126, "1w": 52 };   // candles for levels
const TF_MIN = { "1m": 1, "5m": 5, "15m": 15, "30m": 30, "1h": 60 };
export const S = { band: 0.15, at: 0.3, away: 0.25, push: 0.5, minBar: 0.5, gap: 1, cool: 6, near: 4, keep: 20, warm: 60 };   // ATRs; gap %; cool, keep, warm in candles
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

// The places known when candle i opens (built from candles up to i-1). Each has a stable `id` once it has been
// through a tracker (see track()); zones, the value area and the session places have ids by what they are.
const regular = (m) => m >= 570 && m < 960;                     // the regular session, 09:30 to 16:00
export function placesAt(bars, tf, cb, i) {
  const out = [], prev = bars[i - 1];
  if (!prev) return { list: out, atr: 0 };
  const a = cb.atr[i - 1] || 0;
  // swing levels on this timeframe (ids come from the tracker: a level drifts as touches are added)
  const lv = findLevels(bars.slice(0, i), LOOK[tf] || 150, prev.c, 6, TF_TOL[tf] ?? 0.004);
  for (const l of lv.levels.filter((x) => x.touches >= 2)) out.push({ kind: "level", name: `level (${l.touches} touch${l.touches === 1 ? "" : "es"})`, price: l.price, touches: l.touches });
  // unbroken zones at that moment
  cb.created.forEach((z, k) => {
    if (z.born > i - 1 || (z.brokeAt != null && z.brokeAt <= i - 1) || (z.dropped != null && z.dropped <= i - 1)) return;
    out.push({ kind: z.kind, id: `Z${k}`, name: `${z.kind} zone`, price: (z.top + z.bottom) / 2, lo: z.bottom, hi: z.top });
  });
  // the value area
  const vah = cb.frvp?.vah[i - 1], val = cb.frvp?.val[i - 1], poc = cb.frvp?.poc[i - 1];
  if (vah != null) out.push({ kind: "VAH", id: "VAH", name: "value high", price: vah }, { kind: "VAL", id: "VAL", name: "value low", price: val });
  // intraday, regular session only: the opening range and the previous session
  if (TF_MIN[tf] && TF_MIN[tf] <= 30 && regular(minute(bars[i].d))) {
    const day = bars[i].d.slice(0, 10);
    let s = i - 1, first = i;
    for (; s >= 0 && bars[s].d.slice(0, 10) === day; s--) if (regular(minute(bars[s].d))) first = s;
    const opened = first < i ? minute(bars[first].d) === 570 : minute(bars[i].d) === 570;   // the day has its 09:30 candle
    if (opened && minute(bars[i].d) >= 600 && first < i) {
      let hi = -Infinity, lo = Infinity;
      for (let j = first; j < i && minute(bars[j].d) < 600; j++) if (regular(minute(bars[j].d))) { hi = Math.max(hi, bars[j].h); lo = Math.min(lo, bars[j].l); }
      if (hi > -Infinity) out.push({ kind: "OR high", id: `ORH|${day}`, name: "opening-range high", price: hi }, { kind: "OR low", id: `ORL|${day}`, name: "opening-range low", price: lo });
    }
    while (s >= 0 && !regular(minute(bars[s].d))) s--;           // the previous session's last regular candle
    if (s >= 0) {
      const pday = bars[s].d.slice(0, 10);
      let hi = -Infinity, lo = Infinity;
      for (let j = s; j >= 0 && bars[j].d.slice(0, 10) === pday; j--) if (regular(minute(bars[j].d))) { hi = Math.max(hi, bars[j].h); lo = Math.min(lo, bars[j].l); }
      out.push({ kind: "PD high", id: `PDH|${pday}`, name: "yesterday's high", price: hi }, { kind: "PD low", id: `PDL|${pday}`, name: "yesterday's low", price: lo });
      if (opened) out.push({ kind: "PD close", id: `PDC|${pday}`, name: "yesterday's close", price: bars[s].c, first: first < i ? first : i });
    }
  }
  return { list: out, atr: a, poc, vah, val, tol: lv.tol };
}

// Which side of a place a close is on: +1 above, -1 below, 0 within its band.
function sideOf(c, p, band) {
  const lo = (p.lo ?? p.price) - band, hi = (p.hi ?? p.price) + band;
  return c > hi ? 1 : c < lo ? -1 : 0;
}

// The tracker: gives every place an id that survives small drift, and remembers each place as it was at every
// candle, so a pattern over several candles is judged against the place as it stood when the pattern started.
//   levels   matched to the nearest level seen in the last S.keep candles within half the level tolerance
//            (findLevels merges swings closer than that tolerance, so two real levels are never that close)
//   breaks   the last break & hold at each place: its candle, direction and the place locked at that moment
export function tracker() { return { levels: [], next: 1, hist: new Map(), breaks: new Map() }; }
export function track(T, bars, tf, cb, i) {
  const P = placesAt(bars, tf, cb, i), a = P.atr;
  const tol = 0.5 * (P.tol || 0);
  const lv = P.list.filter((p) => p.kind === "level"), used = new Set();
  const pairs = [];
  for (const p of lv) for (const t of T.levels) if (i - t.seen <= S.keep && Math.abs(p.price - t.price) <= tol) pairs.push([Math.abs(p.price - t.price), p, t]);
  pairs.sort((x, y) => x[0] - y[0]);
  for (const [, p, t] of pairs) if (!p.id && !used.has(t)) { p.id = t.id; used.add(t); t.price = p.price; t.seen = i; }
  for (const p of lv) if (!p.id) { p.id = `L${T.next++}`; T.levels.push({ id: p.id, price: p.price, seen: i }); }
  T.levels = T.levels.filter((t) => i - t.seen <= S.keep);
  for (const p of P.list) {
    if (!T.hist.has(p.id)) T.hist.set(p.id, new Map());
    const h = T.hist.get(p.id);
    h.set(i, { ...p, a, band: S.band * a });
    if (h.size > 60) h.delete(h.keys().next().value);
  }
  return P;
}
const refAt = (T, id, j) => T.hist.get(id)?.get(j) || null;

// The behaviours completed by candle i, one per kind and direction (the strongest place; others in `also`).
// T: a tracker that has seen the candles before i (scan() does this); without one, it warms one up itself.
export function eventsAt(bars, tf, cb, i, T = null) {
  if (!T) { T = tracker(); for (let j = Math.max(25, i - S.warm); j < i; j++) track(T, bars, tf, cb, j); }
  const P = track(T, bars, tf, cb, i), b = bars[i], a = P.atr;
  if (!b || !(a > 0) || i < 25) return [];
  const out = [];
  let vs = 0;
  for (let j = i - 20; j < i; j++) vs += bars[j].v || 0;
  const vol = vs > 0 ? (b.v || 0) / (vs / 20) : null;
  const add = (kind, dir, p) => out.push({ i, d: b.d, kind, dir, place: p, vol, word: word(kind, dir) });
  const edge = (ref, dir) => (dir > 0 ? (ref.hi ?? ref.price) : (ref.lo ?? ref.price));
  for (const p of P.list) {
    if (p.kind === "PD close") continue;
    // failed break: settled on one side (2 closes), left it at candle k, closed beyond, and is back now, within
    // 3 candles. Every close is judged against the place as it stood at k.
    let done = false;
    for (let k = i - 1; k >= i - 3 && !done; k--) {
      const ref = refAt(T, p.id, k);
      if (!ref) continue;
      const s = (j) => sideOf(bars[j].c, ref, ref.band), si = s(i);
      if (si === 0 || s(k - 1) !== si || s(k - 2) !== si || s(k) === si) continue;
      let beyond = false, back = false;
      for (let j = k; j < i; j++) { const x = s(j); if (x === -si) beyond = true; if (x === si) back = true; }
      if (beyond && !back) { add("failed-break", si, ref); done = true; }
    }
    if (done) continue;
    // break & hold: two closes beyond after at least 3 of the 6 before on the other side, against the place at the
    // first close beyond. Remembered for the retest.
    const r1 = refAt(T, p.id, i - 1);
    if (r1) {
      const s = (j) => sideOf(bars[j].c, r1, r1.band), si = s(i);
      if (si !== 0 && s(i - 1) === si && s(i - 2) !== si) {
        let other = 0;
        for (let j = i - 7; j <= i - 2; j++) if (s(j) === -si) other++;
        if (other >= 3) { T.breaks.set(p.id, { k: i - 1, dir: si, ref: r1 }); add("break-hold", si, r1); continue; }
      }
    }
    // retest held: after that break & hold (within 20 candles, never closed back through), a wick back to the
    // place within the last 5 candles, and now a close half an ATR away. All against the place at the break.
    const br = T.breaks.get(p.id);
    if (br && i - br.k <= 20 && br.k < i - 2) {
      const ref = br.ref, si = br.dir, s = (j) => sideOf(bars[j].c, ref, ref.band);
      let failed = false;
      for (let j = br.k; j <= i; j++) if (s(j) === -si) failed = true;
      if (failed) T.breaks.delete(p.id);
      else {
        const away = (j) => si * (bars[j].c - edge(ref, si));
        let touched = false;
        for (let j = Math.max(br.k + 1, i - 5); j < i; j++) if (si * ((si > 0 ? bars[j].l : bars[j].h) - edge(ref, si)) <= ref.band) touched = true;
        if (touched && away(i) >= S.push * ref.a && away(i - 1) < S.push * ref.a) { add("retest-held", si, ref); continue; }
      }
    }
    // rejection (one candle, the place as it is now): came from one side, a wick into the place, closed back out a
    // quarter ATR away, the wick at least half the candle, and the candle at least S.minBar ATR from high to low
    const pi = refAt(T, p.id, i), s1 = sideOf(bars[i - 1].c, pi, pi.band);
    if (s1 !== 0 && sideOf(b.c, pi, pi.band) === s1 && b.h - b.l >= S.minBar * a) {
      const into = s1 > 0 ? b.l <= edge(pi, 1) + pi.band : b.h >= edge(pi, -1) - pi.band;
      const backOut = s1 * (b.c - edge(pi, s1)) >= S.away * a;
      const wick = s1 > 0 ? Math.min(b.o, b.c) - b.l : b.h - Math.max(b.o, b.c);
      if (into && backOut && wick >= 0.5 * (b.h - b.l)) add("rejection", s1, pi);
    }
  }
  // back in value: two closes outside on one side, then two inside, against the value area as it was 3 candles ago
  const vh = refAt(T, "VAH", i - 3), vl = refAt(T, "VAL", i - 3);
  if (vh && vl) {
    const pos = (j) => (bars[j].c > vh.price ? 1 : bars[j].c < vl.price ? -1 : 0);
    const u = pos(i - 2);
    if (u !== 0 && pos(i - 3) === u && pos(i - 1) === 0 && pos(i) === 0)
      add("reentry", -u, { kind: u > 0 ? "VAH" : "VAL", id: "VA", name: "value area", price: u > 0 ? vh.price : vl.price, lo: vl.price, hi: vh.price });
  }
  // gaps (intraday, regular session, a day that opened at 09:30)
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

// Every behaviour from candle `from` to the last. The tracker starts S.warm candles earlier so places already have
// their ids and history at `from`. Cooldown: the same behaviour, same direction, at the same place (by id) only
// once in S.cool candles.
export function scan(bars, tf, { cb = B.computeBoard(bars), from = 25, to = bars.length - 1 } = {}) {
  const events = [], last = new Map(), T = tracker();
  for (let i = Math.max(25, from - S.warm); i <= to; i++) {
    const evs = eventsAt(bars, tf, cb, i, T);
    if (i < from) continue;
    for (const e of evs) {
      const k = `${e.kind}|${e.dir}|${e.place.id}`;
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

// ---------------------------------------------------------------- which behaviours to list (timelapse)
// Longer timeframes matter more (rank 1 for 1 minute up to 7 for weekly). A 1-minute behaviour is listed only when
// something backs it up:
//   with     a behaviour pointing the same way on another timeframe whose candle overlaps it in time (give or take
//            CURATE.near minutes), e.g. a 1-minute FAILED BREAK DOWN inside the 5-minute candle that BROKE ABOVE;
//            intraday timeframes only (5 minutes to 1 hour): a daily candle spans the whole session
//   in a run CURATE.run or more 1-minute behaviours in a row pointing the same way, each within CURATE.gap minutes
//            of the one before
// Every timeframe gets its `with` list too (confluence), and `rank` for sorting and styling.
export const TF_RANK = { "1m": 1, "5m": 2, "15m": 3, "30m": 4, "1h": 5, "1d": 6, "1w": 7 };
export const CURATE = { near: 5, run: 3, gap: 5 };
const dayMin = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 60000;
// A candle's time span in minutes since 1970 (New York clock): intraday from its start for its length, daily the
// session 09:30-16:00, weekly Monday 09:30 to Friday 16:00 of its week.
export function spanOf(d, tf) {
  if (TF_MIN[tf]) { const s = dayMin(d) + minute(d); return [s, Math.min(s + TF_MIN[tf], dayMin(d) + 960)]; }
  if (tf === "1w") return [dayMin(d) + 570, dayMin(d) + 4 * 1440 + 960];
  return [dayMin(d) + 570, dayMin(d) + 960];
}
export function curate(events, opt = CURATE) {
  const out = events.map((e) => ({ ...e, rank: TF_RANK[e.tf] || 0, span: spanOf(e.d, e.tf), with: [], links: [], run: 0 }));
  for (let a = 0; a < out.length; a++) for (let b = a + 1; b < out.length; b++) {
    const x = out[a], y = out[b];
    if (x.tf === y.tf || x.dir !== y.dir) continue;
    if ((x.tf === "1m" && !TF_MIN[y.tf]) || (y.tf === "1m" && !TF_MIN[x.tf])) continue;   // a whole day is too wide to call 1 minute "in sync
    if (x.span[0] - opt.near < y.span[1] && y.span[0] - opt.near < x.span[1]) {
      if (!x.with.includes(y.tf)) x.with.push(y.tf);
      if (!y.with.includes(x.tf)) y.with.push(x.tf);
      x.links.push(b); y.links.push(a);
    }
  }
  // runs of 1-minute behaviours the same way
  const ones = out.filter((e) => e.tf === "1m").sort((p, q) => p.span[1] - q.span[1]);
  for (let k = 0; k < ones.length;) {
    let z = k;
    while (z + 1 < ones.length && ones[z + 1].dir === ones[k].dir && ones[z + 1].span[1] - ones[z].span[1] <= opt.gap) z++;
    if (z - k + 1 >= opt.run) for (let j = k; j <= z; j++) ones[j].run = z - k + 1;
    k = z + 1;
  }
  for (const e of out) {
    e.with.sort((p, q) => TF_RANK[q] - TF_RANK[p]);
    e.keep = e.tf !== "1m" || e.with.length > 0 || e.run > 0;
  }
  return out;
}

// Linked behaviours as groups, for the timelapse list: the longest-timeframe listed behaviour anchors a group and takes
// the listed behaviours on other timeframes that it is linked to directly (same way, overlapping in time). Anchored,
// not chained, so a busy stretch can't snowball into one group; intraday only (a daily candle would swallow the day:
// daily and weekly rows stay on their own and keep their "with" tags). Members sorted longest timeframe first.
export function linkGroups(cur) {
  const time = (e) => e.span[1];
  const order = cur.map((_, k) => k).filter((k) => cur[k].keep).sort((a, b) => cur[b].rank - cur[a].rank || time(cur[b]) - time(cur[a]));
  const taken = new Set(), groups = [];
  for (const k of order) {
    if (taken.has(k)) continue;
    taken.add(k);
    const mem = [k];
    if (TF_MIN[cur[k].tf]) for (const j of cur[k].links) if (!taken.has(j) && cur[j].keep && TF_MIN[cur[j].tf]) { taken.add(j); mem.push(j); }
    const members = mem.map((j) => cur[j]).sort((a, b) => b.rank - a.rank || time(b) - time(a));
    groups.push({ members, dir: cur[k].dir, rank: cur[k].rank, from: Math.min(...members.map((e) => e.span[0])), to: Math.max(...members.map(time)) });
  }
  return groups;
}
