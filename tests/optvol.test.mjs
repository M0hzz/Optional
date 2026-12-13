// Options pricing on the page: what the card says, and the verdicts on SCORES.
import test from "node:test";
import assert from "node:assert/strict";
import { describeVol } from "../src/optlab/web/optvol.js";
import { edgeRows } from "../src/optlab/web/scores.js";

test("the card: IV against realised, and the earnings move against past reports", () => {
  const d = describeVol({ price: 100, iv: 0.45, rv20: 0.3, rv60: 0.28, ratio: 1.5, word: "pricey", iv_source: "30-day IV", days: 5, expected: 5.06, moved: 3.37,
    earnings: { date: "2026-12-17", when: "amc", expiration: "2026-12-18", strike: 100, straddle: 7, implied: 7, past: [{ move: 4 }, { move: -3 }], past_avg: 3.5, beat: 0, word: "rich" } });
  assert.match(d.ivrv.head, /OPTIONS PRICEY · IV 1.50×/);
  assert.match(d.ivrv.lines[1], /\$5\.06 \(±5\.1%\)/);
  assert.match(d.earn.head, /PRICED RICH · 2\.00× PAST/);
  assert.match(d.earn.lines[1], /\+4\.0%, −3\.0%; average 3\.5%, bigger than this priced move 0 of 2 times/);
  assert.equal(describeVol({ price: 100, iv: null, earnings: null }).ivrv, null);
});

test("verdicts: cheap must move more than the rest, pricey less", () => {
  const rows = [
    { word: "cheap", n: 40, more: 28, ratio: 1.2, open: 0 }, { word: "normal", n: 100, more: 40, ratio: 0.9, open: 0 },
    { word: "pricey", n: 40, more: 10, ratio: 0.7, open: 0 }, { word: "all", n: 180, more: 78, ratio: 0.9, open: 0 },
  ];
  const v = Object.fromEntries(edgeRows(rows, "ivrv").map((r) => [r.word, r]));
  assert.equal(v.cheap.tone, "good");
  assert.equal(v.pricey.tone, "good");
  assert.equal(v.all.verdict, "the baseline");
  assert.equal(edgeRows([{ word: "rich", n: 5, more: 1, open: 0 }, { word: "all", n: 5, more: 1, open: 0 }], "earn")[0].tone, "few");
});
