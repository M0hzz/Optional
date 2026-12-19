// What the structure behaviours (structure.js) have been worth: forward moves after each one, in ATRs, against the
// same ticker's own drift over the same days, with behaviours that fired together on correlated tickers counted as
// one try. Pure; tested with node --test; run by scripts/structure_backtest.mjs on real candles.
//
//   forward move   dir × (close h candles later − close of the behaviour's candle) / ATR at that candle
//                  (entry at the close that completes the behaviour: the first moment it is known)
//   baseline       the same ticker's average forward move over the same horizon, from the candles within W
//                  candles either side (leaving out those whose forward window overlaps the pattern's lead-up or the
//                  behaviour's own forward window), in the behaviour's direction: what going that way on those days was worth
//                  anyway (a rising market makes every ▲ look good; this takes that out)
//   edge           forward move − baseline
//   grouping       behaviours of the same kind and direction on the same timeframe, within `gap` candles of the
//                  group's first one, on the same ticker or on tickers whose candle returns correlate at `rho` or
//                  more with one already in it, are one group (one try); the group's edge is its members' average, and the statistics count groups
//   verdict        on the main horizon: WORKS when the 95% range is above 0 and both halves of the period agree;
//                  BACKWARDS when below 0 and both halves agree (it works the other way); NOTHING when the range
//                  sits within ±`flat` ATR of 0 (measured well, no edge); TOO FEW under `minN` groups; else UNCLEAR
export const HORIZONS = [1, 3, 6, 12, 24];
export const OPT = { main: 6, gap: 1, rho: 0.5, minN: 30, flat: 0.15 };   // flat: under 0.15 ATR won't pay for an option's spread
export const PER_DAY = { "1m": 390, "5m": 78, "15m": 26, "30m": 13, "1h": 7, "1d": 1, "1w": 0.2 };
export const windowFor = (tf) => Math.max(50, Math.round(2 * (PER_DAY[tf] || 1)));

// Forward moves in ATRs for every candle and horizon: {h: Float64Array, NaN where unknown}.
export function forwardMoves(bars, atr, H = HORIZONS) {
  const out = {};
  for (const h of H) {
    const f = new Float64Array(bars.length).fill(NaN);
    for (let i = 0; i + h < bars.length; i++) if (atr[i] > 0) f[i] = (bars[i + h].c - bars[i].c) / atr[i];
    out[h] = f;
  }
  return out;
}

// The average of f over [i-W, i+W] leaving out [i-exLo, i+exHi] (at least i itself), ignoring NaN, O(1) per call.
export function windowMean(f) {
  const n = f.length, s = new Float64Array(n + 1), c = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) { const ok = !Number.isNaN(f[i]); s[i + 1] = s[i] + (ok ? f[i] : 0); c[i + 1] = c[i] + (ok ? 1 : 0); }
  const sum = (a, z) => { a = Math.max(0, a); z = Math.min(n, z); return z > a ? [s[z] - s[a], c[z] - c[a]] : [0, 0]; };
  return (i, W, exLo = 0, exHi = 0) => {
    const [ts, tc] = sum(i - W, i + W + 1), [xs, xc] = sum(i - exLo, i + exHi + 1);
    return tc - xc > 0 ? (ts - xs) / (tc - xc) : NaN;
  };
}
// Candles before a behaviour that its pattern looks at (break & hold reads 7 back): the baseline leaves out every
// candle whose forward window runs through them or through the behaviour's own forward window, so the move that
// made the behaviour (and the move that followed it) can't leak into what it's compared with.
export const LEAD = 8;

// One row per behaviour: its forward move, baseline and edge at each horizon. keyOf(e) picks the grouping row
// (default kind and direction).
export const keyKind = (e) => `${e.kind}|${e.dir > 0 ? "up" : "dn"}`;
export function eventRows(sym, tf, bars, atr, events, { H = HORIZONS, keyOf = keyKind, W = windowFor(tf) } = {}) {
  const F = forwardMoves(bars, atr, H), M = Object.fromEntries(H.map((h) => [h, windowMean(F[h])]));
  const rows = [];
  for (const e of events) {
    const raw = {}, base = {}, edge = {};
    for (const h of H) {
      const f = F[h][e.i], b = M[h](e.i, W, LEAD + h, h);
      raw[h] = e.dir * f; base[h] = e.dir * b; edge[h] = Number.isNaN(f) || Number.isNaN(b) ? NaN : e.dir * (f - b);
    }
    rows.push({ sym, tf, d: e.d, i: e.i, kind: e.kind, dir: e.dir, key: keyOf(e), vol: e.vol, place: e.place?.kind, raw, base, edge });
  }
  return rows;
}

// Correlation of candle returns between every pair of tickers, matched by candle time. series: {sym: bars}.
export function correlations(series, minOverlap = 30) {
  const ret = {};
  for (const [s, b] of Object.entries(series)) {
    const m = new Map();
    for (let j = 1; j < b.length; j++) if (b[j - 1].c > 0) m.set(b[j].d, b[j].c / b[j - 1].c - 1);
    ret[s] = m;
  }
  const syms = Object.keys(ret), out = new Map();
  for (let a = 0; a < syms.length; a++) for (let z = a + 1; z < syms.length; z++) {
    const A = ret[syms[a]], Z = ret[syms[z]], xs = [], ys = [];
    for (const [d, x] of A) { const y = Z.get(d); if (y !== undefined) { xs.push(x); ys.push(y); } }
    let r = 0;
    if (xs.length >= minOverlap) {
      const mx = xs.reduce((p, q) => p + q, 0) / xs.length, my = ys.reduce((p, q) => p + q, 0) / ys.length;
      let sxy = 0, sxx = 0, syy = 0;
      for (let k = 0; k < xs.length; k++) { const dx = xs[k] - mx, dy = ys[k] - my; sxy += dx * dy; sxx += dx * dx; syy += dy * dy; }
      r = sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : 0;
    }
    out.set(`${syms[a]}|${syms[z]}`, r); out.set(`${syms[z]}|${syms[a]}`, r);
  }
  return out;
}

