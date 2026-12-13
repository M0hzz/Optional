// Step 3 of the plan, pickier signals: the market's mood first, then each setup with what supports it and what argues
// against it, its state, and "no good setup right now" when nothing passes. Pure functions plus one small feed.
//
// A setup is what price is doing at a support or resistance level (levelread.js), turned into a trade idea:
//   BOUNCE OFF SUPPORT (up)  FAILED BREAK UP (down)   price came back from a level: levels holding
//   BREAKOUT (up)            BREAKDOWN (down)         price went through a level
//   a test in progress leans the way its odds lean (57%+ the break, 43%- the hold), or makes no call.
// States:
//   DEVELOPING   a test in progress, or a break not yet closed beyond on a candle of the levels' timeframe
//   CONFIRMED    a bounce or failed break that moved away, or a break closed beyond the level
//   INVALIDATED  price went 1 ATR against it, or straight back through the level (kept on screen for 15 minutes)
//   STALE        the data is stale, price already ran 1 ATR from the level (late to chase), or it has been on screen
//                longer than 20 candles of its timeframe (clock time, so nights and weekends count)
// A GOOD SETUP is confirmed, not blocked (a panicky market, or earnings before it would play out), with at least
// two more reasons for it than against. These rules are a starting point, not proven: SIGNALS → SCORES grades
// the good setups on their own rows, beside every level signal, so you can see whether being picky helps.
import { atr } from "./levels.js";

export const MOOD = { n30: 13, nTf: 20, trend: 0.35, chop: 0.15, vixPanic: 30, vixJump: 15, spyDrop: -2.5 };
export const GOOD_NET = 2;                     // reasons for minus reasons against, for a good setup
export const HORIZON = 20;                     // candles of the levels' timeframe a setup has to play out (as scores.py)
export const INVALID_SHOW_MS = 15 * 60e3;
const TF_MIN = { "1m": 1, "5m": 5, "15m": 15, "30m": 30, "1h": 60, "1d": 390, "1w": 1950 };
const TF_WORD = { "1m": "1-min", "5m": "5-min", "15m": "15-min", "30m": "30-min", "1h": "hourly", "1d": "daily", "1w": "weekly" };

// What the walk-forward backtest (scripts/level_setup_backtest.mjs, 12 tickers, December 2026) found for GOOD
// SETUPS on each levels' timeframe: points of win % over random entries in the same mix of long and short, with
// the 95% margin. Short windows (Yahoo keeps a month or less of fine candles; daily levels, 6 months) and no VIX,
// volume or earnings history, so this is a first look, not proof. The live scores decide.
export const BACKTEST = {
  "5m": { diff: 3.3, m: 4.4, n: 535, span: "5 days" }, "15m": { diff: -2.7, m: 5.1, n: 392, span: "10 days" },
  "30m": { diff: 4.3, m: 5.0, n: 408, span: "1 month" }, "1h": { diff: 9.5, m: 7.3, n: 185, span: "1 month" },
  "1d": { diff: -5.7, m: 10.3, n: 91, span: "6 months" },
};
export function backtestLine(tf) {
  const b = BACKTEST[tf];
  if (!b) return { tone: "none", text: "Not backtested on this timeframe." };
  const pts = `${b.diff >= 0 ? "+" : ""}${b.diff.toFixed(1)} ±${b.m.toFixed(1)} points`;
  const tone = b.diff - b.m > 0 ? "good" : b.diff + b.m < 0 ? "bad" : "even";
  const word = tone === "good" ? "beat" : tone === "bad" ? "did worse than" : "were not clearly better than";
  return { tone, text: `Backtest (${b.n} good setups, ${b.span}): on these levels they ${word} random entries in the same direction, ${pts} of win rate. A first look, not proof.` };
}

export const SETUPS = {
  "support-bounce": { name: "BOUNCE OFF SUPPORT", dir: 1, style: "hold" },
  "resistance-failed": { name: "FAILED BREAK UP", dir: -1, style: "hold" },
  "resistance-broke": { name: "BREAKOUT", dir: 1, style: "break" },
  "support-broke": { name: "BREAKDOWN", dir: -1, style: "break" },
};

