import test from "node:test";
import assert from "node:assert/strict";
import * as E from "../src/optlab/web/entry.js";

const pad = (n) => String(n).padStart(2, "0");
const hm = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;

// A hand-made timeframe: bars plus their squares, so every rule can be checked exactly.
function fake(tf, rows) {
  const bars = rows.map((r) => ({ d: r.d, o: r.o ?? r.c, h: r.h ?? r.c, l: r.l ?? r.c, c: r.c, v: 1000 }));
  return {
    tf, bars, ends: bars.map((b) => E.endKey(b.d, tf)),
    cb: { vwap: rows.map((r) => r.vwap ?? null), inZone: rows.map((r) => r.zone ?? 0) },
    st: { vwap: rows.map((r) => r.sv ?? 0), ema9: rows.map((r) => r.se ?? 0), bias: rows.map((r) => r.sb ?? 0), vol: rows.map((r) => r.vol ?? 0), zone: rows.map(() => 0) },
  };
}

test("bar close times line up across timeframes", () => {
  assert.equal(E.endKey("2026-12-01T10:30", "1h"), E.keyOf("2026-12-01", 690));
  assert.equal(E.endKey("2026-12-01T15:30", "1h"), E.keyOf("2026-12-01", 960), "the last hour closes at 16:00");
  assert.equal(E.endKey("2026-12-01T10:41", "1m"), E.keyOf("2026-12-01", 642));
  assert.equal(E.endKey("2026-12-01", "1d"), E.keyOf("2026-12-01", 960));
  assert.equal(E.endKey("2026-11-30", "1w"), E.keyOf("2026-12-04", 960), "a week closes Friday 16:00");
  assert.equal(E.keyText(E.keyOf("2026-12-01", 645)), "2026-12-01 10:45");
  const S = fake("1h", [{ d: "2026-12-01T09:30", c: 1 }, { d: "2026-12-01T10:30", c: 1 }]);
  assert.equal(E.lastClosed(S, E.keyOf("2026-12-01", 689)), 0, "at 11:29 the 10:30 hour hasn't closed");
  assert.equal(E.lastClosed(S, E.keyOf("2026-12-01", 690)), 1);
  assert.equal(E.lastClosed(S, E.keyOf("2026-12-01", 629)), -1, "at 10:29 even the 09:30 hour is still open");
  assert.equal(E.lastClosed(S, E.keyOf("2026-12-01", 630)), 0);
});

test("direction, setup and trigger", () => {
  const D = fake("1h", [{ d: "2026-12-01T09:30", c: 100, sv: 1, se: 1, sb: 0 }, { d: "2026-12-01T10:30", c: 99, sv: -1, se: -1, sb: -1 }]);
  assert.equal(E.direction(D, E.keyOf("2026-12-01", 640)).side, 1);
  assert.equal(E.direction(D, E.keyOf("2026-12-01", 700)).side, -1);
  const mixed = fake("1h", [{ d: "2026-12-01T09:30", c: 100, sv: 1, se: -1 }]);
  assert.equal(E.direction(mixed, E.keyOf("2026-12-01", 640)).side, 0);
  const bull = fake("1h", [{ d: "2026-12-01T09:30", c: 100, sv: 1, se: 1, sb: -1 }]);
  assert.equal(E.direction(bull, E.keyOf("2026-12-01", 640), true).side, 0, "strict: green lines but BEAR bias, no call direction");
  const loose = E.direction(bull, E.keyOf("2026-12-01", 640));
  assert.equal(loose.side, 1);
  assert.equal(loose.against, true);
  // setup: a dip to VWAP in the last 3 closed bars; not inside an opposing zone
  const rows = [100.5, 100.4, 100.6, 100.7].map((c, k) => ({ d: `2026-12-01T${hm(570 + 15 * k)}`, c, l: c - 0.1, vwap: 100 }));
  const S = fake("15m", rows);
  const t = E.keyOf("2026-12-01", 630);
  assert.equal(E.setup(S, t, 1).ok, false, "never came near VWAP");
  rows[2].l = 100.05;
  assert.equal(E.setup(fake("15m", rows), t, 1).ok, true);
  rows[3].zone = -1;
  assert.match(E.setup(fake("15m", rows), t, 1).text, /inside a supply zone/);
  // trigger: both turn together, not against heavy volume
  const T = fake("5m", [{ d: "2026-12-01T10:00", c: 1, sv: 1, se: 0 }, { d: "2026-12-01T10:05", c: 1, sv: 1, se: 1 }, { d: "2026-12-01T10:10", c: 1, sv: 1, se: 1 }]);
  assert.equal(E.trigger(T, 1, 1), true);
  assert.equal(E.trigger(T, 2, 1), false, "already green: not a new trigger");
  T.st.vol[1] = -1;
  assert.equal(E.trigger(T, 1, 1), false);
});

