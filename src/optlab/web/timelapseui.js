// SIGNALS → TIMELAPSE: one ticker's board squares replayed over time, one block per timeframe. Each indicator is a strip
// of colour runs (green, white, red; deeper = stronger), with how long its current colour has lasted, and below it a
// log of every change: when, which way, and how long the colour before it had lasted.
import * as TL from "./timelapse.js";

const KEY = "optlab-sim-timelapse-v1";
const TFS = ["1m", "5m", "15m", "1h", "1d", "1w"];
const TF_NAME = { "1m": "1 MIN", "5m": "5 MIN", "15m": "15 MIN", "1h": "HOUR", "1d": "DAY", "1w": "WEEK" };
const TF_MIN = { "1m": 1, "5m": 5, "15m": 15, "1h": 60 };
const WORD = { 1: "GREEN", "-1": "RED", 0: "WHITE" };
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

// When a bar's reading was final: its close (intraday: start + the bar's length).
function closeLabel(d, tf, withDay = true) {
  const md = `${MON[+d.slice(5, 7) - 1]} ${+d.slice(8, 10)}`;
  if (!TF_MIN[tf]) return tf === "1w" ? `week of ${md}` : `${md} ${d.slice(0, 4)}`;
  const m = Math.min(+d.slice(11, 13) * 60 + +d.slice(14, 16) + TF_MIN[tf], 960);       // the 15:30 hour closes at 16:00
  const hm = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  return withDay ? `${md} ${hm}` : hm;
}

