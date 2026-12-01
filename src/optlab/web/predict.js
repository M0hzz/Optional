// The prediction center: calls on how a ticker will move, cascading from the week to 10 minutes, each judged
// against support and resistance once its time is up. Pure functions; tested with node --test.
//
//   SLOTS    W:2026-11-30 (Monday of the week)  D:2026-12-01  H:2026-12-01T10:30  T:2026-12-01T10:40
//            a week has 5 days, a day 7 hours (the last is 15:30-16:00), an hour 6 ten-minute slots.
//   LOCKING  a call can be changed until its slot starts.
//   JUDGING  only data from before the slot started decides its levels: the nearest resistance above and support
//            below the slot's opening price, found by levels.js on the bars before the start (daily bars for weeks and
//            days, 15-minute bars for hours, 5-minute bars for 10 minutes). Then, from the slot's own bars:
//              RESISTANCE BREAKS       closes above resistance
//              REJECTED AT RESISTANCE  reaches resistance (within half the level tolerance) but closes below it
//              SUPPORT BREAKS          closes below support
//              BOUNCE OFF SUPPORT      reaches support but closes above it
//              VOLUME SPIKE ▲ / ▼      volume at least 2x normal for that slot, and the slot closes up / down
//              CHOP                    none of the above
//            Several can be true at once (a break on heavy volume); a call is a hit if its condition is one of them.
//   CHANCE   how often each condition happened for the same ticker on earlier slots of the same size that started
//            in the same spot (near resistance, near support, or between): the hit rate of a guess with no skill.
//            OPTLAB'S CALL is the most frequent one.
import * as LV from "./levels.js";
import * as V from "./vol.js";

export const CONDITIONS = [
  { id: "breakout", name: "RESISTANCE BREAKS", short: "R BREAK", dir: 1 },
  { id: "reject", name: "REJECTED AT RESISTANCE", short: "R REJECT", dir: -1 },
  { id: "breakdown", name: "SUPPORT BREAKS", short: "S BREAK", dir: -1 },
  { id: "bounce", name: "BOUNCE OFF SUPPORT", short: "S BOUNCE", dir: 1 },
  { id: "surge_up", name: "VOLUME SPIKE ▲", short: "VOL ▲", dir: 1 },
  { id: "surge_down", name: "VOLUME SPIKE ▼", short: "VOL ▼", dir: -1 },
  { id: "chop", name: "CHOP", short: "CHOP", dir: 0 },
];
export const COND = Object.fromEntries(CONDITIONS.map((c) => [c.id, c]));
export const KINDS = { W: "WEEK", D: "DAY", H: "HOUR", T: "10 MIN" };
export const OPEN = 570, CLOSE = 960;
export const HOURS = [570, 630, 690, 750, 810, 870, 930];
const SPIKE = 2;
const MIN_HISTORY = 20;                         // earlier slots needed before a chance figure is given

