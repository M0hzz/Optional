// The entry suggester: one rule for calls and puts across three timeframes, replayed over history to see how it did,
// and checked against now. Pure functions; tested with node --test.
//
// THE RULE ("big decides, small times"), for CALLS (PUTS are the mirror: red for green, supply for demand, up for down)
//   1 DIRECTION  on the big timeframe's last closed bar: VWAP and EMA 9 green (STRICT: and BIAS not red, not BEAR)
//   2 SETUP      on the middle timeframe, in its last 3 closed bars: the price dipped to VWAP (a low within 0.1% of it,
//                or under it) or into a demand zone; and its last closed bar isn't inside a supply zone
//   3 TRIGGER    on the small timeframe: the bar where VWAP and EMA 9 turn green together (they weren't both green on
//                the bar before), without heavy selling volume (VOL not red). Entry at that bar's close.
// Only bars that had closed by then count, on every timeframe: nothing is decided with hindsight.
//
// THE REPLAY (each trigger becomes one trade; one at a time per rule)
//   the stock's move is turned into one contract's dollars by the delta you choose: $ = delta x 100 x the move.
//   It ignores the spread and time decay, so real results are a little worse.
//   TARGET   your +$ target reached first (on the small timeframe's highs and lows), unless take-profit is off
//   STOP     your -$ stop reached first (if both in one bar, the stop is assumed first), unless the stop is off
//   TURN     the middle timeframe's VWAP turned against you on a closed bar: out at that close
//   TIME     day trades are out by 15:45 (no entries after 15:15); swings after their holding days
import * as B from "./board.js";
import { volScores } from "./timelapse.js";

export const TRIOS = [
  { id: "scalp", name: "SCALP", dir: "15m", setup: "5m", trig: "1m", days: 0 },
  { id: "dayfast", name: "DAY FAST", dir: "1h", setup: "5m", trig: "1m", days: 0 },
  { id: "day", name: "DAY", dir: "1h", setup: "15m", trig: "5m", days: 0 },
  { id: "swing", name: "SWING", dir: "1d", setup: "1h", trig: "15m", days: 3 },
  { id: "swingslow", name: "SWING SLOW", dir: "1w", setup: "1d", trig: "1h", days: 10 },
];
export const TFS = ["1m", "5m", "15m", "1h", "1d", "1w"];
const MIN = { "1m": 1, "5m": 5, "15m": 15, "1h": 60 };
const OPEN = 570, CLOSE = 960, LAST_ENTRY = 915, LAST_CALL = 945;

