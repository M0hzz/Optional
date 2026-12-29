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

// ---------------------------------------------------------------- order assist (fills the ticket from live prices)
// An option contract symbol: SPY261127C00500000 → {root, date "2026-11-27", call, strike}.
export function parseOcc(sym) {
  const m = /^([A-Z]{1,6})(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/.exec(String(sym || "").replace(/\s+/g, "").toUpperCase());
  return m ? { root: m[1], date: `20${m[2]}-${m[3]}-${m[4]}`, call: m[5] === "C", strike: +m[6] / 1000 } : null;
}

// Stop and target around a buy: risk k daily ATRs, aim for twice that (2:1). TIGHT suits day trades, WIDE swings.
export const RISK = { tight: 0.25, normal: 0.5, wide: 1 };
export function bracket(limit, atr, risk = "normal") {
  const k = RISK[risk];
  if (!(limit > 0) || !(atr > 0) || !k || k * atr >= limit) return null;
  return { stop: r2(limit - k * atr), target: r2(limit + 2 * k * atr), risk: r2(k * atr) };
}

// As many as fit in `spend` dollars (an option is 100 shares), at least 1.
export function sizeFor(spend, limit, kind = "stock") {
  const each = limit * (kind === "option" ? 100 : 1);
  return each > 0 && spend > 0 ? Math.max(1, Math.floor(spend / each)) : 1;
}

// The limit for a contract from its quote: bid, mid or ask.
export function optionPrice(row, at = "mid") {
  if (!row) return null;
  const v = at === "bid" ? row.bid : at === "ask" ? row.ask : row.mid ?? (row.bid > 0 && row.ask > 0 ? (row.bid + row.ask) / 2 : null);
  return v > 0 ? r2(v) : null;
}

// The strikes worth showing in the picker: quoted ones (bid or ask), the n closest to the price, in strike order.
export function nearStrikes(rows, price, n = 30) {
  const q = (rows || []).filter((r) => r && r.occ && (r.bid > 0 || r.ask > 0));
  const near = price > 0 ? [...q].sort((a, b) => Math.abs(a.strike - price) - Math.abs(b.strike - price)).slice(0, n) : q.slice(0, n);
  return near.sort((a, b) => a.strike - b.strike);
}

// ---------------------------------------------------------------- follow: the trader picks up the ticker on screen
// The ticker a ticket is about (a contract's underlying).
export const rootOf = (sym) => { const s = String(sym || "").trim().toUpperCase().replace(/\s+/g, ""); return T_occ(s)?.root || s; };
const T_occ = (s) => parseOcc(s);

// What to do when you look at `sym`: "same" (already on it), "switch" (take it), "offer" (show a SWITCH TO button
// instead: following is off, or you're in the middle of a ticket: a preview waiting, typing in it, or prices you typed).
export function followAction(sym, { follow = true, current = "", pending = false, editing = false, typed = false } = {}) {
  if (!sym) return "same";
  if (rootOf(current) === sym) return "same";
  if (!follow || pending || editing || typed) return "offer";
  return "switch";
}

// The collapsed bar's line: open positions and their total P&L today.
export function positionsLine(positions) {
  const ps = (positions || []).filter((p) => p.qty);
  if (!ps.length) return { text: "no open positions", total: 0, n: 0 };
  const total = ps.reduce((a, p) => a + (p.pl || 0), 0);
  return { text: `${ps.length} open`, total: Math.round(total * 100) / 100, n: ps.length };
}
