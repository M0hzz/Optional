// Order tickets for the trading panel (pure: no page, no network). A ticket is only a suggestion filled into the
// form: the server checks it again at PREVIEW, and nothing is sent until you press PLACE.

const r2 = (p) => (p >= 1 ? Math.round(p * 100) / 100 : Math.round(p * 10000) / 10000);

// From a behaviour on the Omni-Console. AGAINST means price tends to go the OTHER way, so its direction flips.
// Up: buy shares at the behaviour's price, sized to fit maxPerTrade, with a stop and target one expected move
// (the measured impact) either side. Down: sell what you hold, else no stock ticket (optlab doesn't short): a put.
export function fromAlert(a, { maxPerTrade = 1000, held = 0 } = {}) {
  if (!a || !a.price || !a.dir) return { order: null, note: "That behaviour has no price to trade from." };
  const dir = a.grade?.tier === "against" ? -a.dir : a.dir;
  const signal = { sym: a.sym, tf: a.tf, kind: a.kind, dir, word: a.word, tier: a.grade?.tier, edge: a.grade?.edge ?? null,
    impact: a.impact ?? null, at: a.at };
  const price = r2(a.price), move = a.impact != null ? Math.abs(a.impact) : null;
  if (dir > 0) {
    const qty = Math.max(1, Math.floor(maxPerTrade / price));
    const order = { kind: "stock", symbol: a.sym, side: "buy", qty, limit: price };
    if (move && move < price) Object.assign(order, { stop: r2(price - move), target: r2(price + move) });
    return { order, signal, note: `${a.sym} ${a.word} (${(a.grade?.tier || "").toUpperCase()}): buy at the behaviour's price` +
      (order.stop ? `, stop and target one expected move ($${move.toFixed(2)}) away.` : ".") + " Check the limit against the live price." };
  }
  if (held > 0) {
    return { order: { kind: "stock", symbol: a.sym, side: "sell", qty: held, limit: price }, signal,
      note: `${a.sym} points down: sell the ${held} share${held === 1 ? "" : "s"} you hold.` };
  }
  return { order: null, signal, note: `${a.sym} points down. optlab doesn't short stock: to trade it, buy a put from ${a.sym}'s tab (SEND TO TICKET).` };
}

// From a contract picked on a ticker's tab: buy one to open at the ask.
export function fromContract(row, { qty = 1 } = {}) {
  if (!row?.occ || !(row.ask > 0)) return { order: null, note: "That contract has no ask price right now." };
  return { order: { kind: "option", symbol: row.occ.replace(/\s+/g, ""), side: "buy", qty, limit: r2(row.ask) },
    note: `Buy ${qty} ${row.occ.replace(/\s+/g, "")} at the ask ($${row.ask}); a lower limit may fill cheaper, or not at all.` };
}

// From a position: sell (close) all of it at its current price.
export function fromPosition(p) {
  if (!p || !(p.qty > 0)) return { order: null, note: "Only long positions can be sold here." };
  return { order: { kind: p.kind, symbol: p.symbol, side: "sell", qty: p.qty, limit: r2(p.price || p.avg || 0) || "" },
    note: `Close ${p.qty} ${p.symbol} at about its current price.` };
}
