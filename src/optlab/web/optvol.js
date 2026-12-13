// Are options cheap or expensive right now (the server's voledge.py): IV against how much the stock has actually
// been moving, and, with a report coming, the move the options price for it against the stock's past reports.
// Neither says which way the stock goes; both say whether buying options is a good way to make the trade.
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const pc = (x) => `${(100 * x).toFixed(0)}%`;
const money = (x) => `$${x.toFixed(2)}`;
const fmtDay = (iso) => new Date(iso + "T12:00:00Z").toLocaleDateString([], { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const WHEN = { amc: " after the close", bmo: " before the open", unknown: "" };

export const IVRV_TEXT = {
  cheap: "Options are cheap next to how much the stock has been moving: a better time to buy them than usual.",
  normal: "Options are priced about as usual next to how much the stock has been moving.",
  pricey: "Options are pricey next to how much the stock has been moving: buying them, the stock has to move more than it has been to pay off.",
};
export const EARN_TEXT = {
  rich: "The options price a bigger move than this stock usually makes on a report: holding options through it tends to lose as the price drops after.",
  normal: "The options price about the move this stock usually makes on a report.",
  cheap: "The options price a smaller move than this stock usually makes on a report.",
};

// What the card says, as plain data (tested): {ivrv: {word, head, lines}, earn: {word, head, lines} | null}
export function describeVol(v) {
  if (!v) return null;
  const out = { ivrv: null, earn: null };
  if (v.iv && v.rv20) {
    out.ivrv = {
      word: v.word, head: `OPTIONS ${v.word.toUpperCase()} · IV ${v.ratio.toFixed(2)}× WHAT IT'S BEEN MOVING`,
      lines: [
        `Options price ${pc(v.iv)} a year (${v.iv_source}); the stock has moved at ${pc(v.rv20)} over the last 20 sessions${v.rv60 ? ` (${pc(v.rv60)} over 60)` : ""}.`,
        `Over the next ${v.days} sessions an at-the-money straddle costs about ${money(v.expected)} (±${(100 * v.expected / v.price).toFixed(1)}%); at its recent pace the stock moves about ${money(v.moved)}.`,
        IVRV_TEXT[v.word],
      ],
    };
  }
  const e = v.earnings;
  if (e) {
    const lines = [];
    if (e.implied) lines.push(`Report ${fmtDay(e.date)}${WHEN[e.when] ?? ""}: the ${e.expiration} straddle at ${e.strike} costs ${money(e.straddle)}, a ±${e.implied.toFixed(1)}% move.`);
    else lines.push(`Report ${fmtDay(e.date)}${WHEN[e.when] ?? ""}: no straddle price for the first expiration after it yet.`);
    if (e.past?.length) {
      lines.push(`Last ${e.past.length} reports: ${e.past.map((p) => `${p.move >= 0 ? "+" : "−"}${Math.abs(p.move).toFixed(1)}%`).join(", ")}; average ${e.past_avg.toFixed(1)}%${e.beat != null ? `, bigger than this priced move ${e.beat} of ${e.past.length} times` : ""}.`);
    } else lines.push("No past reports to compare with (Nasdaq didn't answer, or there are none).");
    if (e.word) lines.push(EARN_TEXT[e.word]);
    out.earn = { word: e.word, head: e.word ? `EARNINGS MOVE ${e.word === "rich" ? "PRICED RICH" : e.word === "cheap" ? "PRICED CHEAP" : "PRICED NORMAL"}${e.implied && e.past_avg ? ` · ${(e.implied / e.past_avg).toFixed(2)}× PAST` : ""}` : "EARNINGS AHEAD", lines };
  }
  return out;
}

export function optCard(v, err) {
  const card = el("div", "ov");
  card.append(el("div", "ov-title", "OPTIONS PRICING"));
  if (!v) { card.append(el("p", "ov-line", err ? `Unavailable: ${err}` : "Reading the option prices…")); return card; }
  const d = describeVol(v);
  for (const part of [d.ivrv, d.earn]) {
    if (!part) continue;
    const box = el("div", `ov-part ${part.word || "none"}`);
    box.append(el("b", "ov-head", part.head));
    for (const l of part.lines) box.append(el("p", "ov-line", l));
    card.append(box);
  }
  if (!d.ivrv && !d.earn) card.append(el("p", "ov-line", "No implied volatility for this ticker's options right now."));
  card.append(el("p", "ov-foot", "Each reading is saved and graded on SIGNALS → SCORES: did the stock move more or less than the options priced?"));
  return card;
}
