// The level read as a card: what price is doing at support or resistance, the chance of a break and why, and what
// the 30m-1h and 1-15 minute trends say. Used on the signal board and on each ticker's tab.
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const TREND = { up: "UP", down: "DOWN", flat: "MIXED" };

export function levelCard(r, opts = {}) {
  const card = el("div", "lr");
  if (!r) { card.append(el("span", "lr-wait", opts.error ? `Level read unavailable: ${opts.error}` : "Reading the 30-minute and 1-hour levels…")); return card; }
  const e = r.event;
  card.classList.add(e ? (e.tone > 0 ? "lr-g" : e.tone < 0 ? "lr-r" : "lr-w") : "lr-n");
  const head = el("div", "lr-head");
  head.append(el("b", "lr-word", e ? e.word : "BETWEEN LEVELS"));
  if (e) head.append(el("span", "lr-px", e.level.toFixed(2)));
  if (e && e.kind.endsWith("broke")) head.append(el("span", `lr-conf ${e.confirmed ? "yes" : "no"}`, e.confirmed ? "CONFIRMED 1H" : "30M ONLY"));
  if (r.odds) {
    const o = el("span", `lr-odds ${r.odds.chance >= 57 ? "hi" : r.odds.chance <= 43 ? "lo" : "mid"}`,
      `${r.odds.chance}% BREAK · ${r.odds.word.toUpperCase()}${r.odds.ifTested != null ? ` IF ${r.odds.ifTested.toFixed(2)} IS TESTED` : ""}`);
    o.title = `Chance the level breaks (${r.odds.word}). Tests of 30m–1h levels break about half the time; this only nudges that, from what held up in a backtest.`;
    head.append(o);
  }
  const trends = el("span", "lr-trends");
  trends.append(chip("30M–1H", r.htf.bias, r.htf.strong ? "30-minute and 1-hour TREND agree" : `30m ${r.htf.m30?.value ?? "—"}, 1h ${r.htf.h1?.value ?? "—"}`));
  if (r.ltf.n) trends.append(chip("1–15M", r.ltf.bias, r.ltf.bias !== "flat" && r.htf.bias !== "flat" && r.ltf.bias !== r.htf.bias ? "against the higher timeframes: a pullback until the 30-minute bars turn" : "the 1, 5 and 15-minute TREND"));
  head.append(trends);
  // when testing, the note's first sentence says what the head already shows
  card.append(head, el("p", "lr-note", e?.kind.endsWith("test") ? r.note.replace(/^.*?\.(\s|$)/, "") : r.note));
  if (r.odds?.reasons.length && !opts.compact) {
    const ul = el("ul", "lr-why");
    for (const x of r.odds.reasons.slice(0, 5)) {
      const li = el("li", x.w > 0 ? "brk" : "hold");
      li.append(el("i", "", x.w > 0 ? "▲ BREAK" : "▼ HOLD"), el("span", "", x.text));
      ul.append(li);
    }
    card.append(ul);
  }
  if (e?.others?.length && !opts.compact) card.append(el("p", "lr-more", `Also: ${e.others.map((o) => `${o.word.toLowerCase()} ${o.level.toFixed(2)}`).join(" · ")}`));
  return card;
}

function chip(label, bias, title) {
  const c = el("span", `lr-chip ${bias}`, `${label} ${TREND[bias]}`);
  c.title = title;
  return c;
}
