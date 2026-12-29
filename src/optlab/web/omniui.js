// The OMNI-CONSOLE tab: every ticker you have open (tabs and the market monitor) on six timeframes at once, every
// structure behaviour graded by what it has been worth (omni.js), one read per ticker, and alerts on whatever page is
// open. It runs in the background from page load: each timeframe is re-read after its candles can have changed, all
// tickers are swept together, and a new behaviour on a just-closed candle pops up if it is loud enough.
import * as O from "./omni.js";
import { IMPACT } from "./impact.js";

const CFG_KEY = "optlab-omni-v1", LOG_KEY = "optlab-omni-log-v1", LOG_MAX = 400;
const EVERY = { "1m": 20e3, "5m": 40e3, "15m": 90e3, "30m": 120e3, "1h": 180e3, "1d": 600e3 };   // ms between reads
const CLOSED_EVERY = 300e3, TICK = 5e3, PAR = 6;
const SHORT = { "failed-break": "FAILED", "break-hold": "BREAK", "retest-held": "RETEST", rejection: "REJECT", reentry: "VALUE",
                "gap-held": "GAP", "gap-filled": "FILL" };

const read = (k, d) => { try { return { ...d, ...JSON.parse(localStorage.getItem(k) || "{}") }; } catch { return d; } };
const readList = (k) => { try { const v = JSON.parse(localStorage.getItem(k) || "[]"); return Array.isArray(v) ? v : []; } catch { return []; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* full or blocked */ } };
const el = (tag, cls = "", text = "") => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
const pad = (x) => String(x).padStart(2, "0");
const sgn = (x, d = 2) => `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(d)}`;
// a.at is minutes since 1970 on the New York clock
const whenOf = (at, today) => {
  const d = new Date(at * 60000), day = d.toISOString().slice(0, 10), hm = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  return day === today ? hm : `${day.slice(5)} ${hm}`;
};

