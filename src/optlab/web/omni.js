// The Omni-Console's thinking, with no page in it: every structure behaviour (structure.js) on every timeframe of every
// ticker, graded by what that behaviour has been worth in the backtest (impact.js, written by
// scripts/structure_backtest.mjs --emit), and one read per ticker from the behaviours still in play.
//
//   GRADES  PROVEN    the behaviour's own timeframe, or all timeframes together, read WORKS in the backtest
//                     (and its own timeframe doesn't point the other way)
//           LEANS     not proven, but at least +0.10 ATR the right way, in both halves of the period
//           UNPROVEN  no measurable edge either way (or too few to tell)
//           AGAINST   read BACKWARDS: price has tended to go the OTHER way after it
//   IMPACT  the measured edge (ATRs after 6 candles of its timeframe) times today's ATR: a typical extra move per
//           share, not a promise. Only PROVEN and LEANS have one.
//   LINKED  other timeframes with a behaviour the same way at the same time, counted only when their candle had
//           already closed (what you could know when the alert fired). Shown as context: measured that way, links
//           have NOT added edge (impact.js confluence), so they don't raise the grade.
//   1 MIN   listed only when linked or the 3rd+ of a quick run the same way (as in the timelapse).
import * as B from "./board.js";
import * as ST from "./structure.js";
import { IMPACT } from "./impact.js";

export const TFS = ["1m", "5m", "15m", "30m", "1h", "1d"];
export const TF_MIN = { "1m": 1, "5m": 5, "15m": 15, "30m": 30, "1h": 60 };
export const TF_LABEL = { "1m": "1 MIN", "5m": "5 MIN", "15m": "15 MIN", "30m": "30 MIN", "1h": "1 HOUR", "1d": "DAILY" };
export const RECENT = { "1m": 90, "5m": 36, "15m": 16, "30m": 10, "1h": 10, "1d": 8 };   // candles back to list
export const LEAN = 0.1;
export const TIERS = ["proven", "against", "leans", "unproven"];
export const TIER_WORD = { proven: "PROVEN", leans: "LEANS", unproven: "UNPROVEN", against: "AGAINST" };

const usable = (r) => r && r.verdict !== "TOO FEW";
const edgeOf = (r, h) => (r?.e?.[h] == null ? null : r.e[h]);

// The grade for one behaviour on one timeframe, and the backtest row it rests on.
export function grade(tf, kind, dir, I = IMPACT) {
  const h = I.main, k = `${kind}|${dir > 0 ? "up" : "dn"}`, own = I.tf[`${tf}|${k}`], all = I.all[k];
  const out = (tier, r, where) => ({ tier, where, edge: r ? edgeOf(r, h) : null, ci: r?.ci ?? null, n: r?.n ?? 0, verdict: r?.verdict ?? null, h });
  const ownSays = usable(own) ? Math.sign(edgeOf(own, h) || 0) : 0;
  if (own?.verdict === "BACKWARDS") return out("against", own, "tf");
  if (own?.verdict === "WORKS") return out("proven", own, "tf");
  if (all?.verdict === "WORKS" && ownSays >= 0) return out("proven", all, "all");
  if (all?.verdict === "BACKWARDS" && ownSays <= 0) return out("against", all, "all");
  const r = usable(own) ? own : usable(all) ? all : null;
  if (r && edgeOf(r, h) >= LEAN && r.half.every((x) => x != null && x > 0)) return out("leans", r, r === own ? "tf" : "all");
  return out("unproven", r || own || all || null, r === own ? "tf" : r ? "all" : null);
}

// "6 days", "30 min", "1.5 hours": how long the measured horizon is on a timeframe
export function horizonText(tf, h = IMPACT.main) {
  if (!TF_MIN[tf]) return `${h} ${tf === "1w" ? "weeks" : "days"}`;
  const m = TF_MIN[tf] * h;
  return m < 60 ? `${m} min` : `${+(m / 60).toFixed(1)} hour${m === 60 ? "" : "s"}`;
}

// For each curated behaviour: the timeframes linked to it whose candle had closed by the time its own did.
export function knownLinks(cur) {
  return cur.map((c) => [...new Set(c.links.filter((j) => cur[j].span[1] <= c.span[1]).map((j) => cur[j].tf))]
    .sort((a, b) => ST.TF_RANK[b] - ST.TF_RANK[a]));
}

// For each 1-minute behaviour: how many in a row the same way it ends (each within CURATE.gap minutes), counting only
// itself and the ones before it, so a run is known when its 3rd behaviour fires, not before.
export function runSoFar(cur, gap = ST.CURATE.gap) {
  const run = cur.map(() => 0);
  const ones = cur.map((c, k) => k).filter((k) => cur[k].tf === "1m").sort((a, b) => cur[a].span[1] - cur[b].span[1]);
  ones.forEach((k, p) => {
    let n = 1;
    for (let q = p - 1; q >= 0; q--) {
      const a = cur[ones[q]], b = cur[ones[q + 1]];
      if (a.dir !== cur[k].dir || b.span[1] - a.span[1] > gap) break;
      n++;
    }
    run[k] = n;
  });
  return run;
}

export const KEEP_BARS = 700;      // enough for levels (LOOK), warm-up and a whole 1-minute session; scanning less is quicker

