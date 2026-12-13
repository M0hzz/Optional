import test from "node:test";
import assert from "node:assert/strict";
import * as R from "../src/optlab/web/replayui.js";

const bar = (d, o, c) => ({ d, o, h: Math.max(o, c), l: Math.min(o, c), c, v: 1 });

test("economic releases you list: date, New York time and name", () => {
  assert.deepEqual(R.parseEcon("2026-12-10 08:30 CPI\n\nnonsense\n2026-12-10 14:00 FOMC\n2026-12-11 retail sales"), [
    { day: "2026-12-10", minute: 510, label: "CPI" }, { day: "2026-12-10", minute: 840, label: "FOMC" },
    { day: "2026-12-11", minute: 570, label: "retail sales" }]);
});

test("big opening gaps from intraday candles", () => {
  const b = [bar("2026-12-09T15:55", 100, 100), bar("2026-12-10T09:30", 101.5, 101), bar("2026-12-10T09:35", 101, 101), bar("2026-12-11T09:30", 101.2, 101)];
  assert.deepEqual(R.gaps(b).map((g) => [g.day, +g.pct.toFixed(2)]), [["2026-12-10", 1.5]], "1.5% counts, 0.2% doesn't");
});

test("the board as of a moment: every timeframe's last closed candle, none still forming", () => {
  const fine = ["09:30", "09:35", "09:40", "09:45"].map((t) => bar(`2026-12-10T${t}`, 1, 1));
  const hour = [bar("2026-12-09T15:30", 1, 1), bar("2026-12-10T09:30", 1, 1)];
  const day = [bar("2026-12-09", 1, 1), bar("2026-12-10", 1, 1)];
  const r = R.asOf([{ tf: "5m", bars: fine }, { tf: "1h", bars: hour }, { tf: "1d", bars: day }], "2026-12-10T09:40");
  assert.deepEqual(r.map((f) => f.j), [2, 0, 0], "at 09:45: the 09:40 five-minute candle; yesterday's last hour and day");
  assert.equal(R.closeOf("2026-12-10T09:40", "5m"), "12-10 09:45");
  assert.equal(R.closeOf("2026-12-10T15:30", "1h"), "12-10 16:00", "the last hour closes at 16:00");
});
