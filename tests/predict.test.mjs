import test from "node:test";
import assert from "node:assert/strict";
import * as P from "../src/optlab/web/predict.js";

const clock = (day, minute) => ({ day, minute, weekday: true, open: minute >= 570 && minute < 960 });

test("slots cascade from the week to 10 minutes, and lock when they start", () => {
  const w = "W:2026-11-30";
  assert.deepEqual(P.children(w), ["D:2026-11-30", "D:2026-12-01", "D:2026-12-02", "D:2026-12-03", "D:2026-12-04"]);
  const hours = P.children("D:2026-12-01");
  assert.equal(hours.length, 7);
  assert.equal(hours[6], "H:2026-12-01T15:30");
  assert.equal(P.children("H:2026-12-01T15:30").length, 3, "the last hour is half an hour");
  assert.deepEqual(P.children("H:2026-12-01T10:30").slice(0, 2), ["T:2026-12-01T10:30", "T:2026-12-01T10:40"]);
  assert.equal(P.parentOf("T:2026-12-01T10:40"), "H:2026-12-01T10:30");
  assert.equal(P.parentOf("H:2026-12-01T10:30"), "D:2026-12-01");
  assert.equal(P.parentOf("D:2026-12-03"), w);
  assert.equal(P.weekId("2026-12-03"), w);
  assert.equal(P.currentWeek({ day: "2026-11-29", minute: 600, weekday: false }), w, "on a Sunday: next week");
  assert.equal(P.stateOf("T:2026-12-01T10:40", clock("2026-12-01", 639.5)), "future");
  assert.equal(P.stateOf("T:2026-12-01T10:40", clock("2026-12-01", 645)), "live");
  assert.equal(P.stateOf("T:2026-12-01T10:40", clock("2026-12-01", 650)), "done");
  assert.equal(P.stateOf(w, clock("2026-12-02", 700)), "live");
  assert.equal(P.stateOf(w, clock("2026-12-04", 960)), "done");
  assert.equal(P.label("D:2026-12-01"), "TUE 12/1");
  assert.equal(P.label("H:2026-12-01T15:30"), "15:30–16:00");
});

// A flat market between 95 and 105 for 60 days, then whatever the test needs.
const pad = (n) => String(n).padStart(2, "0");
function days(n, from = "2026-08-03") {
  const out = [];
  let d = from;
  while (out.length < n) {
    const wd = new Date(d + "T12:00:00Z").getUTCDay();
    if (wd > 0 && wd < 6) out.push(d);
    d = P.shiftDay(d, 1);
  }
  return out;
}
function range(n) {
  return days(n).map((d, i) => {
    const c = 100 + 4.5 * Math.sin(i / 3);
    return { d, o: c, h: Math.min(c + 0.8, 105), l: Math.max(c - 0.8, 95), c, v: 1000 };
  });
}

test("each condition is judged against the levels from before the slot", () => {
  const base = range(60), next = P.shiftDay(base.at(-1).d, 1);
  const day = (bar) => ({ daily: [...base, { d: next, ...bar }] });
  const lv = P.levelsAt(base, 126, 0.004, 100);
  assert.ok(lv.R > 104 && lv.R < 106 && lv.S > 94 && lv.S < 96, JSON.stringify(lv));
  const j = (bar) => P.judge(P.slotInputs(`D:${next}`, day(bar))).outcome;
  assert.deepEqual(j({ o: 103, h: 108, l: 102.5, c: 107, v: 1000 }), ["breakout"]);
  assert.deepEqual(j({ o: 103, h: 105, l: 102.5, c: 103.5, v: 1000 }), ["reject"]);
  assert.deepEqual(j({ o: 97, h: 97.5, l: 92, c: 93, v: 1000 }), ["breakdown"]);
  assert.deepEqual(j({ o: 97, h: 98, l: 95, c: 97.5, v: 1000 }), ["bounce"]);
  assert.deepEqual(j({ o: 99, h: 102, l: 98.8, c: 101.5, v: 3000 }), ["surge_up"]);
  assert.deepEqual(j({ o: 101, h: 101.2, l: 98, c: 98.5, v: 3000 }), ["surge_down"]);
  assert.deepEqual(j({ o: 100, h: 101, l: 99, c: 100.2, v: 1000 }), ["chop"]);
  assert.deepEqual(j({ o: 103, h: 109, l: 102.5, c: 108, v: 5000 }), ["breakout", "surge_up"], "a break on heavy volume is both");
  assert.equal(P.judge(P.slotInputs(`D:${P.shiftDay(next, 1)}`, day({ o: 1, h: 1, l: 1, c: 1, v: 1 }))), null, "no bars yet");
});