export function createOmni(app) {
  const { $ } = app;
  const cfg = read(CFG_KEY, { floor: "proven", sound: true, notify: false, paused: false, all1m: false, tiers: ["proven", "against", "leans", "unproven"], only: null, view: "cards" });
  const bars = new Map(), got = new Map(), cache = new Map(), seen = new Set();
  const log = readList(LOG_KEY).filter((a) => a && a.id && a.grade);          // alerts that popped up, kept across reloads
  for (const a of log) seen.add(a.id);
  const fresh = new Map();         // sym -> loud alerts not looked at yet (the card glows)
  let current = [], reads = new Map(), swept = 0, sweepMs = 0, busy = false, first = true, unread = 0, errors = 0, audio = null;

  const save = () => write(CFG_KEY, cfg);

  // ------------------------------------------------------------ the engine
  async function fetchDue(syms) {
    const now = Date.now(), open = app.clock().open, jobs = [];
    for (const s of syms) for (const tf of O.TFS) {
      const k = `${s}|${tf}`, last = got.get(k) || 0;
      if (now - last < (open || !bars.has(k) ? EVERY[tf] : Math.max(EVERY[tf], CLOSED_EVERY))) continue;
      jobs.push(async () => {
        got.set(k, Date.now());
        try { bars.set(k, (await app.api(`/api/bars/${encodeURIComponent(s)}?tf=${tf}`)).bars || []); }
        catch { errors++; }
      });
    }
    for (let i = 0; i < jobs.length; i += PAR) await Promise.all(jobs.slice(i, i + PAR).map((j) => j()));
    return jobs.length;
  }

  async function tick() {
    if (busy || cfg.paused) return;
    const syms = app.symbols();
    if (!syms.length) { current = []; reads = new Map(); render(); return; }
    busy = true;
    try {
      errors = 0;
      const n = await fetchDue(syms);
      if (!n && !first) return;
      const t0 = performance.now(), clock = app.clock(), all = [];
      reads = new Map();
      for (const s of syms) {
        const byTf = Object.fromEntries(O.TFS.map((tf) => [tf, bars.get(`${s}|${tf}`)]));
        const al = O.analyze(s, byTf, clock, IMPACT, cache);
        reads.set(s, O.readTicker(al));
        all.push(...al);
      }
      current = all;
      sweepMs = performance.now() - t0;
      swept = Date.now();
      const news = O.fresh(all, seen, first);
      first = false;
      if (news.length) alertOn(news);
    } finally { busy = false; }
    render();
  }

  // ------------------------------------------------------------ alerts
  function alertOn(news) {
    const stamp = Date.now();
    for (const a of news) log.unshift({ ...a, fired: stamp });
    log.splice(LOG_MAX);
    write(LOG_KEY, log);
    const loud = news.filter((a) => O.loud(a, cfg.floor));
    if (!loud.length) return;
    if (!app.onOmni()) unread += loud.length;
    for (const a of loud) fresh.set(a.sym, (fresh.get(a.sym) || 0) + 1);
    badge();
    toast(loud);
    if (cfg.sound) beep(loud[0]);
    if (cfg.notify && typeof Notification !== "undefined" && Notification.permission === "granted") {
      const body = loud.slice(0, 4).map((a) => `${a.sym} ${O.TF_LABEL[a.tf]} ${a.word} (${O.TIER_WORD[a.grade.tier]})`).join("\n");
      try { new Notification(loud.length === 1 ? "optlab omni" : `optlab omni: ${loud.length} alerts`, { body, tag: "optlab-omni" }); } catch { /* not allowed */ }
    }
  }

  function toast(list) {
    const box = $("sb-toasts");
    for (const a of list.slice(0, 3)) {
      const t = el("button", `toast om-toast om-${a.grade.tier}`);
      t.append(tierChip(a.grade.tier), el("b", "", `${a.sym} · ${O.TF_LABEL[a.tf]}`), el("span", "", `${a.dir > 0 ? "▲" : "▼"} ${a.word} · ${impactShort(a)}`));
      t.addEventListener("click", () => { t.remove(); app.showOmni(); });
      box.prepend(t);
      setTimeout(() => t.classList.add("out"), 12000);
      setTimeout(() => t.remove(), 12600);
    }
    if (list.length > 3) {
      const more = el("button", "toast om-toast", `+${list.length - 3} more · open OMNI`);
      more.addEventListener("click", () => { more.remove(); app.showOmni(); });
      box.append(more);
      setTimeout(() => more.remove(), 12600);
    }
    while (box.children.length > 6) box.lastChild.remove();
  }

  // a short tone: higher for up, lower for down, two notes for AGAINST
  function beep(a) {
    try {
      audio ||= new (window.AudioContext || window.webkitAudioContext)();
      if (audio.state === "suspended") audio.resume();
      const notes = a.grade.tier === "against" ? [520, 390] : [a.dir > 0 ? 880 : 440];
      notes.forEach((f, k) => {
        const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + k * 0.18;
        o.frequency.value = f; o.type = "square";
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.06, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
        o.connect(g).connect(audio.destination); o.start(t); o.stop(t + 0.17);
      });
    } catch { /* no audio here */ }
  }

  function badge() { $("tab-omni").querySelector("small").textContent = unread ? String(unread) : ""; }

  // ------------------------------------------------------------ words
  const tierChip = (t) => el("span", `om-tier om-${t}`, O.TIER_WORD[t]);
  function impactShort(a) {
    const g = a.grade;
    if (g.tier === "against") return `has gone the other way (${sgn(g.edge)} ATR)`;
    if (a.impact != null) return `${sgn(g.edge)} ATR ≈ $${Math.abs(a.impact).toFixed(2)}/sh in ${O.horizonText(a.tf)}`;
    return "no measured edge";
  }
  function impactLong(a) {
    const g = a.grade, n = `${g.n} case${g.n === 1 ? "" : "s"}`, src = g.where === "all" ? "all timeframes together" : `on ${O.TF_LABEL[a.tf].toLowerCase()} candles`;
    const h = O.horizonText(a.tf);
    if (g.tier === "proven") return `PROVEN ${src}: price went ${sgn(g.edge)} ATR further its way than usual over the next ${h} (±${(g.ci ?? 0).toFixed(2)}, ${n}). Today's ATR makes that ≈ $${Math.abs(a.impact ?? 0).toFixed(2)} a share.`;
    if (g.tier === "leans") return `Leans ${sgn(g.edge)} ATR its way over ${h} ${src}, in both halves of the period, but not proven (${n}). ≈ $${Math.abs(a.impact ?? 0).toFixed(2)} a share.`;
    if (g.tier === "against") return `AGAINST: after this, price has gone the OTHER way: ${sgn(g.edge)} ATR over ${h} ${src} (${n}). Don't follow it; it may be a fade.`;
    return g.edge == null ? "Not measured yet." : `No measurable edge ${src}: ${sgn(g.edge)} ATR over ${h} (${g.verdict?.toLowerCase()}, ${n}).`;
  }

  // ------------------------------------------------------------ the page
  function render() {
    badge();
    if (!app.onOmni()) return;
    renderBar();
    renderMatrix();
    renderFeed();
    app.redrawCards?.();
  }

  function renderBar() {
    const box = $("om-bar"), syms = app.symbols(), clock = app.clock();
    const nextClose = Math.ceil(60 - (clock.minute % 1) * 60);
    const st = el("div", "om-status");
    const dot = el("span", `om-dot${cfg.paused ? " off" : busy ? " busy" : ""}`);
    const age = swept ? Math.round((Date.now() - swept) / 1000) : null;
    st.append(dot, el("b", "", cfg.paused ? "PAUSED" : `WATCHING ${syms.length} TICKER${syms.length === 1 ? "" : "S"} × ${O.TFS.length} TIMEFRAMES`),
      el("span", "", swept ? `swept ${age}s ago in ${Math.round(sweepMs)} ms` : "first sweep…"),
      el("span", "", clock.open ? `next 1-min close in ${nextClose}s` : "market closed: last session's behaviours"));
    if (errors) st.append(el("span", "om-err", `${errors} read${errors === 1 ? "" : "s"} failed; retrying`));
    const ctl = el("div", "om-ctl");
    const grp = (label, opts, val, on) => {
      const g = el("div", "toggles"); g.append(el("span", "k", label));
      for (const [v, t, tip] of opts) { const b = el("button", "tg", t); b.setAttribute("aria-pressed", val === v); b.title = tip; b.addEventListener("click", () => on(v)); g.append(b); }
      return g;
    };
    ctl.append(
      grp("POP UP", [["proven", "PROVEN", "Pop up PROVEN behaviours, and AGAINST ones as a warning"], ["leans", "+ LEANS", "Also behaviours that lean the right way but aren't proven"], ["all", "EVERYTHING", "Every new behaviour"]],
        cfg.floor, (v) => { cfg.floor = v; save(); render(); }),
      flag("SOUND", cfg.sound, "A short tone with each pop-up (high for up, low for down, two notes for AGAINST)", () => { cfg.sound = !cfg.sound; save(); if (cfg.sound) beep({ dir: 1, grade: { tier: "proven" } }); render(); }),
      flag("SYSTEM ALERTS", cfg.notify, "Also as system notifications, when the browser allows", toggleNotify),
      flag(cfg.paused ? "RESUME" : "PAUSE", cfg.paused, "Stop reading and alerting", () => { cfg.paused = !cfg.paused; save(); render(); if (!cfg.paused) tick(); }));
    box.replaceChildren(st, ctl);
  }
  function flag(text, on, tip, fn) { const b = el("button", "tg", text); b.setAttribute("aria-pressed", !!on); b.title = tip; b.addEventListener("click", fn); return b; }
  async function toggleNotify() {
    if (typeof Notification === "undefined") return;
    if (!cfg.notify && Notification.permission === "default") await Notification.requestPermission();
    cfg.notify = !cfg.notify && Notification.permission === "granted";
    save(); render();
  }

  function renderView() {
    const g = el("div", "toggles"); g.append(el("span", "k", "VIEW"));
    for (const [v, t, tip] of [["cards", "CARDS", "One card per ticker: price, trend, volume, the console's read and room to run"],
                               ["table", "TABLE", "One compact row per ticker, for long lists"]]) {
      const b = el("button", "tg", t); b.title = tip; b.setAttribute("aria-pressed", cfg.view === v);
      b.addEventListener("click", () => { cfg.view = v; save(); render(); });
      g.append(b);
    }
    $("om-view").replaceChildren(g);
    $("om-matrix").hidden = cfg.view !== "table";
    $("home-monitor").hidden = cfg.view === "table";
  }

  // The strongest behaviours in play on each timeframe for one ticker: PROVEN first, then AGAINST, LEANS, UNPROVEN.
  function byTf(s) {
    const mine = current.filter((a) => a.sym === s && a.inPlay && (a.shown || cfg.all1m))
      .sort((p, q) => O.TIERS.indexOf(p.grade.tier) - O.TIERS.indexOf(q.grade.tier) || Math.abs(q.grade.edge || 0) - Math.abs(p.grade.edge || 0) || q.at - p.at);
    return O.TFS.map((tf) => ({ tf, here: mine.filter((x) => x.tf === tf) }));
  }
  const cellChip = (a) => {
    const c = el("span", `om-c om-${a.grade.tier} ${a.dir > 0 ? "up" : "dn"}`, `${a.dir > 0 ? "▲" : "▼"} ${SHORT[a.kind] || a.kind}`);
    return c;
  };
  const cellTip = (here) => here.slice(0, 4).map((x) => `${x.dir > 0 ? "▲" : "▼"} ${x.word} ${x.place} · ${x.age === 0 ? "last candle" : `${x.age} candles ago`}\n${impactLong(x)}`).join("\n\n");
  const readClass = (r) => (!r ? "" : r.dir > 0 ? "up" : r.dir < 0 ? "dn" : r.state === "MIXED" ? "mix" : "quiet");
  function roomLine(top, d) {
    const rm = O.room(top.dir, d.price, top.impact, d.lv);
    if (!rm) return null;
    const what = rm.side === "R" ? "resistance" : "support";
    if (rm.kind === "open") return el("div", "om-room open", `room: no ${what} that way on these levels`);
    const p = el("div", `om-room ${rm.kind}`, rm.kind === "blocked"
      ? `≈ $${rm.need.toFixed(2)} expected, ${rm.side} $${rm.dist.toFixed(2)} away: RUNS INTO ${rm.side}`
      : `room: ${rm.side} $${rm.dist.toFixed(2)} away, ≈ $${rm.need.toFixed(2)} expected`);
    p.title = `The next ${what} (${rm.level.toFixed(2)}, from the monitor's levels) against the measured typical move. A reality check, not part of the grade.`;
    return p;
  }

  // The console's part of a market monitor card (home.js calls this for every card it draws).
  function decorate(sym, d, card) {
    const r = reads.get(sym), head = card.querySelector(".mon-head");
    if (head) {
      const rb = el("span", `om-rb om-read ${readClass(r)}`, r ? r.state : "…");
      if (r?.parts.length) rb.title = r.parts.slice(0, 5).map((p) => `${p.d > 0 ? "▲" : "▼"} ${O.TF_LABEL[p.a.tf]} ${p.a.word} (${O.TIER_WORD[p.a.grade.tier]})`).join("\n");
      head.insertBefore(rb, head.lastChild);
      const n = fresh.get(sym);
      if (n) { card.classList.add("om-new"); head.insertBefore(el("span", "om-newb", `NEW${n > 1 ? ` ${n}` : ""}`), rb); }
    }
    if (cfg.only === sym) card.classList.add("om-only");
    const strip = el("div", "om-strip");
    for (const { tf, here } of byTf(sym)) {
      const c = el("span", "om-st");
      c.append(el("small", "", tf === "1d" ? "D" : tf));
      if (here[0]) { const k = cellChip(here[0]); k.title = cellTip(here); c.append(k); } else c.append(el("i", "", "·"));
      strip.append(c);
    }
    const bar = card.querySelector(".rbar");
    card.insertBefore(strip, bar);
    const top = r?.parts[0]?.a;
    if (top) {
      const t = el("div", "om-cardtop");
      t.append(tierChip(top.grade.tier), el("span", "", ` ${O.TF_LABEL[top.tf]} ${top.word.toLowerCase()} · ${impactShort(top)}`));
      t.title = impactLong(top);
      card.insertBefore(t, bar);
      const rl = roomLine(top, d);
      if (rl) card.append(rl);
    }
  }

  function renderMatrix() {
    renderView();
    const box = $("om-matrix"), syms = app.symbols();
    if (!syms.length) { box.replaceChildren(el("p", "hint", "No tickers yet: open a ticker tab or add one to the market monitor below, and the console watches it.")); return; }
    const t = el("table", "om-mx");
    const hr = el("tr");
    for (const h of ["TICKER", "READ", ...O.TFS.map((tf) => O.TF_LABEL[tf]), "STRONGEST IN PLAY"]) hr.append(el("th", "", h));
    t.append(el("thead")); t.firstChild.append(hr);
    const body = el("tbody");
    const order = O.order(syms, reads);
    for (const s of order) {
      const r = reads.get(s), tr = el("tr", cfg.only === s ? "on" : "");
      const name = el("td", "om-sym"); const nb = el("button", "", s); nb.title = `Open ${s}`; nb.addEventListener("click", () => app.openSymbol(s)); name.append(nb);
      const rd = el("td", `om-read ${readClass(r)}`, r ? r.state : "…");
      if (r) rd.title = r.parts.length ? r.parts.slice(0, 5).map((p) => `${p.d > 0 ? "▲" : "▼"} ${O.TF_LABEL[p.a.tf]} ${p.a.word} (${O.TIER_WORD[p.a.grade.tier]})`).join("\n") : "Nothing graded in play";
      tr.append(name, rd);
      for (const { here } of byTf(s)) {
        const a = here[0], td = el("td", "om-cell");
        if (a) {
          const c = cellChip(a);
          c.title = cellTip(here);
          td.append(c);
          if (here.length > 1) td.append(el("small", "om-more", ` +${here.length - 1}`));
        } else td.textContent = "·";
        tr.append(td);
      }
      const top = r?.parts[0]?.a, tt = el("td", "om-top");
      if (top) tt.append(tierChip(top.grade.tier), el("span", "", ` ${O.TF_LABEL[top.tf]} ${top.word} · ${impactShort(top)}`));
      tr.append(tt);
      tr.addEventListener("click", (e) => { if (e.target.closest("button")) return; cfg.only = cfg.only === s ? null : s; save(); render(); });
      body.append(tr);
    }
    t.append(body);
    box.replaceChildren(t);
  }

  function renderFeed() {
    const box = $("om-feed"), today = app.clock().day, byId = new Map();
    for (const a of log) byId.set(a.id, a);
    for (const a of current) byId.set(a.id, { ...byId.get(a.id), ...a, fired: byId.get(a.id)?.fired });
    const syms = new Set(app.symbols());
    let list = [...byId.values()].filter((a) => syms.has(a.sym) && (a.shown || cfg.all1m) && cfg.tiers.includes(a.grade.tier) && (!cfg.only || a.sym === cfg.only))
      .sort((a, b) => b.at - a.at || (O.TIERS.indexOf(a.grade.tier) - O.TIERS.indexOf(b.grade.tier)));
    const head = el("div", "om-fh");
    const tg = el("div", "toggles"); tg.append(el("span", "k", "SHOW"));
    for (const t of O.TIERS) {
      const b = el("button", "tg", O.TIER_WORD[t]);
      b.setAttribute("aria-pressed", cfg.tiers.includes(t));
      b.addEventListener("click", () => { cfg.tiers = cfg.tiers.includes(t) ? cfg.tiers.filter((x) => x !== t) : [...cfg.tiers, t]; save(); render(); });
      tg.append(b);
    }
    tg.append(flag("UNBACKED 1 MIN", cfg.all1m, "Also 1-minute behaviours with nothing behind them (no link, no run of 3)", () => { cfg.all1m = !cfg.all1m; save(); render(); }));
    if (cfg.only) { const b = el("button", "tg", `ONLY ${cfg.only} ✕`); b.setAttribute("aria-pressed", true); b.addEventListener("click", () => { cfg.only = null; save(); render(); }); tg.append(b); }
    head.append(tg, el("span", "om-count", `${list.length} behaviour${list.length === 1 ? "" : "s"}`));
    const ul = el("ol", "om-list");
    for (const a of list.slice(0, 250)) {
      const li = el("li", `om-a om-${a.grade.tier}${a.inPlay ? "" : " old"}${a.shown ? "" : " faint"}`);
      const top = el("div", "om-l1");
      const sym = el("button", "om-asym", a.sym); sym.title = `Open ${a.sym}`; sym.addEventListener("click", () => app.openSymbol(a.sym));
      top.append(el("span", "om-time", whenOf(a.at, today)), sym, el("span", "om-tf", O.TF_LABEL[a.tf]),
        el("b", `om-w ${a.dir > 0 ? "up" : "dn"}`, `${a.dir > 0 ? "▲" : "▼"} ${a.word}`), el("span", "om-place", a.place), tierChip(a.grade.tier));
      if (a.fired) top.append(el("span", "om-fired", "ALERTED"));
      if (app.ticket && a.inPlay && (a.grade.tier === "proven" || a.grade.tier === "against")) {
        const tk = el("button", "btn sm om-ticket", "TICKET");
        tk.title = "Fill the TRADING ticket from this behaviour (you still PREVIEW and PLACE)";
        tk.addEventListener("click", () => app.ticket(a));
        top.append(tk);
      }
      const sub = [impactLong(a)];
      if (a.with?.length) sub.push(`Also ${a.with.map((t) => O.TF_LABEL[t]).join(", ")} the same way (context only: links haven't added edge in the backtest).`);
      if (a.run >= 3) sub.push(`${a.run} one-minute behaviours in a row this way.`);
      if (a.vol != null && a.vol >= 0.05) sub.push(`${a.vol.toFixed(1)}× normal volume.`);
      if (!a.inPlay) sub.push("Out of play: older than the measured horizon.");
      li.append(top, el("p", "om-l2", sub.join(" ")));
      ul.append(li);
    }
    if (!list.length) ul.append(el("li", "hint", swept ? "Nothing to show with these filters." : "Reading every ticker…"));
    box.replaceChildren(head, ul);
  }

  function renderNotes() {
    const c = IMPACT.confluence, f = (r) => `${sgn(r.e[IMPACT.main] ?? 0)} ATR (${r.verdict})`;
    $("om-notes").textContent = `Grades come from the structure backtest of ${IMPACT.tickers} tickers (made ${IMPACT.made}). ` +
      `Linked to another timeframe already closed: ${f(c.linked)}; on its own: ${f(c.solo)}. That's why a link is shown but doesn't raise the grade. ` +
      `Refresh the numbers with: node scripts/structure_backtest.mjs --tf 1m,5m,15m,30m,1h,1d --emit src/optlab/web/impact.js`;
  }

  // ------------------------------------------------------------ public
  renderNotes();
  setInterval(tick, TICK);
  setInterval(() => { if (app.onOmni() && !busy) renderBar(); }, 1000);
  return {
    refresh: tick,
    render,
    seen() { unread = 0; badge(); },
    decorate,
    order: (syms) => O.order(syms, reads),
    cardClick(sym) { cfg.only = cfg.only === sym ? null : sym; save(); render(); },
    cardSeen(sym, card) {                          // clear the glow in place: redrawing would swap the card under the pointer
      if (!fresh.delete(sym) || !card) return;
      card.classList.remove("om-new");
      card.querySelector(".om-newb")?.remove();
    },
    symbols: () => app.symbols(),
  };
}
