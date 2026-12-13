// The level read: one note per ticker about what price is doing at support and resistance, decided on the higher
// timeframes (30-minute and 1-hour bars), with the 1-15 minute lines only as a check. Pure; tested.
//
// Levels   support and resistance from 1-hour bars over the last month (levels.js findLevels: swing highs and lows
//          merged within a tolerance; each swing is a touch).
// Events   watched on 30-minute bars (two 15-minute bars each) over the last 8 (4 hours). A level's ROLE is the side
//          price started that window on: above it, it is support; below it, resistance. Then, with a band around the
//          level of a quarter of the 30-minute ATR (at least 0.1% of the price):
//            TESTING      price is inside the band now, or touched it and hasn't left by a bounce's distance
//            BROKE        a 30-minute close beyond the band, and price still on the far side
//            BOUNCE       support touched (or closed under, then reclaimed) and price is back up by at least half a
//                         30-minute ATR (twice the band at least)
//            FAILED       the same for resistance: touched or poked above, then turned back down: a failed break
//          A break is CONFIRMED when the last 1-hour close is beyond the band too.
// Odds     for a level being tested (or the nearest one when nothing is), the chance it breaks: how far price gets
//          past it (three bands, about 3/4 of a 30-minute ATR) before it gets the same distance back the other way.
//          Checked walk-forward on a month of bars for 47 tickers (about 2,000 tests, scripts/level_backtest.mjs):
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
import { findLevels, atr, TF_TOL } from "./levels.js";
import { readBoard, computeBoard, withPrice, volumeProfile } from "./board.js";

export const LR = { window: 8, levelBars: 147, bandAtr: 0.25, bandMinPct: 0.001, bounceAtr: 0.5, nearAtr: 3 };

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
                   defend: 0.2, against: -0.1, beyond: 0.25, behind: -0.2, ltf: 0 };
export const ODDS_RANGE = [25, 75];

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
    touch: `touched ${level.touches} times on the 1-hour chart`,
    worn: `tested ${tests} times in 4 hours: worn tests held more often`,
    defend: z && `price inside the ${z.kind} zone ${z.bottom.toFixed(2)}–${z.top.toFixed(2)}: it is being eaten into`,
    against: z && `${z.kind} zone ${z.bottom.toFixed(2)}–${z.top.toFixed(2)} at the level`,
    beyond: "price already outside the 1-hour value area on that side",
    behind: "price on the far side of the 1-hour value area",
    ltf: f.ltf > 0 ? `1–15 min pushing ${into}` : `1–15 min pushing ${away}`,
  };
  const reasons = [];
  let zsum = W.base;
  for (const [k, v] of Object.entries(f)) {
    const w = (W[k] || 0) * v;
    zsum += w;
    if (Math.abs(w) >= 0.05) reasons.push({ k, w: +w.toFixed(2), text: TEXT[k] });
  }
  const chance = Math.round(Math.max(ODDS_RANGE[0], Math.min(ODDS_RANGE[1], 100 / (1 + Math.exp(-zsum)))));
  reasons.sort((a, b) => Math.abs(b.w) - Math.abs(a.w));
  return { chance, word: oddsWord(chance), reasons, f };
}

