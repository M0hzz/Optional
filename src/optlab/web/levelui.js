// The level read as a card: what price is doing at support or resistance, the chance of a break and why, and what
// the 30m-1h and 1-15 minute trends say. Used on the signal board and on each ticker's tab.
import { tfShort } from "./levelread.js";
import { backtestLine } from "./setup.js";
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const TREND = { up: "UP", down: "DOWN", flat: "MIXED" };

export function levelCard(r, opts = {}) {
  const card = el("div", "lr");
  if (!r) { card.append(el("span", "lr-wait", opts.error ? `Level read unavailable: ${opts.error}` : "Reading the 30-minute and 1-hour levels…")); return card; }
  const e = r.event;
  card.classList.add(e ? (e.tone > 0 ? "lr-g" : e.tone < 0 ? "lr-r" : "lr-w") : "lr-n");
  const head = el("div", "lr-head");
  const tfl = el("span", "lr-tf", `${tfShort(r.tf)} LEVELS`);
  tfl.title = `Support and resistance from the ${tfShort(r.tf)} chart, watched on ${tfShort(r.watch)} bars`;
  head.append(tfl, el("b", "lr-word", e ? e.word : "BETWEEN LEVELS"));
  if (e) head.append(el("span", "lr-px", e.level.toFixed(2)));
  const sh = e ? e.shared : (r.odds?.ifTested != null ? [r.support, r.resistance].find((l) => l?.price === r.odds.ifTested)?.shared : null);
  if (sh?.length) {
    const c = el("span", "lr-shared", `★ SHARED ${sh.map(tfShort).join("·")}`);
    c.title = `The ${tfShort(r.tf)} chart and the ${sh.map(tfShort).join(", ")} chart${sh.length > 1 ? "s" : ""} all have a level here`;
    head.append(c);
  }
  if (e && e.kind.endsWith("broke")) head.append(el("span", `lr-conf ${e.confirmed ? "yes" : "no"}`, e.confirmed ? `CONFIRMED ${tfShort(r.tf)}` : `${tfShort(r.watch)} ONLY`));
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
  if (r.odds && !r.odds.nudged && !opts.compact)
    card.append(el("p", "lr-more", `On ${tfShort(r.tf)} levels, about ${r.odds.base}% of tests broke in the backtest and nothing measured changed that, so the chance is just that. The reasons below are context, not odds.`));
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
  if (opts.setup !== undefined) card.append(setupBlock(opts.setup, opts.mood, opts));
  return card;
}

const STATE = { developing: "DEVELOPING", confirmed: "CONFIRMED", invalidated: "INVALIDATED", stale: "STALE" };

// The market's mood as a chip: "MARKET CHOPPY", with what it rests on in its title.
export function moodChip(m) {
  const c = el("span", `mood ${m ? m.word.replace(/ /g, "-") : "unknown"}`, `MARKET ${m ? m.word.toUpperCase() : "MOOD …"}`);
  if (m) c.title = [m.panicky ? `Panicky: ${m.why}` : null, m.er != null ? `SPY's last session on 30-min candles: efficiency ${m.er} (1 = a straight line, under 0.15 choppy, 0.35 and over trending)` : null,
                    m.vix != null ? `VIX ${m.vix.toFixed(1)}${m.vixChg != null ? ` (${m.vixChg >= 0 ? "+" : ""}${m.vixChg.toFixed(1)}% today)` : ""}` : null].filter(Boolean).join(". ");
  return c;
}

// The setup (setup.js): the verdict, its state, and what's for and against it.
export function setupBlock(s, mood, opts = {}) {
  const box = el("div", `su ${s?.good ? "su-good" : "su-none"}`);
  const head = el("div", "su-head");
  head.append(el("b", "su-verdict", s ? s.verdict : "NO GOOD SETUP RIGHT NOW"));
  if (s?.name && !s.good) head.append(el("span", `su-name ${s.dir > 0 ? "up" : s.dir < 0 ? "down" : ""}`, `${s.name}${s.dir ? (s.dir > 0 ? " ▲" : " ▼") : ""}`));
  if (s?.state) { const st = el("span", `su-state ${s.state}`, STATE[s.state]); st.title = s.stateWhy || ""; head.append(st); }
  if (s?.pros.length || s?.cons.length) head.append(el("span", "su-count", `${s.pros.length} FOR · ${s.cons.length} AGAINST`));
  head.append(moodChip(mood));
  box.append(head);
  if (s && !s.good) box.append(el("p", "su-reason", s.reason));
  if (s?.good) { const bt = backtestLine(s.tf); box.append(el("p", `su-bt ${bt.tone}`, bt.text)); }
  if (s?.replaced) box.append(el("p", "su-prev", s.replaced));
  if (s?.previous) box.append(el("p", "su-prev", `${s.previous.name} at ${s.previous.level.toFixed(2)}: INVALIDATED. ${s.previous.why}`));
  if (s && (s.pros.length || s.cons.length)) {
    const ul = el("ul", "su-why");
    for (const t of s.pros) { const li = el("li", "pro"); li.append(el("i", "", "+ FOR"), el("span", "", t)); ul.append(li); }
    for (const t of s.cons) { const li = el("li", "con"); li.append(el("i", "", "− AGAINST"), el("span", "", t)); ul.append(li); }
    if (opts.compact) ul.classList.add("compact");
    box.append(ul);
  }
  return box;
}

function chip(label, bias, title) {
  const c = el("span", `lr-chip ${bias}`, `${label} ${TREND[bias]}`);
  c.title = title;
  return c;
}