// The behaviours on one timeframe's closed candles (cached by the last closed candle: nothing changes until a new one).
function scanTf(tf, raw, clock, cache, key) {
  const bars = ST.closedOnly(raw, tf, clock).slice(-KEEP_BARS), n = bars.length;
  if (n < 40) return [];
  const sig = `${n}|${bars[n - 1].d}|${bars[n - 1].c}`, hit = cache?.get(key);
  if (hit?.sig === sig) return hit.evs;
  const cb = B.computeBoard(bars);
  const evs = ST.scan(bars, tf, { cb, from: Math.max(25, n - RECENT[tf]) })
    .map((e) => ({ ...e, tf, age: n - 1 - e.i, atr: cb.atr[e.i], price: bars[e.i].c }));
  cache?.set(key, { sig, evs });
  return evs;
}

// Every recent behaviour of one ticker. byTf: {tf: bars}; clock: {day, minute} (New York); cache: an optional Map
// kept between calls.
export function analyze(sym, byTf, clock, I = IMPACT, cache = null) {
  const evs = [];
  for (const tf of TFS) if (byTf[tf]?.length) evs.push(...scanTf(tf, byTf[tf], clock, cache, `${sym}|${tf}`));
  const cur = ST.curate(evs), links = knownLinks(cur), run = runSoFar(cur);
  return cur.map((c, k) => {
    const e = evs[k], g = grade(e.tf, e.kind, e.dir, I), sure = g.tier === "proven" || g.tier === "leans";
    return {
      id: `${sym}|${e.tf}|${e.d}|${e.kind}|${e.dir}`, sym, tf: e.tf, d: e.d, at: c.span[1], kind: e.kind, dir: e.dir,
      word: e.word, place: e.place ? ST.placeText(e.place) : "", vol: e.vol ?? null, age: e.age, inPlay: e.age < g.h,
      price: e.price, atr: e.atr ?? null, grade: g,
      impact: sure && g.edge != null && e.atr ? g.edge * e.atr : null,
      with: links[k], run: run[k], shown: e.tf !== "1m" || links[k].length > 0 || run[k] >= ST.CURATE.run,
    };
  }).sort((a, b) => b.at - a.at || ST.TF_RANK[b.tf] - ST.TF_RANK[a.tf]);
}

// One read per ticker from its behaviours still in play (younger than the measured horizon): PROVEN counts its edge,
// LEANS half of it, AGAINST its edge for the OTHER way. Unproven behaviours are listed but carry no weight.
export function readTicker(alerts) {
  const live = alerts.filter((a) => a.inPlay && a.shown);
  let up = 0, dn = 0;
  const parts = [];
  for (const a of live) {
    const g = a.grade, e = Math.abs(g.edge || 0);
    const w = g.tier === "proven" ? e : g.tier === "leans" ? e / 2 : g.tier === "against" ? e : 0;
    if (!w) continue;
    const d = g.tier === "against" ? -a.dir : a.dir;
    if (d > 0) up += w; else dn += w;
    parts.push({ a, d, w });
  }
  parts.sort((p, q) => q.w - p.w);
  const tot = up + dn, proven = parts.some((p) => p.a.grade.tier === "proven");
  let state, dir = 0;
  if (!tot) state = live.length ? "UNPROVEN ONLY" : "QUIET";
  else if (Math.min(up, dn) >= 0.3 * tot) state = "MIXED";
  else { dir = up > dn ? 1 : -1; state = `${proven ? "BACKED" : "LEANS"} ${dir > 0 ? "UP" : "DOWN"}`; }
  return { state, dir, up, dn, score: up - dn, parts, live: live.length, proven };
}

// Which alerts are news: shown, not seen before, and from the latest closed candle (older ones found late are logged
// quietly). `seen` is a Set of ids; it is updated.
export function fresh(alerts, seen, first = false) {
  const out = [];
  for (const a of alerts) {
    if (seen.has(a.id)) continue;
    seen.add(a.id);
    if (!first && a.shown && a.age <= 1) out.push(a);
  }
  return out;
}

// Whether an alert is loud enough to pop up, by the chosen floor ("proven", "leans" or "all"); AGAINST always counts
// with PROVEN, since a behaviour that has gone the other way is worth a warning.
export function loud(a, floor = "proven") {
  const t = a.grade.tier;
  if (floor === "all") return true;
  if (t === "proven" || t === "against") return true;
  return floor === "leans" && t === "leans";
}

// Room to run: is there space for the expected move before the next level in its direction? lv: {support:[{price}],
// resistance:[{price}]} nearest first (levels.js). A reality check shown beside the grade, not part of it (not backtested).
export function room(dir, price, impact, lv) {
  if (impact == null || price == null || !dir) return null;
  const lvl = dir > 0 ? lv?.resistance?.[0]?.price : lv?.support?.[0]?.price;
  const side = dir > 0 ? "R" : "S", need = Math.abs(impact);
  if (lvl == null) return { kind: "open", side, need, level: null, dist: null };
  const dist = Math.abs(lvl - price);
  return { kind: dist < need ? "blocked" : "room", side, need, level: lvl, dist };
}

// Tickers ordered by how strongly their read leans (either way), the rest keeping their order.
export function order(syms, reads) {
  const w = (s) => Math.abs(reads.get(s)?.score || 0);
  return syms.map((s, k) => [s, k]).sort((a, b) => w(b[0]) - w(a[0]) || a[1] - b[1]).map(([s]) => s);
}
