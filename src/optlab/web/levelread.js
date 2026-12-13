// The level read: one note per ticker about what price is doing at support and resistance, decided on the higher
// timeframes' trend (30-minute and 1-hour bars), with the 1-15 minute lines only as a check. Pure; tested.
//
// Levels   support and resistance on the chosen timeframe (the tab's; 1 hour by default), from its own bars over its
//          own lookback (levels.js findLevels: swing highs and lows merged within a tolerance; each swing is a
//          touch). A 15-minute chart has different levels from a 1-hour one. A level that another timeframe (5m, 15m,
//          30m, 1h, daily) also has is SHARED, marked with a star: both touched 2 or more times, within 0.15%.
// Events   watched on the next finer timeframe (1h levels on 30m bars, 30m on 15m, 15m on 5m, 5m on 1m, daily on
//          1h) over its last 8 bars. A level's ROLE is the side price started that window on: above it, it is
//          support; below it, resistance. Then, with a band around the level of a quarter of that ATR:
//            TESTING      price is inside the band now, or touched it and hasn't left by a bounce's distance
//            BROKE        a close beyond the band, and price still on the far side
//            BOUNCE       support touched (or closed under, then reclaimed) and price is back up by at least half
//                         an ATR (twice the band at least)
//            FAILED       the same for resistance: touched or poked above, then turned back down: a failed break
//          A break is CONFIRMED when a finished bar of the levels' own timeframe closes beyond the band after it.
// Odds     for a level being tested (or the nearest one when nothing is), the chance it breaks: how far price gets
//          past it (three bands) before it gets the same distance back the other way. Checked walk-forward on 1-hour
//          levels and a month of bars for 47 tickers (about 2,000 tests, scripts/level_backtest.mjs):
//          about 48% broke, and no reason moved that by much on tickers held out of the fit. A test is close to a
//          coin flip, so the chance is kept between 25% and 75% and the reasons are small, fitted nudges:
//            price already outside the 1-hour value area on the break side   +0.25   (on the far side -0.2)
//            the 1-hour trend pointing away from the level                    -0.4    (into it: +0.05, nearly always)
//            the 30-minute trend pointing away                                -0.2
//            a quiet session (RVOL on 30m under 0.8x)                          -0.2
//            price inside a supply or demand zone at the level                +0.2 when it is the zone of the side
//                                                                              under attack (a zone being eaten into)
//            tested 3 or more times in the window                             -0.2    (worn tests held more often)
//          The trend pointing INTO the level says little: price that reaches support has nearly always been falling.
import { findLevels, atr, TF_TOL, TF_RANGES, rangeBars } from "./levels.js";
import { readBoard, computeBoard, withPrice, volumeProfile } from "./board.js";

export const LR = { window: 8, bandAtr: 0.25, bandMinPct: 0.001, bounceAtr: 0.5, nearAtr: 3 };

// 15-minute bars paired into 30-minute ones (09:30, 10:00, ... within each session).
export function to30m(bars) {
  const out = [];
  let key = null;
  for (const b of bars) {
    if (!b.d || b.d.length <= 10) continue;
    const m = +b.d.slice(11, 13) * 60 + +b.d.slice(14, 16), k = `${b.d.slice(0, 10)}|${Math.floor((m - 570) / 30)}`;
    if (k === key) {
      const o = out[out.length - 1];
      o.h = Math.max(o.h, b.h); o.l = Math.min(o.l, b.l); o.c = b.c; o.v = (o.v || 0) + (b.v || 0);
    } else {
      const slot = 570 + 30 * Math.floor((m - 570) / 30), pad = (x) => String(x).padStart(2, "0");
      out.push({ d: `${b.d.slice(0, 10)}T${pad(Math.floor(slot / 60))}:${pad(slot % 60)}`, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v || 0 });
      key = k;
    }
  }
  return out;
}

// Up, down or flat from several TREND verdicts, and whether they all agree.
export function combine(tones) {
  const t = tones.filter(Boolean), sum = t.reduce((a, x) => a + (x === "up" ? 1 : x === "down" ? -1 : 0), 0);
  const bias = sum > 0 ? "up" : sum < 0 ? "down" : "flat";
  return { bias, strong: t.length > 0 && t.every((x) => x === bias) };
}