// Groups: rows with the same timeframe and key, within `gap` candles (by the timeframe's own candle times across all
// tickers), on the same ticker or correlated ones (corr ≥ rho). Each group: {tf, key, d,
// members, edge: {h: mean of members}}.
export function group(rows, corr, { gap = OPT.gap, rho = OPT.rho } = {}) {
  const times = {};
  for (const r of rows) (times[r.tf] ||= new Set()).add(r.d);
  const index = {};
  for (const [tf, s] of Object.entries(times)) index[tf] = new Map([...s].sort().map((d, k) => [d, k]));
  // Not chained: a group is anchored at its first behaviour, and a later one joins only within `gap` candles of that
  // anchor, so a run of behaviours across many tickers can't snowball into one group spanning many candles.
  const buckets = {}, out = [];
  for (const r of rows) (buckets[`${r.tf}|${r.key}`] ||= []).push(r);
  for (const rs of Object.values(buckets)) {
    const t = (r) => index[r.tf].get(r.d);
    rs.sort((a, b) => t(a) - t(b) || (a.sym < b.sym ? -1 : 1));
    let open = [];
    for (const r of rs) {
      open = open.filter((g) => t(r) - g.t0 <= gap);
      const g = open.find((o) => o.members.some((m) => m.sym === r.sym || (corr.get(`${m.sym}|${r.sym}`) ?? 0) >= rho));
      if (g) g.members.push(r);
      else { const n = { t0: t(r), members: [r] }; open.push(n); out.push(n); }
    }
  }
  return out.map(({ members }) => {
    const H = Object.keys(members[0].edge), edge = {};
    for (const h of H) { const v = members.map((m) => m.edge[h]).filter((x) => !Number.isNaN(x)); edge[h] = v.length ? v.reduce((p, q) => p + q, 0) / v.length : NaN; }
    const d = members.map((m) => m.d).sort()[0];
    return { tf: members[0].tf, key: members[0].key, d, members, edge };
  });
}

// Mean and 95% range of a list. With `blocks` (a label per value), the range treats values in the same block as
// one lump (cluster-robust): groups on the same day share most of their forward window and move together, so
// counting them as independent made the range too narrow (random placebo entries crossed it too often).
export function meanCI(v, blocks = null) {
  const idx = v.map((_, k) => k).filter((k) => !Number.isNaN(v[k])), n = idx.length;
  if (!n) return { n: 0, m: NaN, ci: NaN };
  const m = idx.reduce((p, k) => p + v[k], 0) / n;
  if (n < 2) return { n, m, ci: NaN };
  if (!blocks) {
    const sd = Math.sqrt(idx.reduce((p, k) => p + (v[k] - m) ** 2, 0) / (n - 1));
    return { n, m, ci: 1.96 * sd / Math.sqrt(n) };
  }
  const by = new Map();
  for (const k of idx) by.set(blocks[k], (by.get(blocks[k]) || 0) + (v[k] - m));
  const B = by.size;
  if (B < 2) return { n, m, ci: NaN };
  let ss = 0;
  for (const r of by.values()) ss += r * r;
  return { n, m, ci: 1.96 * Math.sqrt((ss / (n * n)) * (B / (B - 1))), blocks: B };
}
// The block a group's start falls in: its trading day intraday, its week (Monday's date) on daily and weekly.
export function blockOf(tf, d) {
  if (tf !== "1d" && tf !== "1w") return d.slice(0, 10);
  const t = new Date(`${d.slice(0, 10)}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7));
  return t.toISOString().slice(0, 10);
}

// One line per key (or per tf+key when byTf): events, groups, edge at each horizon, the two halves, the verdict.
export function summarize(groups, { H = HORIZONS, main = OPT.main, minN = OPT.minN, flat = OPT.flat, byTf = true } = {}) {
  const lines = new Map();
  for (const g of groups) {
    const k = byTf ? `${g.tf}|${g.key}` : g.key;
    if (!lines.has(k)) lines.set(k, { tf: byTf ? g.tf : "all", key: g.key, groups: [] });
    lines.get(k).groups.push(g);
  }
  const out = [];
  for (const L of lines.values()) {
    const gs = L.groups.slice().sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));
    const at = {};
    const blocks = gs.map((g) => `${g.tf}|${blockOf(g.tf, g.d)}`);
    for (const h of H) at[h] = meanCI(gs.map((g) => g.edge[h]), blocks);
    const mid = Math.floor(gs.length / 2);
    const half = [gs.slice(0, mid), gs.slice(mid)].map((p) => meanCI(p.map((g) => g.edge[main])).m);
    const raw = meanCI(gs.flatMap((g) => g.members.map((m) => m.raw[main]))).m;
    const m = at[main];
    const verdict = m.n < minN ? "TOO FEW"
      : m.m - m.ci > 0 && half.every((x) => x > 0) ? "WORKS"
      : m.m + m.ci < 0 && half.every((x) => x < 0) ? "BACKWARDS"
      : m.m - m.ci > -flat && m.m + m.ci < flat ? "NOTHING"
      : "UNCLEAR";
    out.push({ tf: L.tf, key: L.key, events: gs.reduce((p, g) => p + g.members.length, 0), groups: gs.length, at, half, raw, verdict });
  }
  return out.sort((a, b) => (a.tf === b.tf ? (b.at[main].m || 0) - (a.at[main].m || 0) : a.tf < b.tf ? -1 : 1));
}
