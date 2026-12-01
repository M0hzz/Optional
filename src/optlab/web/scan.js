// The scanner: one side's contracts across every expiration, measured the same way and ranked. Pure; tested.
//
//   COST          the ask x 100: what one contract costs
//   DELTA         how much the option moves per $1 in the stock, per share (|delta|)
//   PER $1 MOVE   |delta| x 100: dollars one contract gains or loses when the stock moves $1
//   PER $100      PER $1 MOVE for every $100 spent: the most stock exposure for the money
//   DECAY / DAY   theta x 100: what one contract loses to time each day if nothing else changes
//   SPREAD        (ask - bid) / mid: what buying and selling straight away costs
//   BEST TRADE-OFF  nothing else is both cheaper and has more delta. Every other contract is beaten on both by one
//                 of these, so this short list is all a "lowest price, highest delta" search needs. On a tie, the one
//                 that loses less to time each day wins.
import { isLottery } from "./decide.js";

const slower = (a, b) => (a.decay ?? Infinity) - (b.decay ?? Infinity);      // ties: the one losing less a day
export const SORTS = {
  best: { label: "BEST TRADE-OFF", by: (a, b) => a.cost - b.cost, only: (r) => r.best },
  cheap: { label: "CHEAPEST", by: (a, b) => a.cost - b.cost || b.adelta - a.adelta || slower(a, b) },
  delta: { label: "HIGHEST DELTA", by: (a, b) => b.adelta - a.adelta || a.cost - b.cost || slower(a, b) },
  bang: { label: "MOST PER $100", by: (a, b) => b.perHundred - a.perHundred || slower(a, b) },
  decay: { label: "LEAST DECAY / DAY", by: (a, b) => (a.decay ?? Infinity) - (b.decay ?? Infinity) },
  spread: { label: "TIGHTEST SPREAD", by: (a, b) => (a.spreadPct ?? Infinity) - (b.spreadPct ?? Infinity) },
};

export function enrich(rows) {
  return rows.filter((r) => r.ask > 0 && r.delta != null).map((r) => {
    const cost = r.ask * 100, adelta = Math.abs(r.delta), mid = r.bid > 0 ? (r.bid + r.ask) / 2 : null;
    const lot = isLottery({ delta: r.delta, bid: r.bid, ask: r.ask, dte: r.dte });
    return { ...r, cost, adelta, perMove: adelta * 100, perHundred: (adelta * 100) / (cost / 100),
             decay: r.theta != null ? Math.abs(r.theta) * 100 : null, spreadPct: mid ? (100 * (r.ask - r.bid)) / mid : null,
             lottery: lot.lottery, lotteryWhy: lot.why };
  });
}

// Marks the best trade-offs: walking from cheapest up, a contract counts only if it has more delta than every cheaper one.
export function markBest(rows) {
  let most = -1;
  const sorted = [...rows].sort((a, b) => a.cost - b.cost || b.adelta - a.adelta || slower(a, b));
  const best = new Set();
  for (const r of sorted) if (r.adelta > most + 1e-9) { best.add(r); most = r.adelta; }
  return rows.map((r) => ({ ...r, best: best.has(r) }));
}

// Filter, mark and sort: {budget, minDelta, hideLottery, sort}. The best trade-offs are worked out among what passes
// the filters, so "best" always means best of what you'd consider.
export function scan(rows, { budget = Infinity, minDelta = 0, hideLottery = true, sort = "best" } = {}) {
  const kept = enrich(rows).filter((r) => r.cost <= budget && r.adelta >= minDelta && !(hideLottery && r.lottery));
  const s = SORTS[sort] || SORTS.best;
  return markBest(kept).filter((r) => !s.only || s.only(r)).sort(s.by);
}