// What one level is doing on these bars (oldest first), or null when price hasn't been near it in the window.
// {kind, role, at (bar index), falseBreak?, wick?, tests}
export function classify(bars, L, band, bounceDist, K = LR.window) {
  const n = bars.length;
  if (n < K + 2) return null;
  let s = n - 1 - K;
  while (s > 0 && Math.abs(bars[s].c - L) <= band) s--;              // start where price was clearly on one side
  if (Math.abs(bars[s].c - L) <= band) return null;
  const role = bars[s].c > L ? "support" : "resistance", sign = role === "support" ? 1 : -1;
  let firstBreak = -1, lastBeyond = -1, lastTouch = -1, wick = false, tests = 0, inTouch = false;
  for (let j = s + 1; j < n; j++) {
    const b = bars[j], x = sign * (b.c - L), ext = sign * ((role === "support" ? b.l : b.h) - L);
    if (x < -band) { if (firstBreak < 0) firstBreak = j; lastBeyond = j; }
    if (ext <= band) { lastTouch = j; if (!inTouch) tests++; inTouch = true; } else inTouch = false;
    if (ext < -band && x >= -band) wick = true;
  }
  const xn = sign * (bars[n - 1].c - L);
  if (firstBreak >= 0) {
    if (xn < -band) return { kind: role === "support" ? "support-broke" : "resistance-broke", role, at: firstBreak, tests };
    if (xn >= bounceDist || (xn > band && lastBeyond < n - 1)) return { kind: role === "support" ? "support-bounce" : "resistance-failed", role, at: lastBeyond, falseBreak: true, tests };
    return { kind: role === "support" ? "support-test" : "resistance-test", role, at: lastBeyond, tests };
  }
  if (lastTouch < 0) return null;
  if (xn >= bounceDist) return { kind: role === "support" ? "support-bounce" : "resistance-failed", role, at: lastTouch, wick, tests };
  return { kind: role === "support" ? "support-test" : "resistance-test", role, at: lastTouch, tests };
}

const WORDS = {
  "support-test": "TESTING SUPPORT", "resistance-test": "TESTING RESISTANCE",
  "support-broke": "SUPPORT BROKE", "resistance-broke": "RESISTANCE BROKEN",
  "support-bounce": "SUPPORT BOUNCE", "resistance-failed": "RESISTANCE BREAK FAILED",
};
// the colour an event shows: green for what's good for the bulls, red for the bears, white for a test
export const TONE = { "support-test": 0, "resistance-test": 0, "support-broke": -1, "resistance-broke": 1, "support-bounce": 1, "resistance-failed": -1 };

// The chance a level breaks, from its reasons. dir: -1 for a support (breaks down), +1 for a resistance (breaks up).
// What each reason adds to the break score (log-odds), fitted to the walk-forward check described at the top and
// rounded towards zero. Reasons weighted 0 are still worked out (and shown in the backtest) but don't move the odds.
export const W = { base: -0.1, t30in: 0, t30away: -0.2, t1hin: 0.05, t1haway: -0.4, move: 0, hot: 0, cold: -0.2, touch: 0, worn: -0.2,
                   defend: 0.2, against: -0.1, beyond: 0.25, behind: -0.2, ltf: 0, shared: 0 };
export const ODDS_RANGE = [25, 75];
// Per timeframe of the levels: how often a test broke in the backtest (scripts/level_backtest.mjs --tf ...), and
// whether the reasons above moved that. They did on 30m and 1h levels; on 5m and 15m nothing measured did (on 5m
// the "reasons" pointed the wrong way), so there the chance is just the base rate and the reasons are context.
export const TF_ODDS = { "1m": { base: 0.39, nudge: false }, "5m": { base: 0.39, nudge: false }, "15m": { base: 0.41, nudge: false },
                         "30m": { base: 0.46, nudge: true }, "1h": { base: 0.51, nudge: true }, "1d": { base: 0.56, nudge: false },
                         "1w": { base: 0.5, nudge: false } };