// ------------------------------------------------------------------ time
export const hm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(Math.round(m % 60)).padStart(2, "0")}`;
const minuteOf = (s) => +s.slice(0, 2) * 60 + +s.slice(3, 5);
export function shiftDay(day, n) {
  const d = new Date(day + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export const mondayOf = (day) => shiftDay(day, -((new Date(day + "T12:00:00Z").getUTCDay() + 6) % 7));
export const weekId = (day) => `W:${mondayOf(day)}`;
// The week a call made now is about: this week on a weekday, next week on a weekend.
export const currentWeek = (clock) => weekId(clock.weekday ? clock.day : shiftDay(clock.day, 2));

export function parse(id) {
  const kind = id[0], rest = id.slice(2);
  if (kind === "W" || kind === "D") return { kind, day: rest, minute: OPEN };
  return { kind, day: rest.slice(0, 10), minute: minuteOf(rest.slice(11)) };
}
export function startOf(id) { const p = parse(id); return { day: p.day, minute: p.minute }; }
export function endOf(id) {
  const p = parse(id);
  if (p.kind === "W") return { day: shiftDay(p.day, 4), minute: CLOSE };
  if (p.kind === "D") return { day: p.day, minute: CLOSE };
  return { day: p.day, minute: Math.min(p.minute + (p.kind === "H" ? 60 : 10), CLOSE) };
}
const before = (a, b) => a.day < b.day || (a.day === b.day && a.minute < b.minute);
// "future" (open for calls), "live" (started, locked) or "done" (over: ready to judge)
export function stateOf(id, clock) {
  const now = { day: clock.day, minute: clock.minute };
  if (before(now, startOf(id))) return "future";
  return before(now, endOf(id)) ? "live" : "done";
}
export function children(id) {
  const p = parse(id);
  if (p.kind === "W") return [0, 1, 2, 3, 4].map((i) => `D:${shiftDay(p.day, i)}`);
  if (p.kind === "D") return HOURS.map((m) => `H:${p.day}T${hm(m)}`);
  if (p.kind === "H") {
    const out = [];
    for (let m = p.minute; m < endOf(id).minute; m += 10) out.push(`T:${p.day}T${hm(m)}`);
    return out;
  }
  return [];
}
export function parentOf(id) {
  const p = parse(id);
  if (p.kind === "D") return weekId(p.day);
  if (p.kind === "H") return `D:${p.day}`;
  if (p.kind === "T") return `H:${p.day}T${hm(HOURS.filter((h) => h <= p.minute).at(-1))}`;
  return null;
}
const DOW = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
export function label(id) {
  const p = parse(id), md = `${+p.day.slice(5, 7)}/${+p.day.slice(8, 10)}`;
  if (p.kind === "W") return `WEEK OF ${md}`;
  if (p.kind === "D") return `${DOW[new Date(p.day + "T12:00:00Z").getUTCDay()]} ${md}`;
  return `${hm(p.minute)}–${hm(endOf(id).minute)}`;
}

// ------------------------------------------------------------------ data for a slot
// d strings sort in time order, so a slot's bars and the bars before it are found by comparing strings.
const keyOf = (pt) => `${pt.day}T${hm(pt.minute)}`;
const median = (a) => { const b = a.filter((x) => x > 0).sort((x, y) => x - y); if (!b.length) return null; const h = b.length >> 1; return b.length % 2 ? b[h] : (b[h - 1] + b[h]) / 2; };

// What judges a slot: its bars, the bars before it for levels, and the normal volume.
//   data: {daily, m5, m15} bar arrays (any may be missing).
export function slotInputs(id, data) {
  const { kind } = parse(id), s = startOf(id), e = endOf(id);
  if (kind === "W" || kind === "D") {
    const daily = data.daily || [];
    const slot = daily.filter((b) => b.d >= s.day && b.d <= e.day);
    const prior = daily.filter((b) => b.d < s.day);
    const per = median(prior.slice(-20).map((b) => b.v));
    return { slot, levelBars: prior, lookback: LV.RANGES["6M"], tolPct: LV.TF_TOL["1d"], normal: per ? per * slot.length : null };
  }
  const m5 = data.m5 || [], sk = keyOf(s), ek = keyOf(e);
  const slot = m5.filter((b) => b.d >= sk && b.d < ek);
  let normal = null;
  const p = V.profile(m5, s.day);
  if (p) {
    normal = 0;
    for (const b of slot) normal += p.slot[(minuteOf(b.d.slice(11)) - OPEN) / 5 | 0] || 0;
    normal ||= null;
  }
  if (kind === "H") {
    return { slot, levelBars: (data.m15 || []).filter((b) => b.d < sk), lookback: LV.TF_RANGES["15m"].set["5D"], tolPct: LV.TF_TOL["15m"], normal };
  }
  return { slot, levelBars: m5.filter((b) => b.d < sk), lookback: LV.TF_RANGES["5m"].set["2D"], tolPct: LV.TF_TOL["5m"], normal };
}

// The levels around a price, from bars before a slot: nearest resistance and support, and the touch tolerance.
export function levelsAt(levelBars, lookback, tolPct, price) {
  if (!levelBars?.length || levelBars.length < 10) return null;
  const lv = LV.findLevels(levelBars, lookback, price, 2, tolPct);
  return { R: lv.resistance[0]?.price ?? null, S: lv.support[0]?.price ?? null, tol: lv.tol };
}

// Where the slot opened relative to its levels: the setup the chance figures are matched on.
export function bucketOf(O, lv) {
  const dR = lv.R != null ? lv.R - O : Infinity, dS = lv.S != null ? O - lv.S : Infinity;
  if (Math.min(dR, dS) > lv.tol) return "mid";
  return dR <= dS ? "near_r" : "near_s";
}

// Which conditions a slot's bars show. `share` (0-1) scales normal volume for a slot still in progress.
export function judge(inp, share = 1) {
  const bars = inp.slot;
  if (!bars.length) return null;
  const O = bars[0].o, C = bars.at(-1).c;
  const H = Math.max(...bars.map((b) => b.h)), L = Math.min(...bars.map((b) => b.l));
  const Vol = bars.reduce((s, b) => s + (b.v || 0), 0);
  const lv = levelsAt(inp.levelBars, inp.lookback, inp.tolPct, O);
  if (!lv) return null;
  const N = inp.normal ? inp.normal * share : null, touch = lv.tol / 2;
  const hit = new Set();
  if (lv.R != null && C > lv.R) hit.add("breakout");
  if (lv.R != null && H >= lv.R - touch && C <= lv.R) hit.add("reject");
  if (lv.S != null && C < lv.S) hit.add("breakdown");
  if (lv.S != null && L <= lv.S + touch && C >= lv.S) hit.add("bounce");
  if (N && Vol >= SPIKE * N && C > O) hit.add("surge_up");
  if (N && Vol >= SPIKE * N && C < O) hit.add("surge_down");
  if (!hit.size) hit.add("chop");
  return { O, H, L, C, V: Vol, N, R: lv.R, S: lv.S, tol: lv.tol, bucket: bucketOf(O, lv), outcome: CONDITIONS.map((c) => c.id).filter((c) => hit.has(c)) };
}

// How a call is going, in words, for a slot still in progress.
export function liveStatus(call, j) {
  if (!j) return { ok: null, text: "waiting for the first bar" };
  const pct = (a, b) => `${a >= b ? "+" : "−"}${Math.abs(100 * (a / b - 1)).toFixed(2)}%`;
  const on = j.outcome.includes(call);
  switch (call) {
    case "breakout": return j.R == null ? { ok: false, text: "no resistance above" } : on ? { ok: true, text: `above ${j.R.toFixed(2)}` } : { ok: false, text: `needs ${pct(j.R, j.C)} to close above ${j.R.toFixed(2)}` };
    case "reject": return j.R == null ? { ok: false, text: "no resistance above" } : on ? { ok: true, text: `touched ${j.R.toFixed(2)}, below it now` } : j.C > j.R ? { ok: false, text: `above ${j.R.toFixed(2)}: breaking, not rejected` } : { ok: false, text: `needs to reach ${j.R.toFixed(2)} (${pct(j.R, j.C)})` };
    case "breakdown": return j.S == null ? { ok: false, text: "no support below" } : on ? { ok: true, text: `below ${j.S.toFixed(2)}` } : { ok: false, text: `needs ${pct(j.S, j.C)} to close below ${j.S.toFixed(2)}` };
    case "bounce": return j.S == null ? { ok: false, text: "no support below" } : on ? { ok: true, text: `touched ${j.S.toFixed(2)}, above it now` } : j.C < j.S ? { ok: false, text: `below ${j.S.toFixed(2)}: breaking, not bouncing` } : { ok: false, text: `needs to reach ${j.S.toFixed(2)} (${pct(j.S, j.C)})` };
    case "surge_up": case "surge_down": {
      const x = j.N ? j.V / j.N : null, dirOk = call === "surge_up" ? j.C > j.O : j.C < j.O;
      return { ok: on, text: x == null ? "no normal volume to compare" : `volume ${x.toFixed(1)}× normal so far, price ${dirOk ? "going your way" : "going the other way"}` };
    }
    default: return on ? { ok: true, text: "no break, no spike yet" } : { ok: false, text: `already ${j.outcome.map((c) => COND[c].short).join(", ")}` };
  }
}

// ------------------------------------------------------------------ chance: how often each condition happens
// The same-size slots before `beforeId` (up to `max`), judged the same way.
export function history(kind, data, beforeId, max = 250) {
  const stop = startOf(beforeId), out = [];
  if (kind === "D") {
    for (const b of (data.daily || []).filter((x) => x.d < stop.day).slice(-max)) out.push(`D:${b.d}`);
  } else if (kind === "W") {
    const weeks = new Set((data.daily || []).filter((x) => x.d < stop.day).map((x) => weekId(x.d)));
    for (const w of weeks) if (before(endOf(w), stop) || endOf(w).day < stop.day) out.push(w);
    out.splice(0, Math.max(0, out.length - Math.min(max, 120)));
  } else {
    const days = [...new Set((data.m5 || []).map((b) => b.d.slice(0, 10)))];
    for (const day of days) {
      for (const h of children(`D:${day}`)) {
        for (const id of kind === "H" ? [h] : children(h)) if (!before(stop, endOf(id))) out.push(id);
      }
    }
  }
  return out;
}

// Rates by setup: {n, all: {cond: p}, near_r: {...}, near_s: {...}, mid: {...}}; probabilities smoothed a little.
export function chances(kind, data, beforeId) {
  const counts = { all: { n: 0 }, near_r: { n: 0 }, near_s: { n: 0 }, mid: { n: 0 } };
  for (const id of history(kind, data, beforeId)) {
    const j = judge(slotInputs(id, data));
    if (!j) continue;
    for (const g of ["all", j.bucket]) {
      counts[g].n++;
      for (const c of j.outcome) counts[g][c] = (counts[g][c] || 0) + 1;
    }
  }
  const rates = {};
  for (const [g, c] of Object.entries(counts)) {
    rates[g] = { n: c.n, p: Object.fromEntries(CONDITIONS.map((x) => [x.id, ((c[x.id] || 0) + 0.5) / (c.n + 1)])) };
  }
  return rates;
}

// The chance of each condition for a slot starting in `bucket`: the setup's own rates when there are enough, else
// all slots'. null when there's too little history to say.
export function chanceFor(rates, bucket) {
  if (!rates || rates.all.n < MIN_HISTORY) return null;
  const g = rates[bucket]?.n >= 15 ? rates[bucket] : rates.all;
  return { n: g.n, p: g.p, setup: g === rates.all ? "all" : bucket };
}
export function optlabCall(ch) {
  if (!ch) return null;
  const [id, p] = Object.entries(ch.p).sort((a, b) => b[1] - a[1])[0];
  return { call: id, p };
}

// The record kept when a slot is over: what happened, your call's chance, optlab's call and whether it hit.
export function verdict(id, call, data, rates) {
  const j = judge(slotInputs(id, data));
  if (!j) return { closed: true };
  const ch = chanceFor(rates, j.bucket), oc = optlabCall(ch);
  return {
    outcome: j.outcome, hit: j.outcome.includes(call), bucket: j.bucket,
    chance: ch ? +ch.p[call].toFixed(4) : null,
    optlab: oc ? { call: oc.call, p: +oc.p.toFixed(4), hit: j.outcome.includes(oc.call) } : null,
    levels: { R: j.R, S: j.S }, ohlc: [j.O, j.H, j.L, j.C].map((x) => +x.toFixed(4)),
  };
}

// ------------------------------------------------------------------ scoring
// From saved calls with results: per timeframe and per condition, your hit rate, a no-skill guess's (the average
// chance of the conditions you called) and optlab's on the same slots.
export function score(entries) {
  const blank = () => ({ n: 0, hits: 0, chance: 0, chanceN: 0, ob: 0, obN: 0 });
  const byKind = Object.fromEntries(Object.keys(KINDS).map((k) => [k, blank()]));
  const byCond = Object.fromEntries(CONDITIONS.map((c) => [c.id, blank()]));
  for (const e of entries) {
    const r = e.result;
    if (!r || r.closed || r.nodata || !e.call) continue;
    for (const g of [byKind[parse(e.slot).kind], byCond[e.call]]) {
      g.n++; g.hits += r.hit ? 1 : 0;
      if (r.chance != null) { g.chance += r.chance; g.chanceN++; }
      if (r.optlab) { g.ob += r.optlab.hit ? 1 : 0; g.obN++; }
    }
  }
  const fin = (g) => ({ n: g.n, you: g.n ? g.hits / g.n : null, chance: g.chanceN ? g.chance / g.chanceN : null,
                        optlab: g.obN ? g.ob / g.obN : null, edge: g.n && g.chanceN ? g.hits / g.n - g.chance / g.chanceN : null });
  return { byKind: Object.fromEntries(Object.entries(byKind).map(([k, g]) => [k, fin(g)])),
           byCond: Object.fromEntries(Object.entries(byCond).map(([k, g]) => [k, fin(g)])) };
}

// Do the calls under a slot point the other way from it? (A week of RESISTANCE BREAKS over mostly falling days.)
export function disagreement(id, calls) {
  const mine = calls[id] && COND[calls[id]].dir;
  if (!mine) return null;
  const kids = children(id).map((k) => calls[k]).filter(Boolean).map((c) => COND[c].dir);
  const against = kids.filter((d) => d === -mine).length;
  return kids.length >= 2 && against > kids.length / 2 ? `${against} of ${kids.length} calls under it point ${mine > 0 ? "down" : "up"}` : null;
}

// ------------------------------------------------------------------ the drawn path
// The week as one line of trading minutes: Monday 09:30 is 0, each day 390 long.
export function weekTime(weekStart, day, minute) {
  const i = Math.round((new Date(day + "T12:00:00Z") - new Date(weekStart + "T12:00:00Z")) / 86400000);
  return i * 390 + Math.min(Math.max(minute - OPEN, 0), 390);
}
// The shape of a call from price P over [t0, t1]: R, S the levels around P; a the slot's typical range.
export function shape(call, P, t0, t1, R, S, a) {
  const at = (f, p) => ({ t: t0 + f * (t1 - t0), p });
  const r = R ?? P + 0.6 * a, s = S ?? P - 0.6 * a;
  switch (call) {
    case "breakout": return [at(0, P), at(0.6, Math.max(r, P) + 0.05 * a), at(1, Math.max(r, P) + 0.5 * a)];
    case "reject": return [at(0, P), at(0.55, Math.max(r, P)), at(1, Math.max(r, P) - 0.6 * a)];
    case "breakdown": return [at(0, P), at(0.6, Math.min(s, P) - 0.05 * a), at(1, Math.min(s, P) - 0.5 * a)];
    case "bounce": return [at(0, P), at(0.55, Math.min(s, P)), at(1, Math.min(s, P) + 0.6 * a)];
    case "surge_up": return [at(0, P), at(0.3, P + 0.8 * a), at(1, P + 1.1 * a)];
    case "surge_down": return [at(0, P), at(0.3, P - 0.8 * a), at(1, P - 1.1 * a)];
    default: return [at(0, P), at(0.25, P + 0.25 * a), at(0.5, P - 0.2 * a), at(0.75, P + 0.15 * a), at(1, P)];
  }
}
// The path your calls draw through a week: the finest calls win (an hour's calls replace its day's shape), each
// day and hour restarting from where the price really opened once it has. Returns one segment per call drawn.
//   calls {id: cond}; openOf(id) -> the real opening price or null; around(kind, P) -> {R, S, a}
//   opts.rebase {t, p}: where the real price is now (t in week-time). The first slot starting at or after it starts
//     there: once new data comes in, what's still ahead follows from where the price really got to.
//   opts.drawn(id, P) -> the price your drawing reaches at the slot's end, for a slot your drawing covers (it draws
//     itself), else null.
export function path(week, calls, P0, openOf, around, opts = {}) {
  const ws = mondayOf(parse(week).day), segs = [];         // any slot can be the root; time is counted from its Monday
  const deep = (id) => !!calls[id] || children(id).some(deep);
  let rebased = !opts.rebase;
  const walk = (id, P) => {
    P = openOf(id) ?? P;
    const s = startOf(id), t0 = weekTime(ws, s.day, s.minute);
    if (!rebased && t0 >= opts.rebase.t) { P = opts.rebase.p; rebased = true; }
    const own = opts.drawn?.(id, P);
    if (own != null) return own;
    const kids = children(id);
    if (kids.some(deep)) { for (const k of kids) P = walk(k, P); return P; }
    if (!calls[id]) return P;
    const e = endOf(id), lv = around(parse(id).kind, P);
    const pts = shape(calls[id], P, t0, weekTime(ws, e.day, e.minute), lv.R, lv.S, lv.a);
    segs.push({ id, call: calls[id], pts });
    return pts.at(-1).p;
  };
  walk(week, P0);
  return segs;
}

// A price path judged against levels the way a real slot is, without volume (a drawn or worked-out line has none):
// closes beyond a level first, then touches (both touched: bounce if it ended up, rejection if down), else chop.
export function judgeShape(O, H, L, C, lv) {
  const touch = (lv.tol ?? 0) / 2;
  if (lv.R != null && C > lv.R) return "breakout";
  if (lv.S != null && C < lv.S) return "breakdown";
  const rej = lv.R != null && H >= lv.R - touch, bnc = lv.S != null && L <= lv.S + touch;
  if (rej && bnc) return C >= O ? "bounce" : "reject";
  if (rej) return "reject";
  if (bnc) return "bounce";
  return "chop";
}

// ------------------------------------------------------------------ drawings
// A drawing is [[t, p], ...] in its week's time (0 = Monday 09:30, 1950 = Friday 16:00), t increasing.
export function valueAt(points, t) {
  if (!points?.length || t < points[0][0] || t > points.at(-1)[0]) return null;
  for (let i = 1; i < points.length; i++) {
    const [t1, p1] = points[i];
    if (t1 >= t) { const [t0, p0] = points[i - 1]; return t1 === t0 ? p1 : p0 + (p1 - p0) * (t - t0) / (t1 - t0); }
  }
  return points.at(-1)[1];
}
// A new stroke replaces the drawing over the time it covers; nothing before `from` (now) changes. Backtracking in a
// stroke is dropped, so the line always moves forward in time.
export function mergeStroke(points, stroke, from = 0) {
  const fwd = [];
  for (const [t, p] of stroke) if (t >= from && t <= 1950 && p > 0 && (!fwd.length || t > fwd.at(-1)[0])) fwd.push([t, p]);
  if (fwd.length < 2) return points || [];
  const a = fwd[0][0], b = fwd.at(-1)[0];
  return [...(points || []).filter(([t]) => t < a || t > b || t < from), ...fwd].sort((x, y) => x[0] - y[0]);
}
// Moving what's ahead of `now` so it starts where the real price is: the ratio to multiply its future points by.
export function rebaseFactor(points, now) {
  if (!points?.length || !now || points.at(-1)[0] <= now.t) return 1;
  const at = valueAt(points, Math.max(now.t, points[0][0]));
  return at > 0 ? now.p / at : 1;
}
// The call your drawing makes on a slot it covers (from close to its start to close to its end, with a few points
// inside), judged against the slot's own levels; null where it doesn't cover the slot. `scale` rebases the prices.
export function fromDrawing(id, points, around, scale = 1) {
  const ws = mondayOf(parse(id).day), s = startOf(id), e = endOf(id);
  const t0 = weekTime(ws, s.day, s.minute), t1 = weekTime(ws, e.day, e.minute), slack = 0.1 * (t1 - t0);
  if (!points?.length || points[0][0] > t0 + slack || points.at(-1)[0] < t1 - slack) return null;
  const inside = points.filter(([t]) => t >= t0 && t <= t1);
  if (inside.length < 3) return null;
  const O = (valueAt(points, t0) ?? inside[0][1]) * scale, C = (valueAt(points, t1) ?? inside.at(-1)[1]) * scale;
  const ps = [O, C, ...inside.map(([, p]) => p * scale)];
  return judgeShape(O, Math.max(...ps), Math.min(...ps), C, around(parse(id).kind, O));
}

// ------------------------------------------------------------------ the cascade: big calls from small ones
const deepHas = (id, calls) => children(id).some((k) => !!calls[k] || deepHas(k, calls));
export const descendants = (id) => children(id).flatMap((k) => [k, ...descendants(k)]);
export function ancestors(id) { const out = []; for (let p = parentOf(id); p; p = parentOf(p)) out.push(p); return out; }
// The bigger slot whose call takes precedence over this one, if any. entries: {id: {call, over}}
export const ruledBy = (id, entries) => ancestors(id).find((a) => entries[a]?.over && entries[a]?.call) || null;

// The price your path has reached at week-time t (P0 before any call).
export function priceAt(segs, t, P0) {
  let p = P0;
  for (const s of segs) {
    const a = s.pts[0], b = s.pts.at(-1);
    if (a.t >= t) break;
    if (b.t <= t) { p = b.p; continue; }
    for (let i = 1; i < s.pts.length; i++) {
      if (s.pts[i].t >= t) { const u = s.pts[i - 1], v = s.pts[i]; return u.p + (v.p - u.p) * (t - u.t) / (v.t - u.t || 1); }
    }
  }
  return p;
}

// What your calls inside a slot add up to: their path is played from the slot's start and judged against the slot's
// own levels the same way a real slot is (closes beyond a level first, then touches, then volume, else chop). A path
// that touches both support and resistance is a bounce if it ends up from where it started, a rejection if down.
// Volume spikes count when at least half the calls inside are spikes the same way. null when nothing inside is called.
//   around(kind, P) -> {R, S, a, tol}
export function rollUp(id, calls, P0, openOf, around) {
  const inside = { ...calls };
  delete inside[id];
  if (!deepHas(id, inside)) return null;
  const segs = path(id, inside, P0, openOf, around);
  const O = openOf(id) ?? P0;
  const pts = [{ p: O }, ...segs.flatMap((s) => s.pts)];
  const C = segs.length ? segs.at(-1).pts.at(-1).p : O;
  const H = Math.max(...pts.map((x) => x.p)), L = Math.min(...pts.map((x) => x.p));
  const lv = around(parse(id).kind, O), lvl = judgeShape(O, H, L, C, lv);
  if (lvl !== "chop") return lvl;
  const leaves = segs.map((s) => s.call), up = leaves.filter((c) => c === "surge_up").length;
  const down = leaves.filter((c) => c === "surge_down").length;
  if (up > down && up * 2 >= leaves.length) return "surge_up";
  if (down > up && down * 2 >= leaves.length) return "surge_down";
  return "chop";
}
