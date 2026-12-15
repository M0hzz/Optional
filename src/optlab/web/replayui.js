// TIMELAPSE → REPLAY (a linked period): drag the cursor or press play, and see the board and the chart exactly as
// optlab showed them at that moment: every chosen timeframe's squares as of its last closed candle (the same colours,
// dead band and warm-up as the strips), and the finest timeframe's candles up to the cursor, nothing after it.
// PAUSE AND GUESS hides the future, takes your call for the next few candles, then shows what happened and keeps
// your tally. The time axis carries the context: earnings reports, big opening gaps, the open and its first 30
// minutes, the economic releases you list, and where SCORES signals fired.
import * as TL from "./timelapse.js";
import * as B from "./board.js";
import * as F from "./flipstats.js";
import * as ST from "./structure.js";

const KEY = "optlab-sim-replay-v1";
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const TF_NAME = { "1m": "1 MIN", "5m": "5 MIN", "15m": "15 MIN", "30m": "30 MIN", "1h": "HOUR", "1d": "DAY", "1w": "WEEK" };
const pct = (x) => `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(2)}%`;
const TF_MIN = { "1m": 1, "5m": 5, "15m": 15, "30m": 30, "1h": 60 };
// when a candle closed: "12-10 09:45" (intraday, capped at 16:00) or "12-09 16:00" (daily)
export function closeOf(d, tf) {
  if (!TF_MIN[tf]) return `${d.slice(5, 10)} 16:00`;
  const m = Math.min(+d.slice(11, 13) * 60 + +d.slice(14, 16) + TF_MIN[tf], 960);
  return `${d.slice(5, 10)} ${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}
const NS = "http://www.w3.org/2000/svg";
const svgEl = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
export const GAP = 1;              // % between the previous close and the open that counts as a big gap

// Economic releases you care about, one per line: "2026-12-10 08:30 CPI" (a release before the open is marked at it).
export function parseEcon(text) {
  const out = [];
  for (const line of String(text || "").split("\n")) {
    const m = line.trim().match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{1,2}):(\d{2}))?\s*(.*)$/);
    if (m) out.push({ day: m[1], minute: m[2] ? +m[2] * 60 + +m[3] : 570, label: m[4] || "release" });
  }
  return out;
}

// Opening gaps of at least GAP %, from intraday candles: each day's first open against the day before's last close.
export function gaps(bars) {
  const out = [];
  for (let i = 1; i < bars.length; i++) {
    if (bars[i].d.slice(0, 10) === bars[i - 1].d.slice(0, 10)) continue;
    const g = 100 * (bars[i].o / bars[i - 1].c - 1);
    if (Math.abs(g) >= GAP) out.push({ day: bars[i].d.slice(0, 10), pct: g });
  }
  return out;
}

// The finest timeframe's candle index the cursor sits on, and every chosen timeframe's last closed candle by then.
export function asOf(feeds, d) {
  const fine = feeds[0], t = F.closeAt(d, fine.tf);
  return feeds.map((f) => {
    let j = -1;
    for (let lo = 0, hi = f.bars.length - 1; lo <= hi;) {       // last candle closed by t
      const mid = (lo + hi) >> 1;
      if (F.closeAt(f.bars[mid].d, f.tf) <= t) { j = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return { ...f, j };
  });
}

export function createReplay({ cfg, save, render, feeds, data, api }) {
  let st = { at: null, playing: null, guess: null, tally: { right: 0, n: 0 }, econ: "" };
  try { st = { ...st, ...JSON.parse(localStorage.getItem(KEY) || "{}"), playing: null, guess: null }; } catch { /* defaults */ }
  const keep = () => { try { localStorage.setItem(KEY, JSON.stringify({ at: st.at, tally: st.tally, econ: st.econ })); } catch { /* private */ } };
  const ctx = new Map();                     // sym -> {earnings, signals, at}
  async function loadContext(sym) {
    const c = ctx.get(sym);
    if (c && Date.now() - c.at < 300000) return;
    ctx.set(sym, { ...(c || { earnings: [], signals: [] }), at: Date.now() });
    try { const r = await api(`/api/context/${encodeURIComponent(sym)}`); ctx.set(sym, { ...r, at: Date.now() }); render(); } catch { /* markers are extra */ }
  }

  // the finest timeframe's candles inside the period: the cursor's stops
  const stops = (fine, days) => fine.bars.map((b, i) => (TL.placeBar(b.d, fine.tf, days) ? i : -1)).filter((i) => i >= 0);

  function stop() { if (st.playing) { clearInterval(st.playing); st.playing = null; } }
  function setAt(d) { st.at = d; keep(); render(); }

  // ------------------------------------------------------------------ the panel
  function panel(days) {
    const box = el("section", "tl-block rp");
    const fs = feeds(cfg.sym);
    const head = el("div", "tl-head");
    head.append(el("b", "", "REPLAY"), el("span", "", "drag the cursor or press play: the board and chart as optlab showed them then; nothing after the cursor"));
    box.append(head);
    if (!days || !fs.length) { box.append(el("p", "hint", "Link a PERIOD (TODAY, 2 DAYS, …) to replay it.")); return box; }
    loadContext(cfg.sym);
    const fine = fs[0], idx = stops(fine, days);
    if (!idx.length) { box.append(el("p", "hint", `No ${TF_NAME[fine.tf].toLowerCase()} candles in this period.`)); return box; }
    let pos = idx.findIndex((i) => fine.bars[i].d === st.at);
    if (pos < 0) pos = idx.length - 1;
    const cur = idx[pos], at = fine.bars[cur].d;
    st.at = at;

    // controls
    const ctl = el("div", "tl-controls rp-ctl");
    const btn = (lab, fn, title, on) => { const b = el("button", "tg", lab); b.addEventListener("click", fn); if (title) b.title = title; if (on != null) b.setAttribute("aria-pressed", on); return b; };
    const go = (p) => setAt(fine.bars[idx[Math.max(0, Math.min(idx.length - 1, p))]].d);
    const range = el("input");
    Object.assign(range, { type: "range", min: 0, max: idx.length - 1, value: pos, className: "rp-range" });
    range.setAttribute("aria-label", "Replay cursor");
    range.addEventListener("input", () => { stop(); go(+range.value); });
    const play = btn(st.playing ? "❚❚ PAUSE" : "▶ PLAY", () => {
      if (st.playing) { stop(); render(); return; }
      if (st.guess) return;
      if (pos >= idx.length - 1) go(0);
      st.playing = setInterval(() => {
        const p = idx.findIndex((i) => fine.bars[i].d === st.at);
        if (p < 0 || p >= idx.length - 1) { stop(); render(); return; }
        go(p + 1);
      }, 300);
      render();
    }, "Step through the period a candle at a time", !!st.playing);
    ctl.append(btn("◀", () => { stop(); go(pos - 1); }, "One candle back"), play, btn("▶|", () => { stop(); go(pos + 1); }, "One candle on"), range,
      el("span", "rp-at", `${closeOf(at, fine.tf)} · the ${TF_NAME[fine.tf].toLowerCase()} candle's close`));
    const guessBtn = btn(st.guess ? "GUESSING…" : "PAUSE AND GUESS", () => { if (st.guess) return; stop(); st.guess = { at, h: cfg.fs?.h || 6 }; render(); },
      "Hide what came next, make your call, then see", !!st.guess);
    ctl.append(guessBtn);
    box.append(ctl);

    // guessing: the call, then the answer
    if (st.guess && st.guess.at === at) box.append(guessBox(fine, cur));
    else if (st.guess) st.guess = null;

    // context lane and chart on the period's axis, cut at the cursor
    const hiding = !!st.guess && !st.guess.done;
    box.append(contextLane(days, fine, hiding ? TL.placeBar(at, fine.tf, days)[1] : null), chart(fine, days, cur, hiding));
    box.append(boardAt(fs, at));
    // your economic releases
    const det = el("details", "rp-econ"), ta = el("textarea");
    det.append(el("summary", "", `ECONOMIC RELEASES YOU FOLLOW (${parseEcon(st.econ).length})`));
    ta.value = st.econ; ta.rows = 4; ta.placeholder = "One per line, New York time:\n2026-12-10 08:30 CPI\n2026-12-10 14:00 FOMC";
    ta.addEventListener("change", () => { st.econ = ta.value; keep(); render(); });
    det.append(ta, el("p", "hint", "Marked on the time axis; a release before the open is marked at 09:30."));
    det.open = !!st.econOpen;
    det.addEventListener("toggle", () => { st.econOpen = det.open; });
    box.append(det);
    return box;
  }

  function guessBox(fine, cur) {
    const g = st.guess, h = g.h, w = el("div", "rp-guess");
    const a = F.atr(fine.bars)[cur], e = fine.bars[cur + 1]?.o;
    const band = a && e ? (25 * a) / e : 0.1;                     // "flat": within a quarter of an ATR, in %
    if (!g.done) {
      w.append(el("b", "", `Your call: the next ${h} candles (${TF_NAME[fine.tf].toLowerCase()}), from the next open`), el("span", "fs-dim", ` · flat = within ±${band.toFixed(2)}%`));
      for (const [lab, v] of [["UP", 1], ["FLAT", 0], ["DOWN", -1]]) {
        const b = el("button", `tg rp-call ${v > 0 ? "g" : v < 0 ? "r" : ""}`, lab);
        b.addEventListener("click", () => {
          const o = F.outcome(fine.bars, cur, h, 1, 0);
          if (!o) { g.done = { none: true }; render(); return; }
          const actual = Math.abs(o.ret) <= band ? 0 : Math.sign(o.ret);
          g.done = { call: v, actual, move: o.ret, best: o.best, worst: o.worst };
          st.tally = { right: st.tally.right + (v === actual), n: st.tally.n + 1 };
          keep(); render();
        });
        w.append(b);
      }
      w.append(btn2("CANCEL", () => { st.guess = null; render(); }));
    } else if (g.done.none) {
      w.append(el("span", "", `Not ${h} candles after this yet: nothing to check against.`), btn2("OK", () => { st.guess = null; render(); }));
    } else {
      const d = g.done, word = (v) => (v > 0 ? "UP" : v < 0 ? "DOWN" : "FLAT");
      w.append(el("b", d.call === d.actual ? "rp-right" : "rp-wrong", d.call === d.actual ? "RIGHT" : "WRONG"),
        el("span", "", ` You said ${word(d.call)}; it went ${word(d.actual)}: ${pct(d.move)} over ${h} candles (high ${pct(d.best)}, low ${pct(d.worst)}).`),
        el("span", "fs-dim", ` Your calls: ${st.tally.right} of ${st.tally.n} right (${Math.round((100 * st.tally.right) / st.tally.n)}%; guessing blind gets about 33%).`),
        btn2("GO ON", () => { st.guess = null; render(); }));
    }
    return w;
  }
  const btn2 = (lab, fn) => { const b = el("button", "tg", lab); b.addEventListener("click", fn); return b; };

  // markers on the period's axis
  function contextLane(days, fine, hideAfter) {
    const lane = el("div", "rp-lane"), n = days.length;
    const put = (x, cls, text, title) => {
      if (hideAfter != null && x > hideAfter) return; const m = el("i", `rp-mark ${cls}`, text); m.style.left = `${100 * x}%`; m.title = title; lane.append(m); };
    days.forEach((day, i) => {                                   // the open and its first 30 minutes
      const s = el("i", "rp-open");
      s.style.left = `${(100 * i) / n}%`; s.style.width = `${(100 * 30) / 390 / n}%`;
      s.title = `${day}: the open and its first 30 minutes`;
      lane.append(s);
    });
    const c = ctx.get(cfg.sym) || {};
    for (const day of c.earnings || []) {
      const i = days.indexOf(day);
      if (i >= 0) put(i / n, "rp-earn", "E", `${cfg.sym} reported earnings on ${day} (before the open or after the close: Nasdaq doesn't say which)`);
    }
    for (const g of gaps(fine.bars)) {
      const i = days.indexOf(g.day);
      if (i >= 0) put(i / n, g.pct > 0 ? "rp-gap g" : "rp-gap r", g.pct > 0 ? "▲" : "▼", `${g.day}: opened ${pct(g.pct)} from the day before's close`);
    }
    for (const r of parseEcon(st.econ)) {
      const i = days.indexOf(r.day);
      if (i >= 0) put((i + Math.max(0, Math.min(390, r.minute - 570)) / 390) / n, "rp-econ-m", "$", `${r.day} ${String(Math.floor(r.minute / 60)).padStart(2, "0")}:${String(r.minute % 60).padStart(2, "0")} ${r.label}`);
    }
    for (const s of c.signals || []) {
      const d = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(s.t)).replace(" ", "T");
      const i = days.indexOf(d.slice(0, 10));
      if (i < 0) continue;
      const m = Math.max(0, Math.min(390, +d.slice(11, 13) * 60 + +d.slice(14, 16) - 570));
      put((i + m / 390) / n, `rp-sig ${s.dir > 0 ? "g" : s.dir < 0 ? "r" : ""}`, "•", `SCORES: ${s.word || s.key} (${TF_NAME[s.tf] || s.tf}) at ${d.slice(5, 10)} ${d.slice(11)}${s.outcome ? ` → ${s.outcome}` : ""}`);
    }
    const wrap = el("div", "rp-row");
    wrap.append(el("span", "tl-key", "CONTEXT"), lane);
    return wrap;
  }

  // the finest timeframe's candles in the period, up to the cursor
  function chart(fine, days, cur, hideFuture) {
    const pts = [];
    for (let i = 0; i < fine.bars.length; i++) { const p = TL.placeBar(fine.bars[i].d, fine.tf, days); if (p) pts.push([i, p]); }
    const shown = pts.filter(([i]) => i <= cur), all = hideFuture ? shown : pts;
    const lo = Math.min(...all.map(([i]) => fine.bars[i].l)), hi = Math.max(...all.map(([i]) => fine.bars[i].h)), span = hi - lo || 1;
    const y = (p) => (96 - (92 * (p - lo)) / span).toFixed(2);
    const svg = svgEl("svg", { viewBox: "0 0 1000 100", preserveAspectRatio: "none", class: "rp-svg" });
    for (const [i, [x0, x1]] of pts) {
      const b = fine.bars[i], later = i > cur;
      if (later && hideFuture) continue;
      const cx = (500 * (x0 + x1)).toFixed(2), w = Math.max(0.6, 700 * (x1 - x0));
      const cls = `${b.c >= b.o ? "up" : "dn"}${later ? " later" : ""}`;
      svg.append(svgEl("line", { x1: cx, x2: cx, y1: y(b.h), y2: y(b.l), class: cls, "vector-effect": "non-scaling-stroke" }));
      svg.append(svgEl("rect", { x: (+cx - w / 2).toFixed(2), width: w.toFixed(2), y: y(Math.max(b.o, b.c)), height: Math.max(0.4, y(Math.min(b.o, b.c)) - y(Math.max(b.o, b.c))).toFixed(2), class: cls }));
    }
    const cp = TL.placeBar(fine.bars[cur].d, fine.tf, days);
    if (cp) svg.append(svgEl("line", { x1: 1000 * cp[1], x2: 1000 * cp[1], y1: 0, y2: 100, class: "cursor", "vector-effect": "non-scaling-stroke" }));
    const box = el("div", "tl-price rp-chart");
    box.append(svg, el("span", "tl-hi", hi.toFixed(2)), el("span", "tl-lo", lo.toFixed(2)));
    box.title = `${TF_NAME[fine.tf]} candles${hideFuture ? " up to the cursor (the rest is hidden while you guess)" : "; after the cursor, faded"}`;
    const row = el("div", "rp-row");
    row.append(el("span", "tl-key", `PRICE ${fine.bars[cur].c.toFixed(2)}`), box);
    return row;
  }

  // the board as it stood at the cursor: each timeframe as of its last closed candle
  function boardAt(fs, at) {
    const t = el("table", "fs-table rp-board"), hr = el("tr");
    hr.append(el("th", "", `BOARD AT ${closeOf(at, fs[0].tf)}`), ...TL.KEYS.map(([, lab]) => el("th", "", lab)), el("th", "", "STRUCTURE"));
    t.append(hr);
    for (const f of asOf(fs, at)) {
      const tr = el("tr"), d = data.get(`${cfg.sym}|${f.tf}`);
      tr.append(el("th", "", f.j >= 0 ? `${TF_NAME[f.tf]} · as of ${closeOf(f.bars[f.j].d, f.tf)}` : TF_NAME[f.tf]));
      let sq = {};
      if (f.j >= 21 && d) {
        d.cb ||= B.computeBoard(d.bars);
        d.vol ||= TL.volScores(d.bars, f.tf);
        sq = B.boardAt(d.bars, d.cb, f.j);
        if (d.vol[f.j]) sq.vol = d.vol[f.j];
      }
      for (const [k, lab] of TL.KEYS) {
        const s = f.j >= 0 ? f.series[k][f.j] : null, td = el("td", `rp-sq ${s > 0 ? "g" : s < 0 ? "r" : s === 0 ? "w" : "n"}`, s > 0 ? "GREEN" : s < 0 ? "RED" : s === 0 ? "WHITE" : "—");
        td.title = s == null ? `${lab}: no colour yet (warming up or no reading)` : `${lab}: ${sq[k]?.text || ""}`;
        tr.append(td);
      }
      // structure as of that candle: where price was, and its latest behaviour (from the causal scan)
      const stTd = el("td", "rp-st");
      if (f.j >= 40 && d?.cb) {
        const w = ST.whereAt(f.bars, f.tf, d.cb, f.j), ev = (d.stEvents || []).filter((e) => e.i <= f.j && e.i > f.j - 12).at(-1);
        stTd.append(el("b", "", w?.at ? `${w.inside ? "IN" : "AT"} ${ST.placeText(w.at)}` : w?.value || "between places"));
        if (ev) stTd.append(el("small", "", ` · ${ev.word} ${ev.dir > 0 ? "▲" : "▼"} ${f.j - ev.i === 0 ? "now" : `${f.j - ev.i} ago`}`));
        stTd.title = `${ST.whereLine(w)}${ev ? `\n${ST.eventLine(ev, f.j - ev.i)}` : ""}`;
      } else stTd.textContent = "—";
      tr.append(stTd);
      t.append(tr);
    }
    return t;
  }

  // the cursor across every strip in the blocks, and the future covered while guessing
  function decorate(root, days) {
    const fs = feeds(cfg.sym);
    root.classList.remove("rp-hiding");
    if (!days || !fs.length || !st.at) return;
    const p = TL.placeBar(st.at, fs[0].tf, days);
    if (!p) return;
    const hide = st.guess && !st.guess.done;
    root.classList.toggle("rp-hiding", !!hide);                  // colours now and the change logs give it away
    for (const s of root.querySelectorAll(".tl-strip:not(.tl-missing), .tl-price:not(.rp-chart)")) {
      const c = el("i", "tl-cursor");
      c.style.left = `${100 * p[1]}%`;
      s.append(c);
      if (hide) { const m = el("i", "tl-future"); m.style.left = `${100 * p[1]}%`; s.append(m); }
    }
  }

  return { panel, decorate, busy: () => !!st.playing || !!st.guess };
}
