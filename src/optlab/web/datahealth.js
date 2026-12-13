// Is the data real and fresh? Where each price, candle and chain came from and how old it is, what to warn about
// loudly, and the data sources' health (the server's /api/health). Pure apart from healthPanel (a DOM card); tested.

// 4s, 3m, 2h
export function ageText(sec) {
  if (sec == null || !isFinite(sec)) return "?";
  const s = Math.max(0, Math.round(sec));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h`;
}

// How old a piece of data is now: its age on the server when it arrived (`age`), plus the time since (`recv`, ms).
export const ageNow = (d, now = Date.now()) => (d && d.age != null && d.recv ? d.age + (now - d.recv) / 1000 : null);

// The sources that matter for prices and charts; the options one depends on where chains come from.
export function keySources(health) {
  return ["Yahoo prices", "Yahoo candles", health?.options === "tastytrade" ? "Tastytrade options" : "CBOE options"];
}

// What to warn about, loudest first: [{level: "down" | "stale", text}].
//   health    /api/health's answer (and when it arrived: recv)
//   quote     the tab's live quote ({age, recv, stale, time})   bars: its candles' meta ({age, recv, stale, tf})
//   open      the market is open now                            lastAnswer: ms of optlab's last good answer
export function problems({ health, quote, bars, sym, open, lastAnswer, now = Date.now() }) {
  const out = [];
  if (lastAnswer && now - lastAnswer > 30000) out.push({ level: "down", text: `optlab's server hasn't answered for ${ageText((now - lastAnswer) / 1000)}: everything on screen is frozen` });
  const srv = health?.sources || {};
  // sources failing for the same reason (one outage) as one line
  const groups = new Map();
  for (const name of keySources(health)) {
    const s = srv[name];
    if (!s || s.state !== "down") continue;
    const g = groups.get(s.last_error) || { names: [], last_ok: s.last_ok };
    g.names.push(name);
    if (s.last_ok && (!g.last_ok || s.last_ok > g.last_ok)) g.last_ok = s.last_ok;
    groups.set(s.last_error, g);
  }
  for (const [err, g] of groups) {
    const since = g.last_ok ? `no good answer for ${ageText((health.now || now / 1000) - g.last_ok)}` : "not answering";
    out.push({ level: "down", text: `${g.names.join(", ")}: ${since} (${err})` });
  }
  const qa = ageNow(quote, now);
  if (quote && (quote.stale || (open && qa != null && qa > 60))) out.push({ level: "stale", text: `${sym} price is ${ageText(qa)} old` });
  const ba = ageNow(bars, now);
  if (bars?.stale) out.push({ level: "stale", text: `${sym} ${bars.tf} candles are ${ageText(ba)} old (the refresh failed)` });
  return out;
}

// The chip next to a price: "YAHOO · 3s", plus the last trade's time when it is old (after the close, a halt).
export function quoteChip(q, open, now = Date.now()) {
  if (!q) return { text: "", cls: "" };
  const a = ageNow(q, now), trade = q.time ? (now / 1000 - q.time) : null;
  const tradeTime = q.time ? new Date(q.time * 1000).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hour12: false }) : null;
  const oldTrade = trade != null && trade > (open ? 300 : 900);
  return {
    text: `${(q.source || "Yahoo").toUpperCase()} · ${ageText(a)}${oldTrade ? ` · LAST TRADE ${tradeTime} ET` : ""}`,
    cls: q.stale || (open && a > 60) ? "bad" : a > 15 ? "late" : "",
    title: `Price from ${q.source || "Yahoo"}, fetched ${ageText(a)} ago${tradeTime ? `; last trade at ${tradeTime} New York time` : ""}.${q.stale ? " The last refresh failed: this is the last good price." : ""}`,
  };
}

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

// The health panel: every source the server has used, up or down, when it last answered and its last error.
export function healthPanel(health, now = Date.now()) {
  const box = el("div", "hp");
  box.append(el("b", "hp-title", "DATA SOURCES"));
  const srv = Object.entries(health?.sources || {});
  if (!srv.length) { box.append(el("p", "hp-none", health ? "Nothing fetched yet." : "Checking…")); return box; }
  const t = health.now || now / 1000;
  for (const [name, s] of srv.sort(([a], [b]) => a.localeCompare(b))) {
    const row = el("div", `hp-row ${s.state}`);
    row.append(el("span", "hp-dot"), el("span", "hp-name", name), el("span", "hp-state", s.state === "up" ? "UP" : `DOWN · ${s.failures} failed`),
      el("span", "hp-when", s.last_ok ? `last answer ${ageText(t - s.last_ok)} ago` : "never answered"));
    box.append(row);
    if (s.last_error && (s.state === "down" || t - s.error_at < 600)) box.append(el("p", "hp-err", `${s.state === "down" ? "" : `${ageText(t - s.error_at)} ago: `}${s.last_error}`));
  }
  box.append(el("p", "hp-note", "One server fetches for every open tab: each source is asked at most once per refresh, and a source that fails is left alone for 30 s."));
  return box;
}