// The reasons for and against a break, as numbers: f[k] times W[k] is each reason's push.
export function oddsFeatures(ctx, level, dir, tests) {
  const push = (tone) => (tone === "up" ? 1 : tone === "down" ? -1 : 0) * dir;   // +1 when that trend points through the level
  const p30 = push(ctx.m30?.verdict.tone), p1h = push(ctx.h1?.verdict.tone);
  const f = { t30in: p30 > 0 ? 1 : 0, t30away: p30 < 0 ? 1 : 0, t1hin: p1h > 0 ? 1 : 0, t1haway: p1h < 0 ? 1 : 0 };
  const mv = Math.max(-2, Math.min(2, ctx.move * dir));
  f.move = Math.abs(mv) >= 0.3 ? mv : 0;
  const rv = ctx.m30?.rvol;
  f.hot = rv?.tone === "hot" ? 1 : 0; f.cold = rv?.tone === "cold" ? 1 : 0;
  f.touch = Math.min(3, (level.touches || 1) - 1);
  f.worn = tests >= 3 ? 1 : 0;
  f.shared = level.shared?.length ? 1 : 0;
  const z = ctx.zoneAt(level.price), defends = z && ((dir < 0 && z.kind === "demand") || (dir > 0 && z.kind === "supply"));
  f.defend = z && defends ? 1 : 0; f.against = z && !defends ? 1 : 0;
  const va = ctx.va;
  f.beyond = va && (dir < 0 ? ctx.price < va.val : ctx.price > va.vah) ? 1 : 0;
  f.behind = va && (dir < 0 ? ctx.price > va.vah : ctx.price < va.val) ? 1 : 0;
  f.ltf = ctx.ltf.bias === "up" ? dir : ctx.ltf.bias === "down" ? -dir : 0;
  return { f, z, rv, mv };
}

export const oddsWord = (c) => (c >= 57 ? "leans break" : c <= 43 ? "leans hold" : "about even");

function odds(ctx, level, dir, tests) {
  const { f, z, rv, mv } = oddsFeatures(ctx, level, dir, tests);
  const into = dir < 0 ? "down into it" : "up into it", away = dir < 0 ? "up, away from it" : "down, away from it";
  const TEXT = {
    t30in: `30m trend points ${into}`, t30away: `30m trend points ${away}`,
    t1hin: `1h trend points ${into}`, t1haway: `1h trend points ${away}`,
    move: f.move > 0 ? `came at it fast (${mv.toFixed(1)} ATR in 4 hours)` : `drifting away from it (${(-mv).toFixed(1)} ATR)`,
    hot: `busy session (RVOL ${rv?.value})`,
    cold: `quiet session (RVOL ${rv?.value}): breaks fail more often`,
    touch: `touched ${level.touches} times on the ${tfShort(ctx.tf)} chart`,
    shared: `a level on ${level.shared?.map(tfShort).join(", ")} too`,
    worn: `tested ${tests} times in 4 hours: worn tests held more often`,
    defend: z && `price inside the ${z.kind} zone ${z.bottom.toFixed(2)}–${z.top.toFixed(2)}: it is being eaten into`,
    against: z && `${z.kind} zone ${z.bottom.toFixed(2)}–${z.top.toFixed(2)} at the level`,
    beyond: `price already outside the ${tfShort(ctx.tf)} value area on that side`,
    behind: `price on the far side of the ${tfShort(ctx.tf)} value area`,
    ltf: f.ltf > 0 ? `1–15 min pushing ${into}` : `1–15 min pushing ${away}`,
  };
  const reasons = [], tfo = TF_ODDS[ctx.tf] || TF_ODDS["1h"];
  let zsum = Math.log(tfo.base / (1 - tfo.base));
  for (const [k, v] of Object.entries(f)) {
    const w = (W[k] || 0) * v;
    if (tfo.nudge) zsum += w;
    if (Math.abs(w) >= 0.05) reasons.push({ k, w: +w.toFixed(2), text: TEXT[k] });
  }
  const chance = Math.round(Math.max(ODDS_RANGE[0], Math.min(ODDS_RANGE[1], 100 / (1 + Math.exp(-zsum)))));
  reasons.sort((a, b) => Math.abs(b.w) - Math.abs(a.w));
  return { chance, word: oddsWord(chance), reasons, f, base: Math.round(100 * tfo.base), nudged: tfo.nudge };
}

// How many bars of each timeframe its levels are found in (when the tab's range doesn't say), the finer timeframe
// its levels are watched on, and how long a bar is.
// (each timeframe's default chart range, so a card and its chart show the same levels)
export const LEVEL_N = Object.fromEntries(Object.keys(TF_RANGES).map((tf) => [tf, rangeBars(tf, TF_RANGES[tf].start)]));
export const WATCH = { "1m": "1m", "5m": "1m", "15m": "5m", "30m": "15m", "1h": "30m", "1d": "1h", "1w": "1d" };
export const BAR_MIN = { "1m": 1, "5m": 5, "15m": 15, "30m": 30, "1h": 60 };
// the timeframes a level is compared across, to mark the ones they share
export const SHARE_TFS = ["5m", "15m", "30m", "1h", "1d"];
const SHORT = { "1m": "1M", "5m": "5M", "15m": "15M", "30m": "30M", "1h": "1H", "1d": "1D", "1w": "1W" };
export const tfShort = (tf) => SHORT[tf] || tf.toUpperCase();

