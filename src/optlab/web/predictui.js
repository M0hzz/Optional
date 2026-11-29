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
  let cfg = { tickers: [], sym: null, offset: 0, sel: null, scope: "ticker" };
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
    } catch (e) { msg = e.message; }
    busy = false;
    if (app.onPredict()) render();
  }
  // something to judge, even when the tab isn't open?
  const pending = () => Object.values(store.tickers).some((s) => Object.entries(s).some(([id, e]) => e.call && !e.result && P.stateOf(id, app.clock()) === "done"));

  // ------------------------------------------------------------------ making a call
  async function setCall(id, call, note) {
    const sym = cfg.sym, prev = calls(sym)[id];
    try {
      const r = await put(`/api/predictions/${encodeURIComponent(sym)}/${encodeURIComponent(id)}`,
                          { call, note: note ?? prev?.note ?? "" });
      store.tickers[sym] ||= {};
      if (r.entry) store.tickers[sym][id] = r.entry; else delete store.tickers[sym][id];
      msg = "";
    } catch (e) { msg = e.message; }
    render();
  }

  async function fillRow(ids) {
    for (const id of ids) {
      if (P.stateOf(id, app.clock()) !== "future" || calls(cfg.sym)[id]?.call) continue;
      const rd = readFor(cfg.sym, id);
      if (rd?.call) await setCall(id, rd.call.call);
    }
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
    out.warn = P.disagreement(id, callMap(sym));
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
    if (s.st === "future") sub = s.read?.call ? `optlab: ${P.COND[s.read.call.call].short} ${pctTxt(s.read.call.p)}` : "open";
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
    const futureEmpty = ids.filter((id) => P.stateOf(id, app.clock()) === "future" && !calls(cfg.sym)[id]?.call);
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
    const pick = el("div", "pc-pick");
    for (const c of P.CONDITIONS) {
      const b = el("button", `pc-opt d-${DIR_CLS[c.dir]}`, c.name);
      b.setAttribute("aria-pressed", s.call === c.id);
      b.disabled = s.st !== "future";
      b.addEventListener("click", () => setCall(id, s.call === c.id ? null : c.id));
      pick.append(b);
    }
    parts.push(el("span", "k", s.st === "future" ? "YOUR CALL (TAP AGAIN TO CLEAR)" : "YOUR CALL"), pick);
    if (s.st === "future") {
      const note = el("input", "pc-note");
      note.placeholder = "why (optional): news, sentiment, a level you're watching…";
      note.maxLength = 500;
      note.value = e?.note || "";
      note.addEventListener("change", () => { if (s.call || note.value) setCall(id, s.call, note.value); });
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
  function renderChart() {
    const cv = $("pc-chart"), sym = cfg.sym, d = data.get(sym);
    const dpr = window.devicePixelRatio || 1, W = cv.clientWidth || 600, H = cv.clientHeight || 260;
    cv.width = W * dpr; cv.height = H * dpr;
    const g = cv.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    if (!d?.daily) { g.fillStyle = "#7f8fb8"; g.font = "12px monospace"; g.fillText(d?.err || "Loading…", 12, 20); return; }
    const w = week(), ws = P.parse(w).day, c = app.clock();
    const actual = (d.m5 || []).filter((b) => P.weekId(b.d.slice(0, 10)) === w)
      .map((b) => ({ t: P.weekTime(ws, b.d.slice(0, 10), +b.d.slice(11, 13) * 60 + +b.d.slice(14, 16) + 5), p: b.c }));
    const price = app.livePrice(sym) ?? d.m5?.at(-1)?.c ?? d.daily.at(-1).c;
    const firstOpen = (id) => {
      const s = P.startOf(id), e = P.endOf(id), sk = `${s.day}T${P.hm(s.minute)}`, ek = `${e.day}T${P.hm(e.minute)}`;
      return (d.m5 || []).find((b) => b.d >= sk && b.d < ek)?.o ?? null;
    };
    const P0 = firstOpen(w) ?? price;
    const around = (kind, p) => {
      if (kind === "W" || kind === "D") { const lv = LV.findLevels(d.daily, 126, p, 2, 0.004); return { R: lv.resistance[0]?.price, S: lv.support[0]?.price, a: LV.atr(d.daily) * (kind === "W" ? 2.2 : 1) }; }
      const bars = (kind === "H" ? d.m15 : d.m5) || d.daily;
      const lv = LV.findLevels(bars, kind === "H" ? 130 : 156, p, 2, kind === "H" ? 0.0015 : 0.001);
      return { R: lv.resistance[0]?.price, S: lv.support[0]?.price, a: LV.atr(bars) * (kind === "H" ? 2 : 1.5) };
    };
    const segs = P.path(w, callMap(sym), P0, firstOpen, around);
    const lv = LV.findLevels(d.daily, 126, price, 2, 0.004);
    const levels = [...lv.resistance.map((x) => ({ p: x.price, r: true })), ...lv.support.map((x) => ({ p: x.price, r: false }))];
    const ys = [...actual.map((x) => x.p), ...segs.flatMap((s) => s.pts.map((x) => x.p)), price, ...levels.map((x) => x.p)];
    let lo = Math.min(...ys), hi = Math.max(...ys);
    const padY = (hi - lo) * 0.08 || price * 0.01; lo -= padY; hi += padY;
    const L = 8, R = 62, T = 18, B = 22;
    const X = (t) => L + (t / 1950) * (W - L - R), Y = (p) => T + (1 - (p - lo) / (hi - lo)) * (H - T - B);
    g.font = "10px monospace";
    // days
    P.children(w).forEach((id, i) => {
      const x = X(i * 390);
      g.strokeStyle = "#1d2750"; g.beginPath(); g.moveTo(x, T); g.lineTo(x, H - B); g.stroke();
      g.fillStyle = "#7f8fb8"; g.fillText(P.label(id), x + 4, H - 6);
    });
    // levels
    for (const l of levels) {
      g.strokeStyle = l.r ? "rgba(255,77,109,0.55)" : "rgba(125,255,90,0.5)"; g.setLineDash([4, 4]);
      g.beginPath(); g.moveTo(L, Y(l.p)); g.lineTo(W - R, Y(l.p)); g.stroke(); g.setLineDash([]);
      g.fillStyle = l.r ? "#ff4d6d" : "#7dff5a"; g.fillText(`${l.r ? "R" : "S"} ${l.p.toFixed(2)}`, W - R + 4, Y(l.p) + 3);
    }
    // your path: pink while it can still play out, green or red once judged
    for (const s of segs) {
      const r = calls(sym)[s.id]?.result;
      g.strokeStyle = r && !r.closed && !r.nodata ? (r.hit ? "#7dff5a" : "#ff4d6d") : "#ff3df0";
      g.lineWidth = 2; g.setLineDash(P.stateOf(s.id, c) === "future" ? [6, 4] : []);
      g.beginPath(); s.pts.forEach((pt, i) => (i ? g.lineTo(X(pt.t), Y(pt.p)) : g.moveTo(X(pt.t), Y(pt.p)))); g.stroke();
      g.setLineDash([]); g.lineWidth = 1;
    }
    // what really happened
    if (actual.length) {
      g.strokeStyle = "#eaf6ff"; g.lineWidth = 1.5; g.beginPath();
      actual.forEach((pt, i) => (i ? g.lineTo(X(pt.t), Y(pt.p)) : g.moveTo(X(pt.t), Y(pt.p)))); g.stroke(); g.lineWidth = 1;
    }
    // now
    if (c.weekday && P.weekId(c.day) === w) {
      const x = X(P.weekTime(ws, c.day, c.minute));
      g.strokeStyle = "#22e6ff"; g.beginPath(); g.moveTo(x, T); g.lineTo(x, H - B); g.stroke();
      g.fillStyle = "#22e6ff"; g.fillText("NOW", x + 3, T - 5);
    }
    g.fillStyle = "#eaf6ff"; g.fillText(`${sym} ${price.toFixed(2)}`, L, 12);
    if (!segs.length) { g.fillStyle = "#7f8fb8"; g.fillText("Make calls below: your path draws here.", L + 110, 12); }
  }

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