// a day of 5-minute bars: flat at 100 with VWAP 100 until 10:00, the trigger at 10:00, then a climb
function scenario(climb = 0.1) {
  const D = fake("1h", [{ d: "2026-11-30T09:30", c: 100, sv: 1, se: 1 }, ...[570, 630, 690, 750, 810, 870, 930].map((m) => ({ d: `2026-12-01T${hm(m)}`, c: 100, sv: 1, se: 1 }))]);
  const S = fake("15m", Array.from({ length: 26 }, (_, k) => ({ d: `2026-12-01T${hm(570 + 15 * k)}`, c: 100, l: 99.95, vwap: 100, sv: 1 })));
  const T5 = [];
  for (let k = 0; k < 78; k++) {
    const m = 570 + 5 * k, c = m < 600 ? 100 : 100 + climb * (m - 600) / 5;
    T5.push({ d: `2026-12-01T${hm(m)}`, c, h: c + 0.05, l: c - 0.05, sv: m >= 600 ? 1 : 0, se: m >= 600 ? 1 : 0 });
  }
  // 30 warm-up bars the day before
  const pre = Array.from({ length: 31 }, (_, k) => ({ d: `2026-11-30T${hm(570 + 5 * k)}`, c: 100 }));
  return { "1h": D, "15m": S, "5m": fake("5m", [...pre, ...T5]) };
}

test("the replay: enters on the trigger, exits at the target, and uses only closed bars", () => {
  const trio = E.TRIOS.find((x) => x.id === "day");
  const trades = E.backtest(scenario(), trio, { target: 50, stop: 40, delta: 0.5 });
  assert.equal(trades.length, 1);
  const x = trades[0];
  assert.equal(x.at, "2026-12-01T10:00");
  assert.equal(x.side, 1);
  assert.equal(x.how, "target");
  assert.equal(x.pnl, 50, "exactly the target");
  assert.equal(x.exit, x.entry + 1, "+$50 at delta 0.50 is a $1 move");
  const st = E.stats(trades);
  assert.equal(st.n, 1);
  assert.equal(st.targets, 1);
  assert.equal(st.byHour[10].wins, 1);
  // falling instead: the stop
  const down = E.backtest(scenario(-0.1), trio, {});
  assert.equal(down[0].how, "stop");
  assert.equal(down[0].pnl, -40);
  // the direction bar that closes at 10:30 says "down": at 10:05 it hadn't closed, so it doesn't stop the 10:00 entry
  const s = scenario();
  s["1h"].st.vwap[2] = -1; s["1h"].st.ema9[2] = -1;          // the 10:30 hour (closes 11:30)
  assert.equal(E.backtest(s, trio, {})[0].at, "2026-12-01T10:00");
  s["1h"].st.vwap[1] = -1; s["1h"].st.ema9[1] = -1;          // the 09:30 hour (closed 10:30): still after 10:05
  assert.equal(E.backtest(s, trio, {})[0].at, "2026-12-01T10:00");
});

test("now: ENTER, GET READY, WAIT, NO TRADE", () => {
  const trio = E.TRIOS.find((x) => x.id === "day"), s = scenario();
  assert.equal(E.present(s, trio, E.keyOf("2026-12-01", 605)).code, "ENTER");
  assert.equal(E.present(s, trio, E.keyOf("2026-12-01", 700)).code, "GET READY", "direction and setup, trigger long gone");
  s["15m"].bars.forEach((b) => { b.l = 101; });
  assert.equal(E.present(s, trio, E.keyOf("2026-12-01", 700)).code, "WAIT");
  s["1h"].st.ema9 = s["1h"].st.ema9.map(() => -1);
  assert.equal(E.present(s, trio, E.keyOf("2026-12-01", 700)).code, "NO TRADE");
});

test("take-profit and stop can be switched off", () => {
  const trio = E.TRIOS.find((x) => x.id === "day");
  const up = E.backtest(scenario(), trio, { useTarget: false });
  assert.equal(up.length, 1);
  assert.notEqual(up[0].how, "target", "no take-profit: it rides on");
  assert.ok(up[0].pnl > 50, "past the old target");
  assert.equal(up[0].exitAt.slice(0, 10), "2026-12-01");
  const down = E.backtest(scenario(-0.1), trio, { useStop: false });
  assert.notEqual(down[0].how, "stop");
  assert.ok(down[0].pnl < -40, "no stop: the loss runs past it");
  assert.ok(down[0].j > down[0].i);
});