// bars by timeframe: {"15m": [...], "1h": [...]}; 30-minute bars are made from 15-minute ones when not given
export function barsOf(bars, tf) {
  if (bars[tf]?.length) return bars[tf];
  if (tf === "30m" && bars["15m"]?.length) return to30m(bars["15m"]);
  return null;
}

// Support and resistance on every timeframe we have bars for (each with its own lookback and tolerance).
export function levelSets(bars, price, n = {}) {
  const out = {};
  for (const tf of new Set([...SHARE_TFS, ...Object.keys(n)])) {
    const b = barsOf(bars, tf);
    if (!b || b.length < 30) continue;
    out[tf] = findLevels(withPrice(b, price), n[tf] || LEVEL_N[tf], price, 6, TF_TOL[tf]);
  }
  return out;
}

// The other timeframes that have the same level: both are real levels (2 or more touches each) and they are within
// 0.15% of the price of each other. Tried looser rules (any swing, each chart's own tolerance): they starred half
// of all prices, so a star meant nothing; this one stars 1 to 3 of a chart's 7 to 9 levels.
export const SHARE = { tolPct: 0.0015, minTouches: 2 };
export function sharedWith(level, tf, sets, ref = level.price) {
  if ((level.touches || 0) < SHARE.minTouches) return [];
  const within = ref * SHARE.tolPct, hits = [];
  for (const [t, lv] of Object.entries(sets)) {
    if (t === tf || !lv?.levels) continue;
    if (lv.levels.some((l) => l.touches >= SHARE.minTouches && Math.abs(l.price - level.price) <= within)) hits.push(t);
  }
  return hits.sort((a, b) => SHARE_TFS.indexOf(a) - SHARE_TFS.indexOf(b));
}