export function createTimelapse(app) {
  const { $, api } = app;
  let cfg = { sym: null, tfs: ["5m", "1h", "1d"] };
  try { cfg = { ...cfg, ...JSON.parse(localStorage.getItem(KEY) || "{}") }; } catch { /* defaults */ }
  cfg.tfs = cfg.tfs.filter((t) => TFS.includes(t));
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch { /* private window */ } };
  const data = new Map();                    // `${sym}|${tf}` -> {bars, at, err, tl}
  let busy = false;

  const symbols = () => app.symbols();
  const visible = () => app.onTimelapse();

  async function refresh() {
    if (!visible() || busy) return;
    const syms = symbols();
    if (!cfg.sym || !syms.includes(cfg.sym)) cfg.sym = syms[0] || null;
    if (!cfg.sym) return render();
    busy = true;
    const now = Date.now();
    await Promise.all(cfg.tfs.map(async (tf) => {
      const k = `${cfg.sym}|${tf}`, d = data.get(k);
      if (d && now - d.at < (TF_MIN[tf] ? 30000 : 600000)) return;
      try {
        const r = await api(`/api/bars/${encodeURIComponent(cfg.sym)}?tf=${tf}`);
        data.set(k, { bars: r.bars, at: Date.now(), tl: TL.timeline(r.bars, tf) });
      } catch (e) { data.set(k, { ...(d || {}), at: Date.now(), err: e.message }); }
    }));
    busy = false;
    render();
  }

  // ------------------------------------------------------------------ one timeframe
  function block(tf) {
    const d = data.get(`${cfg.sym}|${tf}`), box = el("section", "tl-block");
    const head = el("div", "tl-head");
    head.append(el("b", "", TF_NAME[tf]));
    box.append(head);
    if (!d?.tl) { box.append(el("p", "hint", d?.err || "Loading…")); return box; }
    const { runs, changes, start, end } = d.tl, bars = d.bars, span = end - start + 1;
    head.append(el("span", "", `${closeLabel(bars[start].d, tf)} → ${closeLabel(bars[end].d, tf)} · ${span} bars · ${changes.length} changes`));
    const grid = el("div", "tl-grid");
    for (const [k, label] of TL.KEYS) {
      grid.append(el("span", "tl-key", label));
      const strip = el("div", "tl-strip"), list = runs[k];
      for (const r of list) {
        const seg = el("i", `tl-seg ${r.state > 0 ? "g" : r.state < 0 ? "r" : "w"}`);
        seg.style.left = `${(100 * (r.i0 - start)) / span}%`;
        seg.style.width = `${(100 * (r.i1 - r.i0 + 1)) / span}%`;
        const a = r.state === 0 ? 0.5 : 0.3 + 0.7 * Math.min(1, Math.abs(r.peak));
        seg.style.setProperty("--a", a.toFixed(2));
        seg.title = `${label}: ${WORD[r.state]} from ${closeLabel(r.from, tf)} to ${closeLabel(r.to, tf)} · lasted ${TL.lasted(r.i1 - r.i0 + 1, tf)}`;
        strip.append(seg);
      }
      grid.append(strip);
      const now = list.at(-1);
      const tail = el("span", `tl-now ${now ? (now.state > 0 ? "g" : now.state < 0 ? "r" : "w") : ""}`,
        now ? `${WORD[now.state]} · ${TL.lasted(now.i1 - now.i0 + 1, tf)}` : "—");
      if (now) tail.title = `${label} has been ${WORD[now.state].toLowerCase()} since ${closeLabel(now.from, tf)} (${now.text})`;
      grid.append(tail);
    }
    // time marks under the strips: days for intraday, months for daily, years for weekly
    grid.append(el("span"));
    const axis = el("div", "tl-axis");
    let lastMark = null;
    for (let i = start; i <= end; i++) {
      const dd = bars[i].d, mark = TF_MIN[tf] ? dd.slice(0, 10) : tf === "1d" ? dd.slice(0, 7) : dd.slice(0, 4);
      if (mark === lastMark) continue;
      lastMark = mark;
      const t = el("span", "", TF_MIN[tf] ? `${MON[+dd.slice(5, 7) - 1]} ${+dd.slice(8, 10)}` : tf === "1d" ? MON[+dd.slice(5, 7) - 1] : dd.slice(0, 4));
      t.style.left = `${(100 * (i - start)) / span}%`;
      axis.append(t);
    }
    grid.append(axis, el("span"));
    box.append(grid);
    // the change log
    const det = el("details", "tl-changes");
    det.open = !!cfg.open?.[tf];
    det.addEventListener("toggle", () => { cfg.open = { ...(cfg.open || {}), [tf]: det.open }; save(); });
    det.append(el("summary", "", `CHANGES (${changes.length}) · newest first`));
    const ul = el("ol", "tl-log");
    for (const c of changes.slice(0, 120)) {
      const li = el("li", `tl-ch ${c.to > 0 ? "g" : c.to < 0 ? "r" : "w"}`);
      li.append(el("span", "tl-when", closeLabel(c.at, tf)), el("b", "", c.label),
        el("span", "tl-move", `${WORD[c.from]} → ${WORD[c.to]}`),
        el("span", "tl-after", c.after ? `after ${TL.lasted(c.after.bars, tf)} ${WORD[c.from].toLowerCase()}` : ""),
        el("small", "", c.text));
      ul.append(li);
    }
    if (changes.length > 120) ul.append(el("li", "hint", `…and ${changes.length - 120} older`));
    det.append(ul);
    box.append(det);
    return box;
  }

  function render() {
    if (!visible()) return;
    const syms = symbols();
    $("tl-tickers").replaceChildren(...syms.map((s) => {
      const b = el("button", "tg", s);
      b.setAttribute("aria-pressed", s === cfg.sym);
      b.addEventListener("click", () => { cfg.sym = s; save(); render(); refresh(); });
      return b;
    }));
    for (const b of $("tl-tfs").querySelectorAll("button")) b.setAttribute("aria-pressed", cfg.tfs.includes(b.dataset.tf));
    $("tl-empty").hidden = !!cfg.sym;
    $("tl-blocks").replaceChildren(...(cfg.sym ? TFS.filter((t) => cfg.tfs.includes(t)).map(block) : []));
  }

  for (const b of $("tl-tfs").querySelectorAll("button")) {
    b.addEventListener("click", () => {
      const tf = b.dataset.tf;
      cfg.tfs = cfg.tfs.includes(tf) ? cfg.tfs.filter((t) => t !== tf) : [...cfg.tfs, tf];
      save(); render(); refresh();
    });
  }
  return { refresh, render };
}