// The read. bars: {m15, h1, m5?, m1?} (oldest first, as /api/bars sends them); price: the live price (folded into
// the last bar of each).
export function levelRead(bars, price) {
  const h1raw = bars.h1 || [], m15 = bars.m15 || [];
  if (h1raw.length < 30 || m15.length < 40) return null;
  const px = price || m15.at(-1).c;
  const h1 = withPrice(h1raw, px), m30 = withPrice(to30m(m15), px);
  const lv = findLevels(h1, LR.levelBars, px, 4, TF_TOL["1h"]);
  const a30 = atr(m30) || px * 0.003, a1h = atr(h1) || a30 * 1.4;
  const band = Math.max(LR.bandAtr * a30, px * LR.bandMinPct), bounceDist = Math.max(2 * band, LR.bounceAtr * a30);
  const rb = (b) => (b && b.length >= 30 ? readBoard(b.slice(-400)) : null);
  const r30 = rb(m30), r1h = rb(h1);
  const htf = combine([r30?.verdict.tone, r1h?.verdict.tone]);
  const ltfTones = [bars.m15 && rb(withPrice(m15, px)), bars.m5 && rb(withPrice(bars.m5, px)), bars.m1 && rb(withPrice(bars.m1, px))]
    .filter(Boolean).map((r) => r.verdict.tone);
  const ltf = combine(ltfTones);
  const cb30 = computeBoard(m30.slice(-400));
  const live = [...cb30.supply, ...cb30.demand].filter((z) => !z.broken);
  const zoneAt = (p) => live.find((z) => p >= z.bottom - band && p <= z.top + band) || null;
  const va = volumeProfile(h1);
  const K = LR.window, n = m30.length;
  const ctx = { m30: r30, h1: r1h, ltf, price: px, zoneAt, va, move: n > K ? (m30[n - 1].c - m30[n - 1 - K].c) / a30 : 0 };

  // every level near the price, whichever side it's on now, and what each is doing
  const near = (lv.levels || []).filter((l) => Math.abs(l.price - px) <= LR.nearAtr * a1h);
  const events = near.map((l) => ({ level: l, ev: classify(m30, l.price, band, bounceDist, K) })).filter((x) => x.ev);
  // the one to report: a test in progress first (the nearest), else the most recent event (then the nearest)
  events.sort((a, b) => {
    const ta = a.ev.kind.endsWith("test") ? 0 : 1, tb = b.ev.kind.endsWith("test") ? 0 : 1;
    if (ta !== tb) return ta - tb;
    if (!ta && a.ev.at !== b.ev.at) return b.ev.at - a.ev.at;
    return Math.abs(a.level.price - px) - Math.abs(b.level.price - px);
  });
  const below = (lv.levels || []).filter((l) => l.price < px - band).sort((a, b) => b.price - a.price)[0] || null;
  const above = (lv.levels || []).filter((l) => l.price > px + band).sort((a, b) => a.price - b.price)[0] || null;
  const pct = (p) => `${p >= px ? "+" : "−"}${Math.abs(100 * (p / px - 1)).toFixed(2)}%`;
  const out = { price: px, band, htf: { ...htf, m30: r30?.verdict, h1: r1h?.verdict }, ltf: { ...ltf, n: ltfTones.length },
                support: below, resistance: above, event: null, odds: null };

  const top = events[0];
  if (top) {
    const { level, ev } = top, dir = ev.role === "support" ? -1 : 1, last1h = h1[h1.length - 1].c;
    const confirmed = ev.kind.endsWith("broke") ? (dir < 0 ? last1h < level.price - band : last1h > level.price + band) : null;
    out.event = { ...ev, level: level.price, touches: level.touches, word: WORDS[ev.kind], tone: TONE[ev.kind], confirmed,
                  barsAgo: n - 1 - ev.at, others: events.slice(1, 3).map((x) => ({ kind: x.ev.kind, word: WORDS[x.ev.kind], level: x.level.price })) };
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
  const e = r.event, f = (x) => x.toFixed(2), parts = [];
  if (e) {
    const ago = e.barsAgo === 0 ? "on this 30-minute bar" : `${e.barsAgo * 30 >= 60 ? `${(e.barsAgo / 2).toFixed(e.barsAgo % 2 ? 1 : 0)}h` : `${e.barsAgo * 30} min`} ago`;
    if (e.kind.endsWith("test")) parts.push(`${e.word} ${f(e.level)}: ${r.odds.chance}% chance it breaks (${r.odds.word}).`);
    else if (e.kind.endsWith("broke")) parts.push(`${e.word} at ${f(e.level)} ${ago}${e.confirmed ? ", confirmed on the 1-hour close" : ", 30 min only: not yet confirmed on the 1-hour close"}; it is ${e.role === "support" ? "resistance" : "support"} now.`);
    else parts.push(`${e.word} at ${f(e.level)} ${ago}${e.falseBreak ? (e.role === "support" ? ": closed under it, then got back above" : ": closed above it, then fell back under") : ""}.`);
  } else {
    parts.push(`Between levels: support ${r.support ? f(r.support.price) + " (" + pct(r.support.price) + ")" : "none near"}, resistance ${r.resistance ? f(r.resistance.price) + " (" + pct(r.resistance.price) + ")" : "none near"}.`);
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