// The end of a bar, as "YYYY-MM-DDTHH:MM" (intraday bars end at most at 16:00; a daily bar ends at 16:00).
function endOf(d, tf) {
  if (d.length <= 10) return `${d}T16:00`;
  const m = Math.min(960, +d.slice(11, 13) * 60 + +d.slice(14, 16) + (BAR_MIN[tf] || 0)), pad = (x) => String(x).padStart(2, "0");
  return `${d.slice(0, 10)}T${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
}
// The close of the last bar of `tf` that has finished by `now` ("YYYY-MM-DDTHH:MM"), or null.
export function lastClosed(bars, tf, now) {
  if (tf === "1w") return bars.length > 1 ? bars[bars.length - 2] : null;
  for (let i = bars.length - 1; i >= 0; i--) if (endOf(bars[i].d, tf) <= now) return bars[i];
  return null;
}

// The read. bars: by timeframe ({"1m", "5m", "15m", "30m"?, "1h", "1d"?, ...}, oldest first, as /api/bars sends
// them); price: the live price (folded into the last bar of each). opts.tf: the timeframe whose support and
// resistance to read (default 1h); opts.n: how many of its bars to find them in (the tab's range).
export function levelRead(bars, price, opts = {}) {
  const tf = opts.tf || "1h", wtf = WATCH[tf] || tf;
  const m15 = bars["15m"] || [], h1raw = bars["1h"] || [];
  const lvRaw = barsOf(bars, tf), wRaw = barsOf(bars, wtf);
  if (!lvRaw || lvRaw.length < 30 || !wRaw || wRaw.length < 20 || h1raw.length < 30 || m15.length < 40) return null;
  const px = price || wRaw.at(-1).c;
  const lb = withPrice(lvRaw, px), wb = withPrice(wRaw, px);
  const sets = levelSets(bars, px, { [tf]: opts.n || LEVEL_N[tf] });
  const lv = sets[tf] || findLevels(lb, opts.n || LEVEL_N[tf], px, 6, TF_TOL[tf]);
  const share = (l) => ({ ...l, shared: sharedWith(l, tf, sets, px) });
  const levels = (lv.levels || []).map(share);
  const aw = atr(wb) || px * 0.003, al = atr(lb) || aw * 1.4;
  const band = Math.max(LR.bandAtr * aw, px * TF_TOL[tf] * 0.4), bounceDist = Math.max(2 * band, LR.bounceAtr * aw);

  // the trend: 30 minutes and 1 hour lead, 1 to 15 minutes is the check
  const h1 = withPrice(h1raw, px), m30 = withPrice(barsOf(bars, "30m"), px);
  const rb = (b) => (b && b.length >= 30 ? readBoard(b.slice(-400)) : null);
  const r30 = rb(m30), r1h = rb(h1);
  const htf = combine([r30?.verdict.tone, r1h?.verdict.tone]);
  const ltfTones = ["15m", "5m", "1m"].map((t) => bars[t] && rb(withPrice(bars[t], px))).filter(Boolean).map((r) => r.verdict.tone);
  const ltf = combine(ltfTones);
  const cbw = computeBoard(wb.slice(-400));
  const live = [...cbw.supply, ...cbw.demand].filter((z) => !z.broken);
  const zoneAt = (p) => live.find((z) => p >= z.bottom - band && p <= z.top + band) || null;
  const va = volumeProfile(lb);
  const K = LR.window, n = wb.length;
  const ctx = { m30: r30, h1: r1h, ltf, price: px, zoneAt, va, move: n > K ? (wb[n - 1].c - wb[n - 1 - K].c) / aw : 0, tf };

  // every level near the price, whichever side it's on now, and what each is doing on the finer bars
  const near = levels.filter((l) => Math.abs(l.price - px) <= LR.nearAtr * al);
  const events = near.map((l) => ({ level: l, ev: classify(wb, l.price, band, bounceDist, K) })).filter((x) => x.ev);
  // the one to report: a test in progress first (the nearest), else the most recent event (then the nearest)
  events.sort((a, b) => {
    const ta = a.ev.kind.endsWith("test") ? 0 : 1, tb = b.ev.kind.endsWith("test") ? 0 : 1;
    if (ta !== tb) return ta - tb;
    if (!ta && a.ev.at !== b.ev.at) return b.ev.at - a.ev.at;
    return Math.abs(a.level.price - px) - Math.abs(b.level.price - px);
  });
  const below = levels.filter((l) => l.price < px - band).sort((a, b) => b.price - a.price)[0] || null;
  const above = levels.filter((l) => l.price > px + band).sort((a, b) => a.price - b.price)[0] || null;
  const pct = (p) => `${p >= px ? "+" : "−"}${Math.abs(100 * (p / px - 1)).toFixed(2)}%`;
  const out = { tf, watch: wtf, price: px, band, levels, sets, htf: { ...htf, m30: r30?.verdict, h1: r1h?.verdict }, ltf: { ...ltf, n: ltfTones.length },
                support: below, resistance: above, event: null, odds: null };

  const top = events[0];
  if (top) {
    const { level, ev } = top, dir = ev.role === "support" ? -1 : 1;
    // a break is confirmed by a finished bar of the levels' own timeframe closing beyond it, after the break
    let confirmed = null;
    if (ev.kind.endsWith("broke")) {
      const done = lastClosed(lvRaw, tf, endOf(wRaw.at(-1).d, wtf));
      confirmed = !!done && endOf(done.d, tf) > wRaw[Math.min(ev.at, wRaw.length - 1)].d
        && (dir < 0 ? done.c < level.price - band : done.c > level.price + band);
    }
    out.event = { ...ev, level: level.price, touches: level.touches, shared: level.shared, word: WORDS[ev.kind], tone: TONE[ev.kind], confirmed,
                  barsAgo: n - 1 - ev.at, others: events.slice(1, 3).map((x) => ({ kind: x.ev.kind, word: WORDS[x.ev.kind], level: x.level.price, shared: x.level.shared })) };
    if (ev.kind.endsWith("test")) out.odds = odds(ctx, level, dir, ev.tests);
  } else {
    // nothing happening at a level: the odds for the nearer one, should price get there
    const nearer = [below, above].filter(Boolean).sort((a, b) => Math.abs(a.price - px) - Math.abs(b.price - px))[0];
    if (nearer) out.odds = { ...odds(ctx, nearer, nearer.price < px ? -1 : 1, 0), ifTested: nearer.price };
  }
  out.note = note(out, pct);
  return out;
}

const BIAS_WORD = { up: "up", down: "down", flat: "mixed" };
function note(r, pct) {
  const e = r.event, f = (x) => x.toFixed(2), parts = [], wm = BAR_MIN[r.watch];
  const star = (l) => (l?.shared?.length ? ` (also a level on ${l.shared.map(tfShort).join(", ")})` : "");
  if (e) {
    const mins = e.barsAgo * (wm || 0);
    const ago = e.barsAgo === 0 ? `on this ${tfShort(r.watch)} bar` : !wm ? `${e.barsAgo} ${r.watch === "1d" ? "days" : "bars"} ago`
      : mins >= 60 ? `${+(mins / 60).toFixed(1)}h ago` : `${mins} min ago`;
    const lvl = `${f(e.level)}${star(e)}`;
    if (e.kind.endsWith("test")) parts.push(`${e.word} ${lvl}: ${r.odds.chance}% chance it breaks (${r.odds.word}).`);
    else if (e.kind.endsWith("broke")) parts.push(`${e.word} at ${lvl} ${ago}${e.confirmed ? `, confirmed on the ${tfShort(r.tf)} close` : `, not yet confirmed on a ${tfShort(r.tf)} close`}; it is ${e.role === "support" ? "resistance" : "support"} now.`);
    else parts.push(`${e.word} at ${lvl} ${ago}${e.falseBreak ? (e.role === "support" ? ": closed under it, then got back above" : ": closed above it, then fell back under") : ""}.`);
  } else {
    parts.push(`Between levels: support ${r.support ? f(r.support.price) + star(r.support) + " (" + pct(r.support.price) + ")" : "none near"}, resistance ${r.resistance ? f(r.resistance.price) + star(r.resistance) + " (" + pct(r.resistance.price) + ")" : "none near"}.`);
    if (r.odds) parts.push(`If ${f(r.odds.ifTested)} is tested: ${r.odds.chance}% chance it breaks (${r.odds.word}).`);
  }
  const h = r.htf.bias, l = r.ltf.bias;
  parts.push(`30m–1h trend ${BIAS_WORD[h]}${r.htf.strong && h !== "flat" ? " (both agree)" : ""}.`);
  if (r.ltf.n) {
    if (l !== "flat" && h !== "flat" && l !== h) parts.push(`1–15 min leans ${l}, against it: treat that as a ${h === "up" ? "pullback" : "bounce"} until the 30-minute bars turn too.`);
    else if (l !== "flat" && h === "flat") parts.push(`1–15 min leans ${l}, without the 30m–1h behind it: low conviction.`);
    else if (l === h && l !== "flat") parts.push("1–15 min agrees.");
  }
  return parts.join(" ");
}

// ---------------------------------------------------------------- long-term levels on any chart
// The daily (or weekly) support and resistance nearest the price, for a chart on a shorter timeframe: how far each is
// (percent, and in daily ATRs: a day's typical range), and how many of the chart's own levels sit between the price
// and it (what price has to get through first). bars: that timeframe's bars; cur: the chart's levels ({price,
// touches}); n: its lookback (default its default range); per: how many each side; sameTol: how close a chart
// level must be to count as the same level (default the long-term chart's tolerance).
export function longTermLevels(bars, tf, price, cur = [], opts = {}) {
  if (!bars || bars.length < 20 || !(price > 0)) return [];
  const b = withPrice(bars, price);
  const lv = findLevels(b, opts.n || LEVEL_N[tf], price, opts.per || 3, TF_TOL[tf]);
  const same = opts.sameTol ?? lv.tol;      // pass the chart's own tolerance, so daily and weekly count alike
  const unit = opts.atr || atr(b) / (tf === "1w" ? 5 ** 0.5 : 1) || price * 0.015;     // a week's ATR / √5 ≈ a day's
  const between = (p) => cur.filter((c) => (p > price ? c.price > price && c.price < p : c.price < price && c.price > p)
    && Math.abs(c.price - p) > same).length;                   // closer than that: the same level, not in the way
  const row = (l, kind) => ({ price: l.price, kind, tf, touches: l.touches, pct: 100 * (l.price / price - 1),
                              atrs: Math.abs(l.price - price) / unit, between: between(l.price),
                              onChart: cur.some((c) => Math.abs(c.price - l.price) <= same) });
  return [...lv.resistance.map((l) => row(l, "R")), ...lv.support.map((l) => row(l, "S"))];
}

// Daily and weekly rows at the same price (within 0.3%) as one: the weekly one, marked as both.
export function mergeLongTerm(rows, price) {
  const out = [];
  for (const r of rows.slice().sort((a, b) => (a.tf === "1w" ? -1 : 1) - (b.tf === "1w" ? -1 : 1))) {
    const twin = out.find((o) => o.tf !== r.tf && o.kind === r.kind && Math.abs(o.price - r.price) <= price * 0.003);
    if (twin) { twin.both = true; twin.touches += r.touches; } else out.push({ ...r });
  }
  return out;
}