// How straight price has moved over the last n bars: 1 = in a straight line, 0 = back where it started. A random
// walk averages about 1/sqrt(n) (0.22 for 20 bars). {er, dir, word: "trending up" | "trending down" | "choppy" | "mixed"}
export function efficiency(bars, n = MOOD.nTf) {
  if (!bars || bars.length < n + 1) return null;
  const b = bars.slice(-(n + 1));
  let path = 0;
  for (let i = 1; i < b.length; i++) path += Math.abs(b[i].c - b[i - 1].c);
  const net = b.at(-1).c - b[0].c, er = path ? Math.abs(net) / path : 0;
  const word = er >= MOOD.trend ? (net > 0 ? "trending up" : "trending down") : er <= MOOD.chop ? "choppy" : "mixed";
  return { er: +er.toFixed(2), dir: er >= MOOD.trend ? Math.sign(net) : 0, word };
}

// The market's mood from SPY's 30-minute bars (the last session) and VIX.
export function marketMood({ spy30, spyQuote, vixQuote } = {}) {
  const eff = efficiency(spy30, MOOD.n30);
  const vix = vixQuote?.price ?? null, vixChg = vixQuote?.change_pct ?? null, spyChg = spyQuote?.change_pct ?? null;
  const why = [];
  if (vix != null && vix >= MOOD.vixPanic) why.push(`VIX ${vix.toFixed(1)}`);
  if (vixChg != null && vixChg >= MOOD.vixJump) why.push(`VIX up ${vixChg.toFixed(0)}% today`);
  if (spyChg != null && spyChg <= MOOD.spyDrop) why.push(`SPY down ${Math.abs(spyChg).toFixed(1)}% today`);
  const panicky = why.length > 0;
  if (!eff && !panicky && vix == null) return null;
  return { word: panicky ? "panicky" : eff?.word ?? "mixed", panicky, why: why.join(", "), dir: panicky ? 0 : eff?.dir ?? 0,
           er: eff?.er ?? null, vix, vixChg, spyChg };
}

// An earnings report before a setup on this timeframe would play out ({date, when, text} or null).
export function earningsSoon(earn, tf, clock) {
  if (!earn?.date || !clock) return null;
  if (earn.date < clock.day) return null;
  if (earn.date === clock.day && earn.when === "bmo" && clock.minute >= 570) return null;      // already out
  const tradingDays = Math.max(1, Math.ceil((HORIZON * (TF_MIN[tf] || 60)) / 390));
  const last = new Date(clock.day + "T12:00:00Z");
  for (let left = tradingDays - 1; left > 0;) { last.setUTCDate(last.getUTCDate() + 1); if (last.getUTCDay() % 6) left--; }
  if (earn.date > last.toISOString().slice(0, 10)) return null;
  const when = earn.when === "amc" ? " after the close" : earn.when === "bmo" ? " before the open" : "";
  return { ...earn, text: `${earn.date === clock.day ? "today" : earn.date}${when}` };
}

