// The PREDICT tab: pick a ticker and a week, make calls from the week down to 10 minutes, watch them play out on the
// chart, and see how they score against chance and against optlab's own calls. The rules are in predict.js; the
// calls are kept by the server (they lock when their slot starts and their results never change).
import * as P from "./predict.js";
import * as LV from "./levels.js";
import * as V from "./vol.js";

const KEY = "optlab-sim-predict-v1";
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const pctTxt = (p) => (p == null ? "—" : `${Math.round(100 * p)}%`);
const DIR_CLS = { 1: "up", "-1": "down", 0: "flat" };
const SETUP = { near_r: "starting near resistance", near_s: "starting near support", mid: "starting between levels", all: "all setups" };

export function createPredict(app) {
  const { $, api, put } = app;
  let cfg = { tickers: [], sym: null, offset: 0, sel: null, scope: "ticker", view: "2w" };
  try { cfg = { ...cfg, ...JSON.parse(localStorage.getItem(KEY) || "{}") }; } catch { /* defaults */ }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch { /* private window */ } };
  let store = { tickers: {} }, loaded = false, busy = false, msg = "";
  const data = new Map();                 // sym -> {daily, m5, m15, at: {tf: ms}, err}
  const rateCache = new Map();            // `${sym}|${kind}|${day}` -> chances
  const posting = new Set();

  const calls = (sym) => store.tickers[sym] || {};
  const callMap = (sym) => Object.fromEntries(Object.entries(calls(sym)).filter(([, e]) => e.call).map(([k, e]) => [k, e.call]));
  const tickers = () => [...new Set([...cfg.tickers, ...Object.keys(store.tickers)])].slice(0, 20);
  const week = () => {
    const w = P.currentWeek(app.clock());
    return `W:${P.shiftDay(P.parse(w).day, 7 * cfg.offset)}`;
  };

  // ------------------------------------------------------------------ data
  async function loadBars(sym, force = false) {
    const d = data.get(sym) || { at: {} };
    data.set(sym, d);
    const now = Date.now(), jobs = [];
    for (const [tf, key, every] of [["1d", "daily", 600e3], ["5m", "m5", 60e3], ["15m", "m15", 120e3]]) {
      if (!force && d[key] && now - (d.at[tf] || 0) < every) continue;
      jobs.push(api(`/api/bars/${encodeURIComponent(sym)}?tf=${tf}`)
        .then((r) => { d[key] = r.bars; d.at[tf] = Date.now(); d.err = null; })
        .catch((e) => { d.err = e.message; d.at[tf] = Date.now(); }));
    }
    await Promise.all(jobs);
    return d;
  }

  function ratesFor(sym, kind, day) {
    const k = `${sym}|${kind}|${day}`;
    if (!rateCache.has(k)) {
      const d = data.get(sym);
      if (!d?.daily) return null;
      const anchor = kind === "W" ? P.weekId(day) : kind === "D" ? `D:${day}` : `${kind}:${day}T09:30`;
      rateCache.set(k, P.chances(kind, d, anchor));
      if (rateCache.size > 400) rateCache.delete(rateCache.keys().next().value);
    }
    return rateCache.get(k);
  }

  // optlab's read of a slot that hasn't started: the chances from the setup the price is in now.
  function readFor(sym, id) {
    const d = data.get(sym), kind = P.parse(id).kind;
    if (!d?.daily) return null;
    const c = app.clock(), price = app.livePrice(sym) ?? d.m5?.at(-1)?.c ?? d.daily.at(-1)?.c;
    const inp = P.slotInputs(id, d);
    const lv = P.levelsAt(kindBarsNow(d, kind), inp.lookback, inp.tolPct, price);
    if (!lv) return null;
    const bucket = P.bucketOf(price, lv);
    const ch = P.chanceFor(ratesFor(sym, kind, c.day), bucket);
    return ch ? { ...ch, lv, bucket, call: P.optlabCall(ch) } : { lv, bucket, call: null };
  }
  const kindBarsNow = (d, kind) => (kind === "W" || kind === "D" ? d.daily : kind === "H" ? d.m15 : d.m5) || [];

  // ------------------------------------------------------------------ judging finished slots
  async function resolveDue() {
    const c = app.clock(), due = [];
    for (const [sym, slots] of Object.entries(store.tickers)) {
      for (const [id, e] of Object.entries(slots)) {
        if (!e.call || e.result || posting.has(`${sym}|${id}`) || P.stateOf(id, c) !== "done") continue;
        const end = P.endOf(id), kind = P.parse(id).kind;
        const settle = kind === "W" || kind === "D" ? 30 : 2;            // let the last bar settle
        if (c.day === end.day && c.minute < end.minute + settle) continue;
        due.push([sym, id, e]);
      }
    }
    for (const sym of new Set(due.map((x) => x[0]))) await loadBars(sym);
    for (const [sym, id, e] of due) {
      const d = data.get(sym), kind = P.parse(id).kind, day = P.startOf(id).day;
      if (!d?.daily) continue;
      let result;
      if (kind === "H" || kind === "T") {
        if (!d.m5?.length) continue;
        if (d.m5[0].d.slice(0, 10) > day) result = { nodata: true };      // older than the 5-minute bars reach
        else if (d.m5.at(-1).d < `${P.endOf(id).day}T${P.hm(P.endOf(id).minute)}` && day === c.day) continue;
      }
      if (!result) {
        const r = ratesFor(sym, kind, day);
        result = P.verdict(id, e.call, d, r);
        if (result.closed && (kind === "W" || kind === "D") && !(d.daily.at(-1).d >= P.endOf(id).day)) continue;
      }
      posting.add(`${sym}|${id}`);
      try {
        const r = await put(`/api/predictions/${encodeURIComponent(sym)}/${encodeURIComponent(id)}/result`, result);
        store.tickers[sym][id] = r.entry;
      } catch { /* tried again on the next refresh */ }
      posting.delete(`${sym}|${id}`);
    }
  }

  async function refresh() {
    if (busy) return;
    busy = true;
    try {
      store = await api("/api/predictions");
      loaded = true;
      if (!cfg.tickers.length) { cfg.tickers = app.defaultTickers().slice(0, 6); save(); }
      if (!cfg.sym || !tickers().includes(cfg.sym)) { cfg.sym = tickers()[0] || null; save(); }
      if (app.onPredict() && cfg.sym) await loadBars(cfg.sym);
      await resolveDue();
      if (app.onPredict() && cfg.sym && data.get(cfg.sym)?.daily) {
        const ch = drawnChanges(week(), ["D", "H", "T"], { existing: true });
        if (ch.length) await commit(ch);
      }
    } catch (e) { msg = e.message; }
    busy = false;
    if (app.onPredict()) render();
  }
  // something to judge, even when the tab isn't open?
  const pending = () => Object.values(store.tickers).some((s) => Object.entries(s).some(([id, e]) => e.call && !e.result && P.stateOf(id, app.clock()) === "done"));

  // ------------------------------------------------------------------ the path's geometry
  // The real opening price of a slot that has started (from 5-minute bars), else null.
  const openOf = (sym) => (id) => {
    const d = data.get(sym), s = P.startOf(id), e = P.endOf(id), sk = `${s.day}T${P.hm(s.minute)}`, ek = `${e.day}T${P.hm(e.minute)}`;
    return (d?.m5 || []).find((b) => b.d >= sk && b.d < ek)?.o ?? null;
  };
  // Levels and typical range around a price, at a slot size's own scale.
  const around = (sym) => (kind, p) => {
    const d = data.get(sym);
    if (kind === "W" || kind === "D") {
      const lv = LV.findLevels(d.daily, 126, p, 2, 0.004);
      return { R: lv.resistance[0]?.price, S: lv.support[0]?.price, tol: lv.tol, a: LV.atr(d.daily) * (kind === "W" ? 2.2 : 1) };
    }
    const bars = (kind === "H" ? d.m15 : d.m5) || d.daily;
    const lv = LV.findLevels(bars, kind === "H" ? 130 : 156, p, 2, kind === "H" ? 0.0015 : 0.001);
    return { R: lv.resistance[0]?.price, S: lv.support[0]?.price, tol: lv.tol, a: LV.atr(bars) * (kind === "H" ? 2 : 1.5) };
  };
  const nowPrice = (sym) => { const d = data.get(sym); return app.livePrice(sym) ?? d?.m5?.at(-1)?.c ?? d?.daily?.at(-1)?.c; };

  // ------------------------------------------------------------------ the real price now, and drawings
  const drawingOf = (sym, wk) => store.drawings?.[sym]?.[wk]?.points || [];
  // Where the real price is now, in a week's time: during trading hours now, otherwise the close of the last session.
  // What's still ahead restarts from here.
  function realNow(sym, wk) {
    const d = data.get(sym), price = nowPrice(sym), c = app.clock(), ws = P.parse(wk).day;
    if (!d || price == null) return null;
    if (c.weekday && c.minute >= P.OPEN && c.minute < P.CLOSE) return { t: P.weekTime(ws, c.day, c.minute), p: price };
    const last = d.m5?.at(-1) || d.m15?.at(-1);
    return last ? { t: P.weekTime(ws, last.d.slice(0, 10), P.CLOSE), p: price } : null;
  }
  const slotSpan = (id) => {
    const ws = P.mondayOf(P.parse(id).day), s = P.startOf(id), e = P.endOf(id);
    return [P.weekTime(ws, s.day, s.minute), P.weekTime(ws, e.day, e.minute)];
  };
  // The options every path of a week is drawn with: restart from the real price, and let drawn slots draw themselves.
  function pathOpts(sym, wk) {
    const now = realNow(sym, wk), pts = drawingOf(sym, wk), f = P.rebaseFactor(pts, now), entries = calls(sym);
    return {
      rebase: now, factor: f, now,
      drawn: (id) => {
        if (!entries[id]?.drawn) return null;
        if (!pts.length) return null;
        const t1 = slotSpan(id)[1], v = P.valueAt(pts, Math.min(Math.max(t1, pts[0][0]), pts.at(-1)[0]));   // up to the line's end
        return v == null ? null : now && t1 > now.t ? v * f : v;
      },
    };
  }
  // The calls a drawing makes: for the slots of `kinds` it covers (on `day` only, if given), read off the line
  // against each slot's own levels. Slots it no longer covers lose their drawn call. `existing`: only re-read slots
  // that already have a drawn call (the price moved; the line moved with it).
  function drawnChanges(wk, kinds, { day = null, existing = false } = {}) {
    const sym = cfg.sym, entries = calls(sym), pts = drawingOf(sym, wk), o = pathOpts(sym, wk), ar = around(sym), c = app.clock(), out = [];
    for (const id of P.descendants(wk)) {
      const e = entries[id];
      if (!kinds.includes(P.parse(id).kind) || (day && P.parse(id).day !== day) || (existing && !e?.drawn)) continue;
      if (P.stateOf(id, c) !== "future" || P.ruledBy(id, entries)) continue;
      const cond = pts.length ? P.fromDrawing(id, pts, ar, o.factor) : null;
      if (cond) { if (e?.call !== cond || !e.drawn) out.push({ slot: id, call: cond, drawn: true, note: e?.note || "" }); }
      else if (e?.drawn) out.push({ slot: id, call: null, note: e.note || "" });
    }
    return out;
  }
  async function saveDrawing(wk, points) {
    try {
      const r = await put(`/api/predictions/${encodeURIComponent(cfg.sym)}/drawing/${encodeURIComponent(wk)}`, { points });
      store.drawings ||= {};
      store.drawings[cfg.sym] ||= {};
      if (r.drawing) store.drawings[cfg.sym][wk] = r.drawing; else delete store.drawings[cfg.sym][wk];
      return true;
    } catch (e) { msg = e.message; render(); return false; }
  }
  // What's ahead of now, as it's shown (moved to start from the real price): baked in before a change, so old and
  // new parts of the drawing share one scale.
  function aheadAsShown(wk) {
    const pts = drawingOf(cfg.sym, wk), o = pathOpts(cfg.sym, wk), from = Math.max(o.now?.t ?? 0, 0);
    return { from, pts: pts.filter(([t]) => t >= from).map(([t, p]) => [t, p * o.factor]) };
  }
  async function eraseSpan(wk, t0, t1) {
    const { from, pts } = aheadAsShown(wk);
    const keep = pts.filter(([t]) => t < Math.max(t0, from) || t > t1);
    if (keep.length !== pts.length) await saveDrawing(wk, keep);
  }

  // ------------------------------------------------------------------ making calls
  // Save changes together, then let every bigger slot above them follow the calls inside it (unless it has
  // started, or takes precedence).
  async function commit(changes) {
    const sym = cfg.sym, entries = calls(sym);
    const after = { ...callMap(sym) };
    for (const ch of changes) { if (ch.call) after[ch.slot] = ch.call; else delete after[ch.slot]; }
    const d = data.get(sym);
    if (d?.daily) {
      const ups = [...new Set(changes.flatMap((ch) => P.ancestors(ch.slot)))]
        .sort((a, b) => "THDW".indexOf(P.parse(a).kind) - "THDW".indexOf(P.parse(b).kind));    // nearest first
      const w = P.weekId(P.parse(changes[0].slot).day), op = openOf(sym), ar = around(sym);
      const P0 = op(w) ?? nowPrice(sym);
      for (const a of ups) {
        const e = entries[a], set = changes.find((c) => c.slot === a);
        if (P.stateOf(a, app.clock()) !== "future" || (set ? set.over : e?.over)) continue;
        if (set && !set.auto) continue;                       // you just set it yourself
        const po = pathOpts(sym, w), pts = drawingOf(sym, w);
        const segs = P.path(w, Object.fromEntries(Object.entries(after).filter(([k]) => k !== a)), P0, op, ar, po);
        const s = P.startOf(a);
        const start = P.priceAt(segs, P.weekTime(P.parse(w).day, s.day, s.minute), P0);
        // where your drawing covers the whole slot, read it straight off the line; else from the calls inside
        const fd = pts.length ? P.fromDrawing(a, pts, ar, po.factor) : null;
        const derived = fd ?? P.rollUp(a, after, start, op, ar);
        const was = e?.call, wasAuto = !!e?.auto || !!e?.drawn || !e;
        if (derived == null) {
          if (was && (e.auto || e.drawn)) { changes.push({ slot: a, call: null, note: e.note }); delete after[a]; }
          continue;
        }
        if (was && !wasAuto && derived === was) continue;
        if (was !== derived || !!e?.drawn !== !!fd || (!fd && !e?.auto)) {
          changes.push({ slot: a, call: derived, auto: !fd, drawn: !!fd, note: e?.note || "" });
          after[a] = derived;
          if (was && !e.auto && was !== derived) msg = `${P.parse(a).kind === "W" ? "" : P.KINDS[P.parse(a).kind] + " "}${P.label(a)} now follows your calls inside it: ${P.COND[derived].short} (was your ${P.COND[was].short}).`;
        }
      }
    }
    try {
      const r = await put(`/api/predictions/${encodeURIComponent(sym)}`, { changes });
      store.tickers[sym] ||= {};
      for (const [slot, entry] of Object.entries(r.entries)) {
        if (entry) store.tickers[sym][slot] = entry; else delete store.tickers[sym][slot];
      }
      const errs = Object.entries(r.errors);
      if (errs.length) msg = `${errs.length} not saved: ${errs[0][1]}`;
    } catch (e) { msg = e.message; }
    render();
  }

  // The open calls under a slot (what precedence clears; slots already started stay as they were).
  const openUnder = (id) => P.descendants(id).filter((k) => calls(cfg.sym)[k]?.call && P.stateOf(k, app.clock()) === "future");

  async function choose(id, call) {
    const e = calls(cfg.sym)[id], under = openUnder(id);
    const wk = P.weekId(P.parse(id).day), [t0, t1] = slotSpan(id);
    if (drawingOf(cfg.sym, wk).some(([t]) => t > t0 && t < t1)) await eraseSpan(wk, t0, t1);   // your pick replaces the line there
    if (under.length) {
      const kids = P.KINDS[P.parse(P.children(id)[0]).kind].toLowerCase();
      if (!confirm(`This ${P.KINDS[P.parse(id).kind].toLowerCase()} follows your ${kids} calls inside it. Make ${P.COND[call].name} take precedence and clear the ${under.length} open call${under.length > 1 ? "s" : ""} under it?`)) return;
      return commit([{ slot: id, call, over: true, note: e?.note || "" }, ...under.map((k) => ({ slot: k, call: null }))]);
    }
    const same = e?.call === call && !e?.auto && !e?.drawn;
    return commit([{ slot: id, call: same ? null : call, over: same ? false : !!e?.over, note: e?.note || "" }]);
  }

  async function setPrecedence(id, on) {
    const e = calls(cfg.sym)[id];
    if (!e?.call) return;
    const under = on ? openUnder(id) : [];
    if (under.length && !confirm(`Clear the ${under.length} open call${under.length > 1 ? "s" : ""} under this slot? With precedence on, they stay blocked until you turn it off.`)) return render();
    return commit([{ slot: id, call: e.call, over: on, note: e.note || "" }, ...under.map((k) => ({ slot: k, call: null }))]);
  }

  async function fillRow(ids) {
    const changes = [];
    for (const id of ids) {
      if (P.stateOf(id, app.clock()) !== "future" || calls(cfg.sym)[id]?.call || P.ruledBy(id, calls(cfg.sym))) continue;
      const rd = readFor(cfg.sym, id);
      if (rd?.call) changes.push({ slot: id, call: rd.call.call });
    }
    if (changes.length) await commit(changes);
  }

  // ------------------------------------------------------------------ rendering
  function slotState(id) {
    const sym = cfg.sym, e = calls(sym)[id], st = P.stateOf(id, app.clock()), d = data.get(sym);
    const out = { e, st, call: e?.call || null };
    if (st === "live" && d?.daily) {
      const inp = P.slotInputs(id, d), kind = P.parse(id).kind, c = app.clock();
      // a day or week still trading is held to the normal volume by now, not a whole day's
      const today = V.dayShare(null, c.minute), n = inp.slot.length;
      const share = kind === "D" ? today : kind === "W" && n ? (n - 1 + today) / n : 1;
      out.j = P.judge(inp, share);
      if (out.call) out.live = P.liveStatus(out.call, out.j);
    }
    if (st === "future") out.read = readFor(sym, id);
    out.warn = e?.auto ? null : P.disagreement(id, callMap(sym));     // a call worked out from them can't disagree
    return out;
  }

  function cell(id, rowIds) {
    const s = slotState(id), c = s.call ? P.COND[s.call] : null;
    const b = el("button", `pc-cell ${s.st}${c ? " d-" + DIR_CLS[c.dir] : ""}${cfg.sel === id ? " on" : ""}`);
    const r = s.e?.result;
    if (r && !r.closed && !r.nodata) b.classList.add(r.hit ? "hit" : "miss");
    const kind = P.parse(id).kind;
    b.append(el("span", "pc-when", kind === "T" || kind === "H" ? P.hm(P.parse(id).minute) : P.label(id)));
    b.append(el("b", "pc-call", c ? c.short : "—"));
    let sub = "";
    const ruler = P.ruledBy(id, calls(cfg.sym));
    if (s.e?.drawn) b.append(el("i", "pc-tag", "✎ DRAWN"));
    else if (s.e?.auto) b.append(el("i", "pc-tag", "↑ FROM INSIDE"));
    if (s.e?.over) b.append(el("i", "pc-tag over", "★ PRECEDENCE"));
    if (s.st === "future" && ruler) { sub = `set by ${P.KINDS[P.parse(ruler).kind]} ★`; b.classList.add("ruled"); }
    else if (s.st === "future") sub = s.read?.call ? `optlab: ${P.COND[s.read.call.call].short} ${pctTxt(s.read.call.p)}` : "open";
    else if (s.st === "live") sub = s.live ? `LIVE · ${s.live.ok ? "on track" : "not yet"}` : "LIVE";
    else if (r?.closed) sub = "market closed";
    else if (r?.nodata) sub = "no data";
    else if (r) sub = r.hit ? "✓ HIT" : `✗ ${r.outcome.map((x) => P.COND[x].short).join(" + ")}`;
    else if (s.call) sub = "judging…";
    b.append(el("span", "pc-sub", sub));
    if (s.warn) { const w = el("i", "pc-warn", "⚠"); w.title = `Your calls under this ${P.KINDS[kind].toLowerCase()} disagree: ${s.warn}.`; b.append(w); }
    b.title = `${P.label(id)}${c ? ": " + c.name : ""}`;
    b.addEventListener("click", () => { cfg.sel = id; save(); render(); });
    return b;
  }

  function row(title, ids, fillable) {
    const r = el("div", "pc-row");
    const head = el("div", "pc-row-head");
    head.append(el("span", "k", title));
    const futureEmpty = ids.filter((id) => P.stateOf(id, app.clock()) === "future" && !calls(cfg.sym)[id]?.call && !P.ruledBy(id, calls(cfg.sym)));
    if (fillable && futureEmpty.length) {
      const f = el("button", "tg", "FILL EMPTY WITH OPTLAB'S");
      f.title = "Put optlab's call (the most frequent condition from the current setup) in every open slot of this row that you haven't called.";
      f.addEventListener("click", () => fillRow(futureEmpty));
      head.append(f);
    }
    const cells = el("div", `pc-cells n${ids.length}`);
    cells.append(...ids.map((id) => cell(id, ids)));
    r.append(head, cells);
    return r;
  }

  function renderGrid() {
    const w = week(), days = P.children(w), c = app.clock();
    // the selection decides which day's hours and which hour's 10 minutes are open
    let sel = cfg.sel && P.parse(cfg.sel).kind !== "W" && P.weekId(P.parse(cfg.sel).day) === w ? cfg.sel : null;
    const today = days.find((d) => P.parse(d).day === c.day);
    const day = sel ? `D:${P.parse(sel).day}` : today || days[0];
    const hours = P.children(day);
    let hour = sel && "HT".includes(P.parse(sel).kind) ? (P.parse(sel).kind === "H" ? sel : P.parentOf(sel)) : null;
    if (!hour) hour = hours.find((h) => P.stateOf(h, c) !== "done") || hours[0];
    const box = $("pc-grid");
    box.replaceChildren(
      row("WEEK", [w], false),
      row("DAYS", days, true),
      row(`HOURS · ${P.label(day)}`, hours, true),
      row(`10 MIN · ${P.label(day)} ${P.label(hour)}`, P.children(hour), true),
    );
    if (!cfg.sel || P.weekId(P.parse(cfg.sel).day) !== w) cfg.sel = w;
  }

  function renderDetail() {
    const id = cfg.sel, box = $("pc-detail");
    if (document.activeElement?.classList?.contains("pc-note")) return;     // don't wipe a note being typed
    if (!id || !cfg.sym) { box.replaceChildren(); return; }
    const s = slotState(id), kind = P.parse(id).kind, e = s.e;
    const head = el("div", "pc-d-head");
    const when = s.st === "future" ? `open for calls until ${P.hm(P.startOf(id).minute)} ${P.label(`D:${P.startOf(id).day}`)}`
      : s.st === "live" ? "in progress · locked" : "over · locked";
    head.append(el("b", "", `${cfg.sym} · ${P.KINDS[kind]} · ${P.label(id)}`), el("span", "pc-d-when", when));
    const parts = [head];

    // your call
    const ruler = P.ruledBy(id, calls(cfg.sym)), open = s.st === "future" && !ruler;
    const pick = el("div", "pc-pick");
    for (const c of P.CONDITIONS) {
      const b = el("button", `pc-opt d-${DIR_CLS[c.dir]}`, c.name);
      b.setAttribute("aria-pressed", s.call === c.id);
      b.disabled = !open;
      b.addEventListener("click", () => choose(id, c.id));
      pick.append(b);
    }
    parts.push(el("span", "k", s.st !== "future" || ruler ? "YOUR CALL" : e?.auto ? "YOUR CALL (FOLLOWING THE CALLS INSIDE IT)" : "YOUR CALL (TAP AGAIN TO CLEAR)"), pick);
    if (ruler) parts.push(el("p", "pc-d-warn", `The ${P.KINDS[P.parse(ruler).kind].toLowerCase()} call (${P.label(ruler)}) takes precedence: turn its precedence off to call this.`));
    if (s.st === "future" && e?.drawn) parts.push(el("p", "hint", "Read off your drawing against this slot's own levels, and re-read as the price moves until the slot starts. Redraw to change it, or pick a call to replace this part of the line."));
    if (s.st === "future" && e?.auto) {
      const kids = P.KINDS[P.parse(P.children(id)[0]).kind].toLowerCase();
      parts.push(el("p", "hint", `Worked out from your ${kids} calls: their path, judged against this ${P.KINDS[kind].toLowerCase()}'s own levels. Change them and this follows; pick a call here to make it take precedence instead (that clears them).`));
    }
    if (kind !== "T" && s.call && s.st === "future" && !ruler) {
      const lab = el("label", "pc-over");
      const box = el("input"); box.type = "checkbox"; box.checked = !!e?.over;
      box.addEventListener("change", () => setPrecedence(id, box.checked));
      lab.append(box, ` TAKES PRECEDENCE: clear the calls under this ${P.KINDS[kind].toLowerCase()} and keep them blocked`);
      parts.push(lab);
    }
    if (open) {
      const note = el("input", "pc-note");
      note.placeholder = "why (optional): news, sentiment, a level you're watching…";
      note.maxLength = 500;
      note.value = e?.note || "";
      note.addEventListener("change", () => { if (s.call || note.value) commit([{ slot: id, call: s.call, note: note.value, auto: !!e?.auto, over: !!e?.over }]); });
      parts.push(note);
    } else if (e?.note) parts.push(el("p", "pc-d-note", `Note: ${e.note}`));
    if (e?.history?.length) parts.push(el("p", "hint", `Changed from ${e.history.map((h) => P.COND[h.call]?.short || "none").join(" → ")} before it locked.`));
    if (s.warn) parts.push(el("p", "pc-d-warn", `⚠ ${s.warn}.`));

    // optlab's read / live / result
    if (s.st === "future" && s.read) {
      const rd = s.read, box2 = el("div", "pc-read");
      box2.append(el("span", "k", "OPTLAB'S READ"));
      const lvTxt = `R ${rd.lv.R?.toFixed(2) ?? "none"} · S ${rd.lv.S?.toFixed(2) ?? "none"}`;
      if (rd.call) {
        box2.append(el("p", "", `From ${rd.n} earlier ${P.KINDS[kind].toLowerCase()} slots ${SETUP[rd.setup]} (${lvTxt}). How often each happened:`));
        const bars = el("div", "pc-odds");
        for (const [cid, p] of Object.entries(rd.p).sort((a, b) => b[1] - a[1])) {
          const r = el("div", `pc-odd${s.call === cid ? " mine" : ""}`);
          const bar = el("i"); bar.style.setProperty("--w", `${Math.round(100 * p)}%`);
          r.append(el("span", "", P.COND[cid].name), bar, el("b", "", pctTxt(p)));
          bars.append(r);
        }
        box2.append(bars);
        if (s.call) box2.append(el("p", "hint", `A guess of ${P.COND[s.call].short} with no skill hits about ${pctTxt(rd.p[s.call])} of the time from here.`));
      } else box2.append(el("p", "hint", `Not enough history for this timeframe yet (${lvTxt}).`));
      parts.push(box2);
    }
    if (s.st === "live") {
      const j = s.j, live = el("div", "pc-read");
      live.append(el("span", "k", "SO FAR"));
      live.append(el("p", "", j ? `Opened ${j.O.toFixed(2)}, now ${j.C.toFixed(2)} (high ${j.H.toFixed(2)}, low ${j.L.toFixed(2)}). R ${j.R?.toFixed(2) ?? "none"} · S ${j.S?.toFixed(2) ?? "none"}. Showing: ${j.outcome.map((x) => P.COND[x].name).join(", ")}.` : "Waiting for the first bar."));
      if (s.live) { const p = el("p", s.live.ok ? "up" : "down", `Your call: ${s.live.text}.`); live.append(p); }
      parts.push(live);
    }
    const r = e?.result;
    if (r) {
      const res = el("div", "pc-read");
      res.append(el("span", "k", "RESULT"));
      if (r.closed) res.append(el("p", "", "The market was closed: not counted."));
      else if (r.nodata) res.append(el("p", "", "Judged too late: the 5-minute bars no longer reach back to it. Not counted."));
      else {
        res.append(el("p", r.hit ? "up" : "down", `${r.hit ? "HIT" : "MISS"}: it was ${r.outcome.map((x) => P.COND[x].name).join(" + ")}.`));
        res.append(el("p", "", `Levels when it started: R ${r.levels?.R?.toFixed(2) ?? "none"} · S ${r.levels?.S?.toFixed(2) ?? "none"}.`
          + (r.ohlc ? ` Open ${r.ohlc[0]}, high ${r.ohlc[1]}, low ${r.ohlc[2]}, close ${r.ohlc[3]}.` : "")));
        res.append(el("p", "hint", `Chance of your call: ${pctTxt(r.chance)}. optlab called ${r.optlab ? `${P.COND[r.optlab.call].short} (${pctTxt(r.optlab.p)}): ${r.optlab.hit ? "hit" : "miss"}` : "nothing (too little history)"}.`));
      }
      parts.push(res);
    }
    box.replaceChildren(...parts);
  }

  function renderScore() {
    const scope = cfg.scope === "all" ? Object.keys(store.tickers) : [cfg.sym].filter(Boolean);
    const entries = scope.flatMap((sym) => Object.entries(calls(sym)).map(([slot, e]) => ({ slot, ...e })));
    const sc = P.score(entries);
    const t = el("table", "pc-score");
    const h = el("tr");
    for (const x of ["", "CALLS JUDGED", "YOU", "CHANCE", "OPTLAB", "VERDICT"]) h.append(el("th", "", x));
    t.append(h);
    for (const [k, name] of Object.entries(P.KINDS)) {
      const g = sc.byKind[k], tr = el("tr");
      let verdict = g.n < 10 ? `need ${10 - g.n} more` : g.edge > 0.05 ? `beating chance by ${Math.round(100 * g.edge)} pts` : g.edge < -0.05 ? `below chance by ${Math.round(-100 * g.edge)} pts` : "about chance";
      if (g.n >= 10 && g.optlab != null && g.optlab > g.you + 0.05) verdict += " · optlab's calls do better here";
      const v = el("td", g.n < 10 ? "dim" : g.edge > 0.05 ? "up" : g.edge < -0.05 ? "down" : "", verdict);
      tr.append(el("th", "", name), el("td", "", String(g.n)), el("td", "", pctTxt(g.you)), el("td", "", pctTxt(g.chance)), el("td", "", pctTxt(g.optlab)), v);
      t.append(tr);
    }
    const byc = el("div", "pc-bycond");
    for (const c of P.CONDITIONS) {
      const g = sc.byCond[c.id];
      if (!g.n) continue;
      const chip = el("span", `pc-cchip d-${DIR_CLS[c.dir]}`, `${c.short}: ${Math.round(100 * g.you)}% of ${g.n}`);
      chip.title = `${c.name}: you called it ${g.n} times and it happened ${Math.round(100 * g.you)}% of them; a no-skill guess: ${pctTxt(g.chance)}.`;
      byc.append(chip);
    }
    $("pc-score").replaceChildren(t, byc.childNodes.length ? byc : el("p", "hint", "Results appear here as your calls' time runs out."));
    for (const b of $("pc-scope").querySelectorAll("button")) b.setAttribute("aria-pressed", b.dataset.scope === cfg.scope);
  }

  function renderTickers() {
    const box = $("pc-tickers");
    box.replaceChildren(...tickers().map((sym) => {
      const b = el("button", `tg${sym === cfg.sym ? " on" : ""}`, sym);
      b.setAttribute("aria-pressed", sym === cfg.sym);
      const n = Object.values(calls(sym)).filter((e) => e.call && !e.result).length;
      if (n) b.append(el("small", "", ` ${n}`));
      b.title = n ? `${n} calls waiting to be judged` : "";
      b.addEventListener("click", () => { cfg.sym = sym; cfg.sel = null; save(); render(); loadBars(sym).then(render); });
      return b;
    }));
    $("pc-week-label").textContent = `${P.label(week())}${cfg.offset === 0 ? (app.clock().weekday ? " · THIS WEEK" : " · NEXT WEEK") : ""}`;
  }

  // ------------------------------------------------------------------ the chart
  // ------------------------------------------------------------------ the chart
  // Two weeks in one time line (0-1950 the week before, 1950-3900 the week you're calling), shown as 2 WEEKS, the WEEK
  // or one DAY. Real price in white. Your predictions dotted: gold for what's still ahead (restarting from where the
  // real price is now), grey once their time has passed; a dot at the end of each call turns green or red once judged.
  let geo = null, stroke = null, drawMode = false;
  function viewDay() {
    const days = P.children(week()).map((x) => P.parse(x).day), c = app.clock();
    const sel = cfg.sel && P.parse(cfg.sel).kind !== "W" ? P.parse(cfg.sel).day : null;
    return days.includes(sel) ? sel : days.includes(c.day) ? c.day : days[0];
  }
  function viewWindow() {
    if (cfg.view === "week") return [1950, 3900];
    if (cfg.view === "day") { const i = P.children(week()).indexOf(`D:${viewDay()}`); return [1950 + i * 390, 1950 + (i + 1) * 390]; }
    return [0, 3900];
  }

  function renderChart() {
    const cv = $("pc-chart"), sym = cfg.sym, d = data.get(sym);
    const dpr = window.devicePixelRatio || 1, W = cv.clientWidth || 600, H = cv.clientHeight || 260;
    cv.width = W * dpr; cv.height = H * dpr;
    const g = cv.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    cv.classList.toggle("drawing", drawMode);
    for (const b of $("pc-view").querySelectorAll("button")) b.setAttribute("aria-pressed", b.dataset.view === (cfg.view || "2w"));
    $("pc-draw").setAttribute("aria-pressed", drawMode);
    if (!d?.daily) { geo = null; g.fillStyle = "#7f8fb8"; g.font = "12px monospace"; g.fillText(d?.err || "Loading…", 12, 20); return; }
    const w = week(), c = app.clock(), weeks = [`W:${P.shiftDay(P.parse(w).day, -7)}`, w];
    const [a, b] = viewWindow();
    const tOf = (day, minute) => {
      const i = weeks.indexOf(P.weekId(day));
      return i < 0 ? null : i * 1950 + P.weekTime(P.parse(weeks[i]).day, day, minute);
    };
    // the real price: 5-minute bars where they reach, 15-minute before that
    const m5days = new Set((d.m5 || []).map((x) => x.d.slice(0, 10)));
    const bars = [...(d.m15 || []).filter((x) => !m5days.has(x.d.slice(0, 10))), ...(d.m5 || [])]
      .filter((x) => weeks.includes(P.weekId(x.d.slice(0, 10)))).sort((x, y) => (x.d < y.d ? -1 : 1));
    const actual = bars.map((x) => ({ day: x.d.slice(0, 10), t: tOf(x.d.slice(0, 10), +x.d.slice(11, 13) * 60 + +x.d.slice(14, 16) + (m5days.has(x.d.slice(0, 10)) ? 5 : 15)), p: x.c }));
    const price = nowPrice(sym);
    const open = c.weekday && c.minute >= P.OPEN && c.minute < P.CLOSE;
    if (open && actual.length && actual.at(-1).day === c.day) actual.push({ day: c.day, t: tOf(c.day, c.minute), p: price });
    // your predictions, both weeks: called paths and drawings, each split into what's past and what's ahead
    const firstOpen = openOf(sym), ar = around(sym), cm = callMap(sym), ents = calls(sym);
    const segs = [], drawn = [];
    let nowT = null;
    weeks.forEach((wk, i) => {
      const o = pathOpts(sym, wk), off = i * 1950;
      if (o.now && o.now.t >= 0 && o.now.t <= 1950) nowT = o.now.t + off;
      const P0 = firstOpen(wk) ?? (o.now && o.now.t <= 0 ? o.now.p : price);
      for (const s of P.path(wk, cm, P0, firstOpen, ar, o)) segs.push({ ...s, pts: s.pts.map((x) => ({ t: x.t + off, p: x.p })) });
      const pts = drawingOf(sym, wk);
      if (pts.length) {
        const cut = o.now?.t ?? -Infinity;
        const past = pts.filter(([t]) => t <= cut).map(([t, p]) => ({ t: t + off, p }));
        const ahead = pts.filter(([t]) => t > cut).map(([t, p]) => ({ t: t + off, p: p * o.factor }));
        if (ahead.length && o.now && o.now.t >= 0) ahead.unshift({ t: o.now.t + off, p: o.now.p });
        drawn.push({ past, ahead });
      }
    });
    if (nowT == null && c.weekday === false && P.weekId(P.shiftDay(c.day, 2)) === w) nowT = 1950;      // weekend: next week ahead
    const inWin = (t) => t >= a && t <= b;
    const lv = LV.findLevels(d.daily, 126, price, 2, 0.004);
    const levels = [...lv.resistance.map((x) => ({ p: x.price, r: true })), ...lv.support.map((x) => ({ p: x.price, r: false }))];
    const ys = [...actual.filter((x) => inWin(x.t)).map((x) => x.p), ...segs.flatMap((s) => s.pts.filter((x) => inWin(x.t)).map((x) => x.p)),
                ...drawn.flatMap((x) => [...x.past, ...x.ahead].filter((y) => inWin(y.t)).map((y) => y.p)), price, ...levels.map((x) => x.p)];
    if (stroke) ys.push(...stroke.map(([, p]) => p));
    let lo = Math.min(...ys), hi = Math.max(...ys);
    const padY = (hi - lo) * 0.1 || price * 0.01; lo -= padY; hi += padY;
    if (geo?.hold) ({ lo, hi } = geo);                         // keep the scale still while you draw
    const L = 8, R = 62, T = 26, B = 22;
    const X = (t) => L + ((t - a) / (b - a)) * (W - L - R), Y = (p) => T + (1 - (p - lo) / (hi - lo)) * (H - T - B);
    geo = { a, b, lo, hi, L, R, T, B, W, H, nowT, hold: geo?.hold };
    g.font = "10px monospace";
    g.save(); g.beginPath(); g.rect(L, 0, W - L - R, H); g.clip();
    // shading, week names, days or hours
    if (a < 1950) { g.fillStyle = "rgba(127,143,184,0.06)"; g.fillRect(X(a), T, X(Math.min(1950, b)) - X(a), H - T - B); }
    if (nowT != null && nowT > a) { g.fillStyle = "rgba(127,143,184,0.05)"; g.fillRect(X(Math.max(a, 1950)), T, X(Math.min(nowT, b)) - X(Math.max(a, 1950)), H - T - B); }
    const narrow = (W - L - R) / ((b - a) / 390) < 74;
    weeks.forEach((wk, i) => {
      if (i * 1950 + 1950 <= a || i * 1950 >= b) return;
      const now = P.weekId(c.day) === wk && c.weekday;
      g.fillStyle = i ? "#ffc531" : "#7f8fb8";
      const name = cfg.view === "day" ? P.label(`D:${viewDay()}`) : `${now ? "THIS WEEK" : i === 0 ? "WEEK BEFORE" : "WEEK"} · ${P.label(wk).replace("WEEK OF ", "")}`;
      g.fillText(name, Math.max(X(i * 1950), L) + 4, T - 8);
      P.children(wk).forEach((id, j) => {
        const t = i * 1950 + j * 390;
        if (t < a - 1 || t > b) return;
        g.strokeStyle = j ? "#1d2750" : "#2c3a7a"; g.beginPath(); g.moveTo(X(t), T); g.lineTo(X(t), H - B); g.stroke();
        if (cfg.view !== "day") { const lab = P.label(id); g.fillStyle = "#7f8fb8"; g.fillText(narrow ? lab[0] + lab.split("/")[1] : lab, X(t) + 3, H - 6); }
      });
    });
    if (cfg.view === "day") {
      for (const h of P.HOURS) {
        const t = a + (h - P.OPEN);
        g.strokeStyle = "#1d2750"; g.beginPath(); g.moveTo(X(t), T); g.lineTo(X(t), H - B); g.stroke();
        g.fillStyle = "#7f8fb8"; g.fillText(P.hm(h), X(t) + 3, H - 6);
      }
    }
    // levels
    for (const l of levels) {
      g.strokeStyle = l.r ? "rgba(255,77,109,0.45)" : "rgba(125,255,90,0.4)"; g.setLineDash([4, 4]);
      g.beginPath(); g.moveTo(L, Y(l.p)); g.lineTo(W - R, Y(l.p)); g.stroke(); g.setLineDash([]);
    }
    // what really happened
    if (actual.length) {
      g.strokeStyle = "#eaf6ff"; g.lineWidth = 1.5; g.lineJoin = "round"; g.beginPath();
      actual.forEach((pt, i) => (i && pt.day === actual[i - 1].day ? g.lineTo(X(pt.t), Y(pt.p)) : g.moveTo(X(pt.t), Y(pt.p)))); g.stroke(); g.lineWidth = 1;
    }
    // your predictions
    const dotted = (pts, color, width = 2.5) => {
      if (pts.length < 2) return;
      g.strokeStyle = color; g.lineWidth = width; g.lineCap = "round"; g.setLineDash([0.1, 5]);
      g.beginPath(); pts.forEach((pt, i) => (i ? g.lineTo(X(pt.t), Y(pt.p)) : g.moveTo(X(pt.t), Y(pt.p)))); g.stroke();
      g.setLineDash([]); g.lineWidth = 1; g.lineCap = "butt";
    };
    const GREY = "rgba(150,160,195,0.65)", GOLD = "#ffc531";
    for (const x of drawn) { dotted(x.past, GREY); dotted(x.ahead, GOLD); }
    for (const s of segs) {
      const r = ents[s.id]?.result, gone = P.stateOf(s.id, c) !== "future";
      if (r?.closed) continue;                               // a holiday: nothing to draw
      dotted(s.pts, gone ? GREY : GOLD);
      const end = s.pts.at(-1), judged = r && !r.closed && !r.nodata;
      g.fillStyle = judged ? (r.hit ? "#7dff5a" : "#ff4d6d") : gone ? GREY : GOLD;
      g.beginPath(); g.arc(X(end.t), Y(end.p), judged ? 3.5 : 2.5, 0, 2 * Math.PI); g.fill();
    }
    // the line being drawn
    if (stroke?.length > 1) {
      g.strokeStyle = "#22e6ff"; g.lineWidth = 2; g.beginPath();
      stroke.forEach(([t, p], i) => (i ? g.lineTo(X(t + 1950), Y(p)) : g.moveTo(X(t + 1950), Y(p)))); g.stroke(); g.lineWidth = 1;
    }
    // now
    if (nowT != null && inWin(nowT)) {
      g.strokeStyle = "#22e6ff"; g.beginPath(); g.moveTo(X(nowT), T); g.lineTo(X(nowT), H - B); g.stroke();
      g.fillStyle = "#22e6ff"; g.fillText("NOW", X(nowT) + 3, T + 10);
    }
    g.restore();
    for (const l of levels) { g.fillStyle = l.r ? "#ff4d6d" : "#7dff5a"; g.fillText(`${l.r ? "R" : "S"} ${l.p.toFixed(2)}`, W - R + 4, Y(l.p) + 3); }
    g.fillStyle = "#eaf6ff"; g.textAlign = "right"; g.fillText(`${sym} ${price.toFixed(2)}`, W - 6, 12); g.textAlign = "left";
    if (!segs.length && !drawn.length) { g.fillStyle = "#7f8fb8"; g.fillText(drawMode ? "Drag to the right of NOW to draw your path." : "Make calls below, or ✎ DRAW your path.", Math.max(X(1950), L) + 4, T + 24); }
    $("pc-draw-hint").textContent = drawMode
      ? (cfg.view === "day" ? "Drawing hours: your line sets this day's hour and 10-minute calls." : "Drawing days: your line sets the day calls it covers. Use DAY view to draw hour by hour.")
      : "";
  }

  // ------------------------------------------------------------------ drawing
  function pointAt(ev) {
    if (!geo) return null;
    const r = $("pc-chart").getBoundingClientRect(), x = ev.clientX - r.left, y = ev.clientY - r.top;
    const t = geo.a + ((x - geo.L) / (geo.W - geo.L - geo.R)) * (geo.b - geo.a);
    const p = geo.lo + (1 - (y - geo.T) / (geo.H - geo.T - geo.B)) * (geo.hi - geo.lo);
    const from = Math.max(1950, geo.nowT ?? 1950);
    return t < from - 1 ? null : [Math.min(t, 3900) - 1950, p];
  }
  async function finishStroke() {
    const s = stroke;
    stroke = null;
    if (geo) geo.hold = false;
    if (!s || s.length < 2) return render();
    const wk = week(), { from, pts } = aheadAsShown(wk);
    if (!(await saveDrawing(wk, P.mergeStroke(pts, s, from)))) return;
    const ch = cfg.view === "day" ? drawnChanges(wk, ["H", "T"], { day: viewDay() }) : drawnChanges(wk, ["D"]);
    if (ch.length) await commit(ch); else render();
  }
  {
    const cv = $("pc-chart");
    cv.addEventListener("pointerdown", (ev) => {
      if (!drawMode) return;
      const pt = pointAt(ev);
      if (!pt) { msg = "Draw to the right of NOW: what's already happened can't be predicted."; return render(); }
      ev.preventDefault();
      cv.setPointerCapture(ev.pointerId);
      geo.hold = true;
      stroke = [pt];
    });
    cv.addEventListener("pointermove", (ev) => {
      if (!stroke) return;
      const pt = pointAt(ev), step = (geo.b - geo.a) / Math.max(geo.W - geo.L - geo.R, 1) * 3;      // a point every ~3 px
      if (pt && pt[0] > stroke.at(-1)[0] + step) { stroke.push(pt); renderChart(); }
    });
    cv.addEventListener("pointerup", finishStroke);
    cv.addEventListener("pointercancel", () => { stroke = null; if (geo) geo.hold = false; render(); });
  }
  $("pc-draw").addEventListener("click", () => { drawMode = !drawMode; msg = ""; renderChart(); });
  $("pc-erase").addEventListener("click", async () => {
    const wk = week();
    if (!drawingOf(cfg.sym, wk).length) return;
    if (!confirm("Erase your drawing from now on? What's already past stays in the record.")) return;
    if (await saveDrawing(wk, [])) {
      const ch = drawnChanges(wk, ["D", "H", "T"], { existing: true });
      if (ch.length) await commit(ch); else render();
    }
  });
  for (const btn of $("pc-view").querySelectorAll("button")) btn.addEventListener("click", () => { cfg.view = btn.dataset.view; save(); renderChart(); });

  function render() {
    if (!app.onPredict()) return;
    $("pc-msg").textContent = msg || (!loaded ? "Loading your calls…" : "");
    $("pc-msg").hidden = !$("pc-msg").textContent;
    renderTickers();
    if (!cfg.sym) { $("pc-grid").replaceChildren(el("p", "hint", "Add a ticker to start.")); $("pc-detail").replaceChildren(); return; }
    renderGrid();
    renderDetail();
    renderChart();
    renderScore();
  }

  // ------------------------------------------------------------------ controls
  $("pc-add").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const s = $("pc-add-sym").value.trim().toUpperCase().replace(/[^A-Z0-9.^-]/g, "");
    if (!s) return;
    if (!cfg.tickers.includes(s)) cfg.tickers.push(s);
    cfg.sym = s; cfg.sel = null; save();
    $("pc-add-sym").value = "";
    render(); loadBars(s).then(render);
  });
  $("pc-remove").addEventListener("click", () => {
    if (!cfg.sym) return;
    if (Object.keys(calls(cfg.sym)).length) { msg = `${cfg.sym} has saved calls, so it stays (they're part of your record).`; return render(); }
    cfg.tickers = cfg.tickers.filter((t) => t !== cfg.sym); cfg.sym = tickers()[0] || null; save(); render();
  });
  $("pc-week-prev").addEventListener("click", () => { cfg.offset = Math.max(-12, cfg.offset - 1); cfg.sel = null; save(); render(); });
  $("pc-week-next").addEventListener("click", () => { cfg.offset = Math.min(2, cfg.offset + 1); cfg.sel = null; save(); render(); });
  $("pc-week-now").addEventListener("click", () => { cfg.offset = 0; cfg.sel = null; save(); render(); });
  for (const b of $("pc-scope").querySelectorAll("button")) b.addEventListener("click", () => { cfg.scope = b.dataset.scope; save(); renderScore(); });
  window.addEventListener("resize", () => { if (app.onPredict()) renderChart(); });

  return { refresh, render, pending, symbols: tickers };
}