test("live status says how far a call has to go", () => {
  const jj = { O: 100, C: 103, H: 103.5, L: 99.5, V: 1000, N: 1000, R: 105, S: 95, tol: 1, outcome: ["chop"] };
  assert.match(P.liveStatus("breakout", jj).text, /needs \+1\.94% to close above 105/);
  assert.equal(P.liveStatus("chop", jj).ok, true);
  assert.match(P.liveStatus("surge_up", jj).text, /1\.0× normal/);
  assert.equal(P.liveStatus("breakout", { ...jj, C: 106, outcome: ["breakout"] }).ok, true);
  assert.match(P.liveStatus("bounce", { ...jj, C: 94, outcome: ["breakdown"] }).text, /breaking, not bouncing/);
});

test("chance comes from earlier slots in the same setup, and optlab calls the most likely", () => {
  const data = { daily: range(140) };
  const next = `D:${P.shiftDay(data.daily.at(-1).d, 1)}`;
  const rates = P.chances("D", data, next);
  assert.ok(rates.all.n > 70, String(rates.all.n));
  const sum = Object.values(rates.all.p).reduce((a, b) => a + b, 0);
  assert.ok(sum >= 0.99, "every slot shows at least one condition");
  const mid = P.chanceFor(rates, "mid");
  assert.ok(mid.p.chop > mid.p.breakout, "a range-bound stock mostly chops in the middle of its range");
  assert.equal(P.optlabCall(mid).call, "chop");
  assert.equal(P.chanceFor({ all: { n: 5, p: {} } }, "mid"), null, "too little history: no figure");
  // nothing from on or after the slot is used
  const hist = P.history("D", data, `D:${data.daily[100].d}`);
  assert.ok(hist.every((id) => id.slice(2) < data.daily[100].d));
});

test("a verdict records the outcome, the call's chance and optlab's call; the score compares them", () => {
  const base = range(140), day = P.shiftDay(base.at(-1).d, 1);
  const data = { daily: [...base, { d: day, o: 100, h: 101, l: 99, c: 100.3, v: 1000 }] };
  const id = `D:${day}`;
  const rates = P.chances("D", data, id);
  const v = P.verdict(id, "breakout", data, rates);
  assert.deepEqual(v.outcome, ["chop"]);
  assert.equal(v.hit, false);
  assert.ok(v.chance > 0 && v.chance < 0.5);
  assert.equal(v.optlab.call, "chop");
  assert.equal(v.optlab.hit, true);
  const s = P.score([
    { slot: id, call: "breakout", result: v },
    { slot: "D:2026-12-02", call: "chop", result: { ...v, hit: true, chance: 0.5 } },
    { slot: "T:2026-12-02T10:40", call: "chop", result: { closed: true } },
  ]);
  assert.equal(s.byKind.D.n, 2);
  assert.equal(s.byKind.D.you, 0.5);
  assert.equal(s.byKind.D.optlab, 1);
  assert.ok(Math.abs(s.byKind.D.chance - (v.chance + 0.5) / 2) < 1e-9);
  assert.equal(s.byKind.T.n, 0, "a closed-market slot isn't counted");
  assert.equal(s.byCond.breakout.you, 0);
});

test("calls under a slot that point the other way are flagged", () => {
  const calls = { "W:2026-11-30": "breakout", "D:2026-11-30": "breakdown", "D:2026-12-01": "surge_down", "D:2026-12-02": "chop" };
  assert.match(P.disagreement("W:2026-11-30", calls), /2 of 3 calls under it point down/);
  assert.equal(P.disagreement("W:2026-11-30", { ...calls, "D:2026-12-01": "bounce" }), null);
});

test("the drawn path uses the finest calls and restarts where the price really opened", () => {
  const w = "W:2026-11-30";
  const calls = { [w]: "breakout", "D:2026-12-01": "breakdown", "H:2026-12-02T10:30": "surge_up" };
  const around = () => ({ R: 105, S: 95, a: 2 });
  const segs = P.path(w, calls, 100, (id) => (id === "D:2026-12-01" ? 99 : null), around);
  assert.deepEqual(segs.map((s) => s.id), ["D:2026-12-01", "H:2026-12-02T10:30"], "the week's own shape gives way to its days'");
  assert.equal(segs[0].pts[0].p, 99, "Tuesday starts at its real open");
  assert.equal(segs[0].pts[0].t, 390);
  assert.ok(segs[0].pts.at(-1).p < 95);
  assert.equal(segs[1].pts[0].t, 2 * 390 + 60);
  assert.ok(segs[1].pts.at(-1).p > segs[1].pts[0].p);
  assert.deepEqual(P.path(w, { [w]: "chop" }, 100, () => null, around).map((s) => s.id), [w]);
});