// The setup in a level read, with its reasons, state and verdict. ctx: {mood, tickerMood, earn, rvol, stale, atr, sym}
export function evaluateSetup(read, ctx = {}) {
  if (!read) return null;
  const e = read.event, tf = read.tf, px = read.price;
  const base = { tf, pros: [], cons: [], good: false };
  if (!e) {
    const s = read.support ? read.support.price.toFixed(2) : "none near", r = read.resistance ? read.resistance.price.toFixed(2) : "none near";
    return { ...base, name: null, dir: 0, state: null, verdict: "NO GOOD SETUP RIGHT NOW", reason: `Between levels (support ${s}, resistance ${r}): nothing to act on.` };
  }
  let kind = SETUPS[e.kind], name, dir, style;
  if (kind) ({ name, dir, style } = kind);
  else {
    const brk = e.role === "support" ? -1 : 1, c = read.odds?.chance;
    if (c != null && c >= 57) [name, dir, style] = [e.role === "support" ? "BREAKDOWN COMING?" : "BREAKOUT COMING?", brk, "break"];
    else if (c != null && c <= 43) [name, dir, style] = [e.role === "support" ? "SUPPORT HOLDING?" : "RESISTANCE HOLDING?", -brk, "hold"];
    else [name, dir, style] = [e.role === "support" ? "AT SUPPORT" : "AT RESISTANCE", 0, null];
  }
  const out = { ...base, name, dir, style, kind: e.kind, level: e.level };
  const pro = (text) => out.pros.push(text), con = (text) => out.cons.push(text);
  const way = (d) => (d > 0 ? "up" : "down");
  const a = ctx.atr || 0;

  // state
  if (e.kind.endsWith("test")) [out.state, out.stateWhy] = ["developing", `Price is at the level: wait for a ${e.role === "support" ? "bounce or a break below" : "rejection or a break above"}.`];
  else if (e.kind.endsWith("broke") && !e.confirmed) [out.state, out.stateWhy] = ["developing", `Not yet closed beyond ${e.level.toFixed(2)} on a ${TF_WORD[tf]} candle.`];
  else [out.state, out.stateWhy] = ["confirmed", e.kind.endsWith("broke") ? `Closed beyond ${e.level.toFixed(2)} on a ${TF_WORD[tf]} candle.` : `Moved away from ${e.level.toFixed(2)}.`];
  const ran = dir && a ? ((px - e.level) * dir) / a : 0;
  if (ctx.stale) [out.state, out.stateWhy] = ["stale", "The prices behind it are stale: see the warning at the top."];
  else if (ran >= 1) [out.state, out.stateWhy] = ["stale", `Price already ran ${ran.toFixed(1)} ATR from the level: late to chase.`];

  // the bigger trend, the short-term push
  if (dir && read.htf?.bias && read.htf.bias !== "flat") (read.htf.bias === way(dir) ? pro : con)(`30m–1h trend is ${read.htf.bias}${read.htf.bias === way(dir) ? ", with it" : ", against it"}`);
  if (dir && read.ltf?.n && read.ltf.bias !== "flat") (read.ltf.bias === way(dir) ? pro : con)(`1–15 min pushing ${read.ltf.bias}`);

  // the market's mood and this ticker's
  const m = ctx.mood;
  if (m?.panicky) con(`Market panicky (${m.why}): moves are erratic and option spreads widen`);
  else if (m && dir) moodReason(m.word, m.dir, "Market", dir, style, pro, con);
  const tm = ctx.tickerMood;
  if (tm && dir) moodReason(tm.word, tm.dir, `${ctx.sym || "This ticker"} on ${TF_WORD[tf]} candles`, dir, style, pro, con);

  // earnings, volume, room to the target
  if (ctx.earn) con(`Earnings ${ctx.earn.text}: the report can jump straight through any level`);
  if (dir && style === "break" && ctx.rvol != null) {
    if (ctx.rvol >= 1.5) pro(`Heavy volume (${ctx.rvol.toFixed(1)}× normal) behind it`);
    else if (ctx.rvol < 0.8) con(`Light volume (${ctx.rvol.toFixed(1)}× normal): breaks on light volume often fail`);
  }
  if (dir && a) {
    const next = (read.levels || []).filter((l) => (l.price - px) * dir > read.band).sort((x, y) => Math.abs(x.price - px) - Math.abs(y.price - px))[0];
    const room = next ? Math.abs(next.price - px) / a : null;
    const what = dir > 0 ? "resistance" : "support";
    if (room != null && room < 1) con(`Next ${what} ${next.price.toFixed(2)} is only ${room.toFixed(1)} ATR away`);
    else if (room == null || room >= 2) pro(room == null ? `No ${what} in the way` : `Room to the next ${what} (${room.toFixed(1)} ATR)`);
  }

  const blocked = m?.panicky ? "the market is panicky" : ctx.earn ? `earnings ${ctx.earn.text}` : null;
  const net = out.pros.length - out.cons.length;
  out.net = net;
  out.good = !!dir && out.state === "confirmed" && !blocked && net >= GOOD_NET;
  if (out.good) [out.verdict, out.reason] = [`GOOD SETUP · ${name} ${dir > 0 ? "▲" : "▼"}`, `${out.pros.length} reasons for, ${out.cons.length} against.`];
  else {
    out.verdict = "NO GOOD SETUP RIGHT NOW";
    out.reason = blocked ? `Standing aside: ${blocked}.`
      : !dir ? "At the level with no lean either way: wait for it to bounce or break."
      : out.state !== "confirmed" ? `${name} is ${out.state}. ${out.stateWhy}`
      : `${name}: ${out.pros.length} for, ${out.cons.length} against. Not enough in its favour.`;
  }
  return out;
}

function moodReason(word, mdir, who, dir, style, pro, con) {
  if (word === "choppy") (style === "hold" ? pro : con)(`${who} choppy: ${style === "hold" ? "levels tend to hold" : "breaks often fail"}`);
  else if (mdir) (mdir === dir ? pro : con)(`${who} trending ${mdir > 0 ? "up" : "down"}${mdir === dir ? ", with it" : ", against it"}`);
}

