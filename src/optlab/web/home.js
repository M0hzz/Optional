// The market monitor (on the OMNI-CONSOLE page) and the monitor dock.
//
//   MONITOR     symbols watched whether or not you hold anything on them: trend health, RVOL, structure, nearest levels.
//               The watch list is also what the console and the signal board read, with your tabs' tickers.
//   DOCK        the same watched symbols as a strip pinned to the bottom of every other page; a symbol's card shows
//               how it relates to the open tab's ticker (see rel.js).
//
// Quotes for the monitor come from a light route (no option chain), refreshed with every poll.
import * as B from "./board.js";
import * as LV from "./levels.js";
import * as R from "./rel.js";
import * as ST from "./structure.js";

const KEY = "optlab-sim-watch-v1";
const MAX_SYMBOLS = 24;
const INTRADAY = new Set(["1m", "5m", "15m", "30m", "1h"]);
const clean = (s) => String(s || "").trim().toUpperCase().replace(/[-/ ]/g, ".").replace(/[^A-Z0-9.]/g, "").slice(0, 8);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

export function createHome(app) {
  const { $, api, money, pct, tone } = app;
  let cfg = { watch: ["SPY", "QQQ", "NVDA"], range: "6M", tf: "1d", dock: true };
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || "null");
    if (saved && Array.isArray(saved.watch)) cfg = { ...cfg, ...saved };
    if (!LV.TF_RANGES[cfg.tf]) cfg.tf = "1d";
    // the home page's chains are gone: their tickers join the watch list, so nothing watched disappears
    if (Array.isArray(cfg.chains)) {
      for (const s of cfg.chains.flatMap((c) => [c.anchor, ...(c.links || [])]).map(clean))
        if (s && !cfg.watch.includes(s) && cfg.watch.length < MAX_SYMBOLS) cfg.watch.push(s);
      delete cfg.chains;
      localStorage.setItem(KEY, JSON.stringify(cfg));
    }
  } catch { /* defaults */ }
  const data = new Map();          // sym -> {quote, bars, barsAt, read, lv, err}
  let openCard = null;             // the dock symbol whose detail card is open

  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch { /* private window */ } };
  // the one ticker list the monitor, the console and the signal board share: watched symbols, the positions'
  // underlyings and every open tab's ticker
  const symbols = () => [...new Set([...cfg.watch, ...app.positions().map((p) => p.symbol), ...(app.tabSymbols?.() || [])])]
    .slice(0, MAX_SYMBOLS + 8);
  const why = (sym) => (cfg.watch.includes(sym) ? null : app.positions().some((p) => p.symbol === sym) ? "POSITION" : "TAB");
  const unitWord = () => (cfg.tf === "1d" ? "days" : cfg.tf === "1w" ? "weeks" : "bars");
  const get = (sym) => { if (!data.has(sym)) data.set(sym, {}); return data.get(sym); };

  function compute(sym) {
    const d = get(sym);
    if (!d.bars || !d.bars.length) return;
    const price = d.quote?.price ?? d.bars.at(-1).c;
    d.price = price;
    d.read = B.readBoard(B.withPrice(d.bars, price));
    d.lv = LV.findLevels(d.bars, LV.rangeBars(cfg.tf, cfg.range), price, 4, LV.TF_TOL[cfg.tf]);
    d.st = ST.read(ST.closedOnly(d.bars, cfg.tf, app.clock?.()), cfg.tf);
  }
  // Structure in one line: where price is among the places, and its latest behaviour there (no colour).
  function structLine(d) {
    const r = d.st, box = el("div", "mon-st");
    if (!r?.where) return box;
    const w = r.where;
    box.append(el("b", "", w.at ? `${w.inside ? "IN" : "AT"} ${ST.placeText(w.at)}` : w.value || "between places"));
    if (r.last && r.ago <= 6) box.append(el("span", "", ` · ${r.last.word} ${r.last.dir > 0 ? "▲" : "▼"} ${r.ago === 0 ? "now" : `${r.ago} ago`}`));
    box.title = `${ST.whereLine(w)}${r.last ? `\n${ST.eventLine(r.last, r.ago)}` : ""}`;
    return box;
  }

  async function refresh() {
    const syms = symbols();
    if (!syms.length) return render();
    const now = Date.now();
    const tf = cfg.tf, every = INTRADAY.has(tf) ? 25000 : 600000;
    const needBars = syms.filter((s) => !get(s).bars || get(s).tf !== tf || now - (get(s).barsAt || 0) > every);
    const jobs = needBars.map((s) => api(`/api/bars/${encodeURIComponent(s)}?tf=${tf}`).then((b) => {
      if (cfg.tf !== tf) return;
      Object.assign(get(s), { bars: b.bars, tf, avgVolume: b.levels.avg_volume, barsAt: Date.now(), err: null });
    }).catch((e) => { get(s).err = e.message; }));
    jobs.push(api(`/api/quotes?symbols=${encodeURIComponent(syms.join(","))}`).then((r) => {
      for (const [s, q] of Object.entries(r.quotes)) {
        if (q.error) get(s).err = q.error; else Object.assign(get(s), { quote: q, err: get(s).bars ? null : get(s).err });
      }
    }).catch(() => {}));
    await Promise.all(jobs);
    syms.forEach(compute);
    render();
  }

  // Live quotes from the page's fast loop (every 3 s): prices, trends and levels move with them.
  function applyQuotes(map) {
    for (const s of symbols()) {
      const q = map.get(s);
      if (!q) continue;
      const d = get(s);
      d.quote = q;
      if (d.bars) d.err = null;
      compute(s);
    }
    render();
  }

  // ------------------------------------------------------------ small pieces
  function trendChip(read) {
    const v = read?.verdict;
    const c = el("span", `chip-trend ${v ? v.tone : "flat"}`, v ? v.value : "…");
    if (v) c.title = v.text;
    return c;
  }

  function lights(read) {
    const box = el("span", "lights");
    for (const [key, label, name] of [["vwap", "V", "VWAP"], ["svwap", "SV", "Session VWAP"], ["ema9", "E9", "EMA 9"]]) {
      const v = read?.[key], dot = el("i", `light ${v ? "l-" + v.tone : "off"}`, label);
      dot.title = v ? `${name}: ${v.value}, ${v.text}` : key === "svwap" && (cfg.tf === "1d" || cfg.tf === "1w") ? `${name}: intraday only` : "not enough history";
      box.append(dot);
    }
    return box;
  }

  // Where the price sits between the nearest support and resistance.
  function rangeBar(price, lv, marks = []) {
    const s = lv?.support[0]?.price, r = lv?.resistance[0]?.price;
    const wrap = el("div", "rbar");
    const lo = s ?? price * 0.95, hi = r ?? price * 1.05;
    const pos = (v) => `${Math.min(100, Math.max(0, 100 * (v - lo) / (hi - lo))).toFixed(1)}%`;
    const track = el("div", "rbar-track");
    const dot = el("i", "rbar-dot");
    dot.style.setProperty("--x", pos(price));
    track.append(dot);
    for (const m of marks) if (m.v > lo && m.v < hi) { const k = el("i", `rbar-mark ${m.cls}`); k.style.setProperty("--x", pos(m.v)); k.title = m.title; track.append(k); }
    const ends = el("div", "rbar-ends");
    const left = el("span", "sup", s ? `S ${s.toFixed(2)} (${pct(100 * (s / price - 1), 1)})` : "no support below");
    const right = el("span", "res", r ? `R ${r.toFixed(2)} (${pct(100 * (r / price - 1), 1)})` : "no resistance above");
    if (s && price / s - 1 < 0.01) left.classList.add("near");
    if (r && r / price - 1 < 0.01) right.classList.add("near");
    ends.append(left, right);
    wrap.append(track, ends);
    return wrap;
  }

  const chg = (v) => { const c = el("span", "chg", v == null ? "" : pct(v, 2)); tone(c, v || 0); return c; };

  // ------------------------------------------------------------ the monitor
  function monitorCard(sym) {
    const d = get(sym), card = el("div", "mon");
    const head = el("div", "mon-head");
    const open = el("button", "mon-sym", sym);
    open.title = "Open a tab for this symbol";
    open.addEventListener("click", () => app.openSymbol(sym));
    let x;
    if (why(sym)) { x = el("span", "mon-from", why(sym)); x.title = `On the list because of an open ${why(sym) === "TAB" ? "tab" : "position"}; close it to remove`; }
    else {
      x = el("button", "mon-x", "×");
      x.setAttribute("aria-label", `Stop watching ${sym}`);
      x.addEventListener("click", () => { cfg.watch = cfg.watch.filter((s) => s !== sym); save(); render(); });
    }
    head.append(open, el("span", "mon-px", d.price != null ? money(d.price) : "…"), chg(d.quote?.change_pct), x);
    card.append(head);
    card.addEventListener("click", (e) => { if (!e.target.closest("button")) app.cardClick?.(sym); });
    card.addEventListener("mouseenter", () => app.cardSeen?.(sym, card));
    if (d.err && !d.bars) { card.append(el("p", "mon-err", d.err)); return card; }
    card.append(el("div", "mon-name", d.quote?.name || ""));
    const tr = el("div", "pos-trend");
    tr.append(trendChip(d.read), lights(d.read));
    card.append(tr);
    const stats = el("div", "mon-stats");
    // RVOL on intraday timeframes and the volume chip; structure (where price is, what it did there) on its own line
    const r1 = d.read?.rvol;
    const s1 = r1 ? el("span", `rd ${r1.tone}`, `RVOL ${r1.value}`) : el("span", "rd", "");
    s1.title = r1?.text || "";
    stats.append(s1, app.volChip(sym));
    card.append(stats, structLine(d));
    if (d.price != null) card.append(rangeBar(d.price, d.lv));
    app.decorate?.(sym, { price: d.price, lv: d.lv }, card);         // the console's read, timeframes and grade (omniui.js)
    return card;
  }

  function renderMonitor() {
    const syms = symbols();
    $("home-monitor").replaceChildren(...(app.order ? app.order(syms) : syms).map(monitorCard));
    const set = LV.TF_RANGES[cfg.tf].set;
    if (!(cfg.range in set)) cfg.range = LV.TF_RANGES[cfg.tf].start;
    const lab = el("span", "k", "LEVELS FROM");
    $("home-ranges").replaceChildren(lab, ...Object.keys(set).map((r) => {
      const b = el("button", "tg", r);
      b.setAttribute("aria-pressed", r === cfg.range);
      b.addEventListener("click", () => { cfg.range = r; save(); symbols().forEach(compute); render(); });
      return b;
    }));
    for (const b of $("home-tfs").children) if (b.dataset.tf) b.setAttribute("aria-pressed", b.dataset.tf === cfg.tf);
  }

  const side = (sym) => { const d = get(sym); return { bars: d.bars || [], changePct: d.quote?.change_pct ?? null, verdict: d.read?.verdict.value }; };

  // ------------------------------------------------------------ the dock (on every tab)
  function renderDock() {
    const dock = $("dock"), cur = app.currentSymbol();
    dock.hidden = !$("omni").hidden;                 // the console page already shows the monitor
    dock.classList.toggle("closed", !cfg.dock);
    $("dock-toggle").textContent = cfg.dock ? "MONITOR ▾" : "MONITOR ▴";
    const linked = new Set();
    const order = [...linked, ...symbols().filter((s) => !linked.has(s) && s !== cur)];
    const curSide = cur ? app.currentSide() : null;
    $("dock-chips").replaceChildren(...order.map((sym) => {
      const d = get(sym), chip = el("button", `dchip t-${d.read?.verdict.tone || "flat"}${linked.has(sym) ? " linked" : ""}${openCard === sym ? " on" : ""}`);
      const top = el("span", "dchip-top");
      top.append(el("b", "", sym), el("span", "", d.price != null ? money(d.price) : "…"), chg(d.quote?.change_pct));
      chip.append(top);
      let rel = null;
      if (linked.has(sym) && curSide && d.bars) rel = R.relation(curSide, side(sym));
      const vr = app.volRead(sym)?.pace?.rvol;
      const sub = el("span", "dchip-sub", rel ? `⛓ ${cur} ${rel.lead.replace(/ over 20 \w+$/, "")}${rel.flags.length ? " · " + rel.flags[0] : ""}`
        : `${d.read?.verdict.value ?? ""}${d.read?.rvol ? " · RVOL " + d.read.rvol.value : ""}${vr != null ? ` · VOL ${vr.toFixed(1)}×` : ""}`);
      if (vr >= 1.3) chip.classList.add(vr >= 2 ? "vheavy" : "vbusy");
      if (rel?.flags.length) sub.classList.add("flagged");
      chip.append(sub);
      chip.addEventListener("click", () => { openCard = openCard === sym ? null : sym; renderDock(); });
      return chip;
    }));
    const card = $("dock-card");
    card.hidden = !openCard || !cfg.dock;
    if (!card.hidden) {
      const sym = openCard, d = get(sym);
      card.replaceChildren();
      const head = el("div", "mon-head");
      const open = el("button", "tg", "OPEN TAB"); open.addEventListener("click", () => { openCard = null; app.openSymbol(sym); });
      const close = el("button", "mon-x", "×"); close.setAttribute("aria-label", "Close"); close.addEventListener("click", () => { openCard = null; renderDock(); });
      head.append(el("b", "mon-sym big", sym), el("span", "mon-px", d.price != null ? money(d.price) : "…"), chg(d.quote?.change_pct), open, close);
      const tr = el("div", "pos-trend"); tr.append(trendChip(d.read), lights(d.read));
      card.append(head, el("div", "mon-name", d.quote?.name || d.err || ""), tr);
      if (d.price != null) card.append(rangeBar(d.price, d.lv));
      if (cur && cur !== sym && curSide && d.bars) {
        const r = R.relation(curSide, side(sym));
        if (r) {
          const p = el("p", "dock-rel");
          p.textContent = `${cur} vs ${sym}: moves together ${r.corr == null ? "—" : r.corr.toFixed(2)} (${R.corrWord(r.corr)}), ${cur} moves ${r.beta == null ? "—" : r.beta.toFixed(2)}% per 1%, ${r.lead}.`;
          card.append(p);
          for (const f of r.flags) card.append(el("span", "flag", f));
        }
      }
    }
  }

  function render() {
    renderDock();
    document.body.classList.toggle("has-dock", !$("dock").hidden);
    if ($("omni").hidden) return;
    renderMonitor();
  }

  // ------------------------------------------------------------ wiring
  $("home-watch-add").addEventListener("submit", (e) => {
    e.preventDefault();
    for (const raw of $("home-watch-input").value.split(/[ ,]+/)) {
      const s = clean(raw);
      if (s && !cfg.watch.includes(s) && cfg.watch.length < MAX_SYMBOLS) cfg.watch.push(s);
    }
    $("home-watch-input").value = "";
    save(); refresh();
  });
  for (const b of $("home-tfs").children) {
    if (!b.dataset.tf) continue;
    b.addEventListener("click", () => {
      if (cfg.tf === b.dataset.tf) return;
      cfg.tf = b.dataset.tf;
      cfg.range = LV.TF_RANGES[cfg.tf].start;
      for (const d of data.values()) { d.read = null; d.lv = null; }        // stale until the new bars arrive
      save(); render(); refresh();
    });
  }
  $("dock-toggle").addEventListener("click", () => { cfg.dock = !cfg.dock; openCard = null; save(); renderDock(); });

  return { refresh, render, symbols, applyQuotes };
}
