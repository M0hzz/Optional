// The timelapse: every square of the signal board replayed bar by bar, so you can see when each indicator changed
// colour on each timeframe and how long each colour lasted. Pure functions; tested with node --test.
//
// Every indicator only looks back, so its reading at a past bar is exactly what the board would have shown when that
// bar closed. The colours use the board's rule (I.stateOf, with its dead band), and VOL is that bar's volume against
// normal for it (the same time slot on earlier days for intraday bars; the 20 bars before for daily and weekly),
// coloured by the bar's direction.
import * as I from "./ind.js";

export const KEYS = [...I.BOARD];                     // [key, label]
const TF_MIN = { "1m": 1, "5m": 5, "15m": 15, "1h": 60 };
// How many of a timeframe's most recent bars the timelapse shows (indicators warm up on all of them).
export const SHOW = { "1m": 780, "5m": 390, "15m": 260, "1h": 147, "1d": 252, "1w": 156 };

const median = (a) => { const b = a.filter((x) => x > 0).sort((x, y) => x - y); if (!b.length) return null; const h = b.length >> 1; return b.length % 2 ? b[h] : (b[h - 1] + b[h]) / 2; };
const clamp01 = (x) => Math.max(0, Math.min(1, x));

// VOL scores for every bar.
export function volScores(bars, tf) {
  const out = new Array(bars.length).fill(null);
  if (TF_MIN[tf]) {
    const bySlot = new Map();                       // "HH:MM" -> volumes of earlier days, oldest first
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i], slot = b.d.slice(11), seen = bySlot.get(slot) || [];
      const normal = median(seen.slice(-20));
      if (normal && b.v > 0) {
        const rvol = b.v / normal, dir = Math.sign(b.c - b.o);
        out[i] = { s: dir * clamp01((rvol - 1) / 1.5), text: `${rvol.toFixed(1)}× normal volume for ${slot}` };
      }
      seen.push(b.v);
      bySlot.set(slot, seen);
    }
  } else {
    for (let i = 20; i < bars.length; i++) {
      const normal = median(bars.slice(i - 20, i).map((b) => b.v)), b = bars[i];
      if (!normal || !(b.v > 0)) continue;
      const rvol = b.v / normal, dir = Math.sign(b.c - bars[i - 1].c);
      out[i] = { s: dir * clamp01((rvol - 1) / 1.5), text: `${rvol.toFixed(1)}× the volume of the 20 bars before` };
    }
  }
  return out;
}

// The timeline of one timeframe: for each indicator, its colour runs [{state, from, to, i0, i1, peak, text}] over the
// last `show` bars (from/to are bar times; i0/i1 bar indexes into `bars`), and every change, newest first.
export function timeline(bars, tf, show = SHOW[tf] ?? 300) {
  const closes = bars.map((b) => b.c), ind = I.compute(closes), vol = volScores(bars, tf);
  const start = Math.max(21, bars.length - show);
  const runs = Object.fromEntries(KEYS.map(([k]) => [k, []]));
  const prev = {};
  for (let i = 21; i < bars.length; i++) {
    const sc = I.scoresAt(closes, ind, i);
    if (vol[i]) sc.vol = vol[i];
    for (const [k] of KEYS) {
      const v = sc[k];
      if (!v) continue;
      const st = I.stateOf(v.s, prev[k] ?? 0);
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
  changes.sort((a, b) => b.i - a.i || KEYS.findIndex(([k]) => k === a.key) - KEYS.findIndex(([k]) => k === b.key));
  return { runs, changes, start, end: bars.length - 1 };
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