// Memory across reads, per ticker and timeframe, for what one read alone can't tell: a setup that went 1 ATR against
// itself or got reversed (INVALIDATED), and one that's been around too long (STALE).
export function createTracker() {
  const last = new Map();      // key -> {kind, level, dir, name, since, entry, atr, invalid, invalidAt, why}
  return function track(key, setup, price, now = Date.now()) {
    if (!setup) return setup;
    const prev = last.get(key), bar = (TF_MIN[setup.tf] || 60) * 60e3;
    if (setup.dir && setup.kind) {
      const same = prev && prev.kind === setup.kind && Math.abs(prev.level - setup.level) <= Math.max(setup.atr || 0, price * 0.001) * 0.25;
      let cur = same ? prev : { kind: setup.kind, level: setup.level, dir: setup.dir, name: setup.name, since: now, entry: price, atr: setup.atr };
      if (prev && !same && !prev.invalid && prev.dir === -setup.dir && Math.abs(prev.level - setup.level) <= (setup.atr || price * 0.003))
        setup.replaced = `${prev.name} at ${prev.level.toFixed(2)} was invalidated: price went back through the level.`;
      if (!cur.invalid && cur.atr && (price - cur.entry) * cur.dir <= -cur.atr)
        cur = { ...cur, invalid: true, invalidAt: now, why: `Went 1 ATR against it since it appeared at ${cur.entry.toFixed(2)}.` };
      last.set(key, cur);
      if (cur.invalid) return { ...setup, state: "invalidated", stateWhy: cur.why, good: false, verdict: "NO GOOD SETUP RIGHT NOW", reason: `${setup.name} is invalidated. ${cur.why}` };
      const age = (now - cur.since) / bar;
      if (setup.state !== "stale" && age >= HORIZON) {
        const h = (now - cur.since) / 3600e3;
        const why = `It appeared ${h >= 48 ? `${Math.round(h / 24)} days` : h >= 2 ? `${Math.round(h)} hours` : `${Math.round(h * 60)} minutes`} ago, longer than ${HORIZON} ${TF_WORD[setup.tf]} candles: old news.`;
        return { ...setup, state: "stale", stateWhy: why, good: false, verdict: "NO GOOD SETUP RIGHT NOW", reason: `${setup.name} is stale. ${why}` };
      }
      return setup;
    }
    // no directional setup now: the last one shows as invalidated for a while if price went back through its level
    if (prev && !setup.kind?.endsWith("test")) {
      const back = (price - prev.level) * prev.dir < 0;
      if (back && !prev.invalid) last.set(key, { ...prev, invalid: true, invalidAt: now, why: `Price went back through ${prev.level.toFixed(2)}.` });
      const p = last.get(key);
      if (p.invalid && now - p.invalidAt < INVALID_SHOW_MS)
        return { ...setup, previous: { name: p.name, level: p.level, dir: p.dir, state: "invalidated", why: p.why } };
      if (!p.invalid || now - p.invalidAt >= INVALID_SHOW_MS) last.delete(key);
    }
    return setup;
  };
}

// The mood feed and setups for every ticker: SPY's 30-minute bars every 2 minutes, SPY and VIX quotes every refresh.
export function createSetups({ api, levels, earningsOf = () => null, rvolOf = () => null, staleOf = () => false, clock }) {
  let spy30 = null, spyAt = 0, quotes = {}, mood = null;
  const track = createTracker();
  async function refresh() {
    const jobs = [api("/api/quotes?symbols=SPY,VIX").then((r) => { quotes = r.quotes || {}; }).catch(() => {})];
    if (Date.now() - spyAt > 120e3) jobs.push(api("/api/bars/SPY?tf=30m").then((r) => { spy30 = r.bars; spyAt = Date.now(); }).catch(() => {}));
    await Promise.all(jobs);
    mood = marketMood({ spy30, spyQuote: quotes.SPY?.error ? null : quotes.SPY, vixQuote: quotes.VIX?.error ? null : quotes.VIX });
  }
  function of(sym, read) {
    if (!read) return null;
    const bars = levels.barsOf(sym, read.tf);
    const a = bars?.length ? atr(bars) : 0;
    const s = evaluateSetup(read, { sym, mood, tickerMood: efficiency(bars), earn: earningsSoon(earningsOf(sym), read.tf, clock()),
                                    rvol: rvolOf(sym), stale: staleOf(sym), atr: a });
    if (s) s.atr = a;
    return track(`${sym}|${read.tf}`, s, read.price);
  }
  return { refresh, of, mood: () => mood };
}