// ------------------------------------------------------------------ time keys (minutes; sortable across timeframes)
const dayNum = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 864e5;
const minuteOf = (d) => +d.slice(11, 13) * 60 + +d.slice(14, 16);
// When a bar had closed: intraday start + its length (the 15:30 hour closes at 16:00); a day at 16:00; a week on its
// Friday at 16:00.
export function endKey(d, tf) {
  if (MIN[tf]) return dayNum(d) * 1440 + Math.min(minuteOf(d) + MIN[tf], CLOSE);
  const n = dayNum(d);
  if (tf === "1w") return (n - ((new Date(n * 864e5).getUTCDay() + 6) % 7) + 4) * 1440 + CLOSE;
  return n * 1440 + CLOSE;
}
export const keyOf = (day, minute) => dayNum(day) * 1440 + minute;
export const keyText = (k) => {
  const d = new Date(Math.floor(k / 1440) * 864e5).toISOString().slice(0, 10), m = k % 1440;
  return `${d} ${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

// ------------------------------------------------------------------ one timeframe's squares, bar by bar
export function series(bars, tf) {
  const cb = B.computeBoard(bars), vol = volScores(bars, tf), n = bars.length;
  const st = { vwap: [], ema9: [], bias: [], zone: [], vol: [] }, prev = {};
  for (let i = 0; i < n; i++) {
    const sc = B.boardAt(bars, cb, i);
    if (vol[i]) sc.vol = vol[i];
    for (const k of Object.keys(st)) {
      const v = sc[k];
      if (!v) { st[k].push(null); continue; }
      prev[k] = B.stateOf(v.s, prev[k] ?? 0);
      st[k].push(prev[k]);
    }
  }
  return { tf, bars, cb, st, ends: bars.map((b) => endKey(b.d, tf)) };
}
// The last bar that had closed by time t (index), or -1.
export function lastClosed(S, t) {
  let lo = 0, hi = S.ends.length - 1, out = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (S.ends[m] <= t) { out = m; lo = m + 1; } else hi = m - 1; }
  return out;
}

// ------------------------------------------------------------------ the three steps
export function direction(S, t, strict = false) {
  const i = lastClosed(S, t);
  if (i < 0) return { side: 0, text: "no closed bar yet" };
  const v = S.st.vwap[i], e = S.st.ema9[i], b = S.st.bias[i] ?? 0;
  const side = v === 1 && e === 1 ? 1 : v === -1 && e === -1 ? -1 : 0;
  if (!side) return { side: 0, i, text: `mixed (VWAP ${word(v)}, EMA 9 ${word(e)})` };
  const against = b === -side;
  if (strict && against) return { side: 0, i, text: `VWAP and EMA 9 ${word(side)} but bias ${side > 0 ? "BEAR" : "BULL"}` };
  return { side, i, against, text: `VWAP and EMA 9 ${word(side)}${against ? `, against a ${side > 0 ? "BEAR" : "BULL"} bias` : b === side ? `, bias ${side > 0 ? "BULL" : "BEAR"} agrees` : ""}` };
}
const word = (s) => (s === 1 ? "green" : s === -1 ? "red" : s === 0 ? "white" : "n/a");

export function setup(S, t, side) {
  const i = lastClosed(S, t);
  if (i < 0 || !side) return { ok: false, text: "no closed bars yet" };
  const { bars, cb } = S;
  if (cb.inZone[i] === -side) return { ok: false, i, text: `inside a ${side > 0 ? "supply" : "demand"} zone: wait for it to clear` };
  for (let j = i; j >= Math.max(0, i - 2); j--) {
    const v = cb.vwap[j], b = bars[j];
    if (v == null) continue;
    if (cb.inZone[j] === side) return { ok: true, i, text: `pulled back into a ${side > 0 ? "demand" : "supply"} zone` };
    if (side > 0 ? b.l <= v * 1.001 : b.h >= v * 0.999) return { ok: true, i, text: `pulled back to VWAP (${v.toFixed(2)})` };
  }
  const v = cb.vwap[i];
  return { ok: false, i, text: v ? `wait for a pullback to VWAP ${v.toFixed(2)}${side > 0 ? " or into a demand zone" : " or into a supply zone"}` : "VWAP not ready" };
}

export function trigger(S, i, side) {
  if (i < 1 || !side) return false;
  const now = S.st.vwap[i] === side && S.st.ema9[i] === side;
  const before = S.st.vwap[i - 1] === side && S.st.ema9[i - 1] === side;
  return now && !before && S.st.vol[i] !== -side;
}

// ------------------------------------------------------------------ the replay
// series: {tf: series}; opts: {target, stop, delta}. Returns every trade, oldest first.
export function backtest(ser, trio, { target = 50, stop = 40, delta = 0.5, strict = false, useTarget = true, useStop = true } = {}) {
  const D = ser[trio.dir], Sx = ser[trio.setup], T = ser[trio.trig];
  if (!D || !Sx || !T) return [];
  const per = delta * 100, up = target / per, down = stop / per, trades = [];
  const day = (k) => Math.floor(k / 1440), intraday = !trio.days;
  let i = 30;
  while (i < T.bars.length - 1) {
    const t = T.ends[i], m = t % 1440;
    if (intraday && (m < OPEN + 5 || m > LAST_ENTRY)) { i++; continue; }
    const dir = direction(D, t, strict);
    if (!dir.side || !setup(Sx, t, dir.side).ok || !trigger(T, i, dir.side)) { i++; continue; }
    const side = dir.side, entry = T.bars[i].c;
    let exit = null, how = null, j = i + 1, lastSetup = lastClosed(Sx, t);
    const days = new Set([day(t)]);
    for (; j < T.bars.length; j++) {
      const b = T.bars[j], tj = T.ends[j];
      days.add(day(tj));
      const hitStop = useStop && (side > 0 ? b.l <= entry - down : b.h >= entry + down);
      const hitTarget = useTarget && (side > 0 ? b.h >= entry + up : b.l <= entry - up);
      if (hitStop) { exit = entry - side * down; how = "stop"; break; }
      if (hitTarget) { exit = entry + side * up; how = "target"; break; }
      const si = lastClosed(Sx, tj);
      if (si > lastSetup) {
        lastSetup = si;
        if (Sx.st.vwap[si] === -side) { exit = b.c; how = "turn"; break; }
      }
      if (intraday && (day(tj) !== day(t) || tj % 1440 >= LAST_CALL)) { exit = b.c; how = "time"; break; }
      if (!intraday && days.size > trio.days) { exit = b.c; how = "time"; break; }
    }
    if (exit == null) break;                                   // still running at the end of the data
    const move = side * (exit - entry);
    trades.push({ i, j, t, at: T.bars[i].d, exitAt: T.bars[j].d, side, entry, exit, how, move, pct: (100 * move) / entry, pnl: how === "target" ? target : how === "stop" ? -stop : move * per,
                  hour: Math.floor((t % 1440) / 60), bars: j - i, why: dir.text, against: !!dir.against });
    i = j + 1;
  }
  return trades;
}

export function stats(trades) {
  const n = trades.length;
  if (!n) return { n: 0 };
  const sum = (f) => trades.reduce((a, x) => a + f(x), 0);
  const byHour = {};
  for (const x of trades) {
    const h = (byHour[x.hour] ||= { n: 0, wins: 0, pnl: 0 });
    h.n++; h.wins += x.pnl > 0 ? 1 : 0; h.pnl += x.pnl;
  }
  return {
    n, wins: trades.filter((x) => x.pnl > 0).length, targets: trades.filter((x) => x.how === "target").length,
    stops: trades.filter((x) => x.how === "stop").length, avg: sum((x) => x.pnl) / n, total: sum((x) => x.pnl),
    calls: trades.filter((x) => x.side > 0).length, byHour,
  };
}

// ------------------------------------------------------------------ now
// Where the rule stands at time t: ENTER (triggered on the latest closed small bar, or the one before), GET READY
// (direction and setup in place, waiting for the trigger), WAIT (direction only), NO TRADE (no direction).
export function present(ser, trio, t, strict = false) {
  const D = ser[trio.dir], Sx = ser[trio.setup], T = ser[trio.trig];
  if (!D || !Sx || !T) return { code: "LOADING", text: "loading…" };
  const dir = direction(D, t, strict);
  if (!dir.side) return { code: "NO TRADE", side: 0, dir, text: `${tfName(trio.dir)}: ${dir.text}` };
  const su = setup(Sx, t, dir.side), ti = lastClosed(T, t);
  const fired = [0, 1].map((k) => ti - k).find((k) => k > 0 && trigger(T, k, dir.side));
  const sideWord = dir.side > 0 ? "CALLS" : "PUTS";
  if (su.ok && fired != null) {
    return { code: "ENTER", side: dir.side, dir, setup: su, at: T.bars[fired].d, price: T.bars[fired].c,
             text: `${sideWord}: ${tfName(trio.trig)} VWAP and EMA 9 turned ${dir.side > 0 ? "green" : "red"} at ${T.bars[fired].c.toFixed(2)}` };
  }
  if (su.ok) return { code: "GET READY", side: dir.side, dir, setup: su,
                      text: `${sideWord}: wait for ${tfName(trio.trig)} VWAP and EMA 9 to turn ${dir.side > 0 ? "green" : "red"} together` };
  return { code: "WAIT", side: dir.side, dir, setup: su, text: `${sideWord} side: ${su.text} (${tfName(trio.setup)})` };
}
export const tfName = (tf) => ({ "1m": "1 min", "5m": "5 min", "15m": "15 min", "1h": "hour", "1d": "daily", "1w": "weekly" })[tf] || tf;
