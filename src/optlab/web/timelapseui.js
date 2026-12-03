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

// Today in New York, and the trading days counting back from the latest one.
const nyDay = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
function lastTradingDays(n, latest = nyDay()) {
  const out = [];
  for (let d = new Date(latest + "T12:00:00Z"); out.length < n; d.setUTCDate(d.getUTCDate() - 1)) {
    const wd = d.getUTCDay();
    if (wd > 0 && wd < 6) out.unshift(d.toISOString().slice(0, 10));
  }
  return out;
}
const PRESETS = { today: ["TODAY", 1], "2d": ["2 DAYS", 2], "5d": ["5 DAYS", 5], "1mo": ["1 MONTH", 21] };
const shortDay = (d) => `${MON[+d.slice(5, 7) - 1]} ${+d.slice(8, 10)}`;

export function createTimelapse(app) {
  const { $, api } = app;
  let cfg = { sym: null, tfs: ["5m", "1h", "1d"], link: { on: false, from: "", to: "" } };
  try { cfg = { ...cfg, ...JSON.parse(localStorage.getItem(KEY) || "{}") }; } catch { /* defaults */ }
  cfg.tfs = cfg.tfs.filter((t) => TFS.includes(t));
  cfg.link ||= { on: false, from: "", to: "" };
  // The period's trading days: weekdays from FROM to TO, less the ones the market was closed (a weekday inside the
  // bars' reach with no bar on any timeframe: a holiday).
  const linkedDays = () => {
    if (!cfg.link.on) return null;
    const series = [...data.entries()].filter(([k, d]) => k.startsWith(`${cfg.sym}|`) && d.bars?.length).map(([, d]) => d.bars);
    const traded = new Set(series.flatMap((b) => b.map((x) => x.d.slice(0, 10))));
    const reach = series.map((b) => [b[0].d.slice(0, 10), b.at(-1).d.slice(0, 10)]);
    return TL.tradingDays(cfg.link.from, cfg.link.to).filter((day) => traded.has(day) || !reach.some(([a, z]) => day >= a && day <= z));
  };
  // the latest day with bars (so "2 DAYS" before today's open means the last two sessions)
  const latestDay = () => {
    const ends = [...data.entries()].filter(([k, d]) => k.startsWith(`${cfg.sym}|`) && d.bars?.length).map(([, d]) => d.bars.at(-1).d.slice(0, 10));
    return ends.length ? ends.sort().at(-1) : nyDay();
  };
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

  // ------------------------------------------------------------------ rows (shared by both layouts)
  const cls = (st) => (st > 0 ? "g" : st < 0 ? "r" : "w");
  const pctShort = (p) => `${p > 0 ? "+" : p < 0 ? "−" : ""}${Math.abs(p).toFixed(2)}%`;
  // An indicator's row: its label (with, under PRICE, its average move while green and while red), the strip of colour
  // runs placed by place(r) -> [left, width] (0-1), and its colour at the end with how long it held.
  function indicatorRow(grid, k, label, list, place, tf, stats, endWords) {
    const key = el("span", "tl-key", label);
    const st = stats?.[k];
    if (cfg.price && st) {
      const part = (s, word) => (st[s] ? `${word} ${pctShort(st[s].avg)}` : "");
      for (const t of [part(1, "G"), part(-1, "R")].filter(Boolean)) key.append(el("small", "", t));
      key.title = ["1", "0", "-1"].filter((s) => st[s]).map((s) => `While ${WORD[s].toLowerCase()} (${st[s].n} finished stretches): `
        + `the price moved ${pctShort(st[s].avg)} on average and rose in ${Math.round(100 * st[s].up)}% of them`).join("\n");
    }
    grid.append(key);
    const strip = el("div", "tl-strip");
    for (const r of list) {
      const [x, w] = place(r);
      const seg = el("i", `tl-seg ${cls(r.state)}`);
      seg.style.left = `${100 * x}%`;
      seg.style.width = `${100 * w}%`;
      seg.style.setProperty("--a", (r.state === 0 ? 0.5 : 0.3 + 0.7 * Math.min(1, Math.abs(r.peak))).toFixed(2));
      seg.title = `${label}: ${WORD[r.state]} from ${closeLabel(r.from, tf)} to ${closeLabel(r.to, tf)} · lasted ${TL.lasted(r.i1 - r.i0 + 1, tf)}`
        + (cfg.price ? `\nPrice while ${WORD[r.state].toLowerCase()}: ${TL.moveText(r.move, r.pct)}${r.ongoing ? " so far" : ""} (${r.p0.toFixed(2)} → ${r.p1.toFixed(2)})` : "");
      if (cfg.price && w >= 0.045) seg.append(el("em", "", pctShort(r.pct)));
      strip.append(seg);
    }
    grid.append(strip);
    const last = list.at(-1);
    const tail = el("span", `tl-now ${last ? cls(last.state) : ""}`, last ? `${WORD[last.state]} · ${TL.lasted(last.i1 - last.i0 + 1, tf)}` : "—");
    if (last) {
      tail.title = endWords(label, last);
      if (cfg.price) tail.append(el("small", last.move > 0 ? "up" : last.move < 0 ? "down" : "", `${TL.moveText(last.move, last.pct)}${last.ongoing ? " so far" : ""}`));
    }
    grid.append(tail);
  }
  // The price over the same stretch, on the same axis: pts [{x (0-1), p}].
  function priceRow(grid, pts) {
    if (!cfg.price || pts.length < 2) return;
    grid.append(el("span", "tl-key", "PRICE"));
    const lo = Math.min(...pts.map((q) => q.p)), hi = Math.max(...pts.map((q) => q.p)), span = hi - lo || 1;
    const NS = "http://www.w3.org/2000/svg", svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 1000 100");
    svg.setAttribute("preserveAspectRatio", "none");
    const line = document.createElementNS(NS, "polyline");
    line.setAttribute("points", pts.map((q) => `${(1000 * q.x).toFixed(1)},${(96 - 92 * (q.p - lo) / span).toFixed(1)}`).join(" "));
    line.setAttribute("vector-effect", "non-scaling-stroke");
    svg.append(line);
    const box = el("div", "tl-price");
    box.append(svg, el("span", "tl-hi", hi.toFixed(2)), el("span", "tl-lo", lo.toFixed(2)));
    box.title = `Close from ${pts[0].p.toFixed(2)} to ${pts.at(-1).p.toFixed(2)}; high ${hi.toFixed(2)}, low ${lo.toFixed(2)}`;
    grid.append(box);
    const a = pts[0].p, z = pts.at(-1).p;
    grid.append(el("span", `tl-now ${z > a ? "g" : z < a ? "r" : "w"}`, `${z.toFixed(2)} · ${TL.moveText(z - a, (100 * (z - a)) / a)}`));
  }

  // ------------------------------------------------------------------ one timeframe
  function block(tf) {
    const d = data.get(`${cfg.sym}|${tf}`), box = el("section", "tl-block");
    const head = el("div", "tl-head");
    head.append(el("b", "", TF_NAME[tf]));
    box.append(head);
    if (!d?.tl) { box.append(el("p", "hint", d?.err || "Loading…")); return box; }
    const days = linkedDays();
    if (days && !days.length) { box.append(el("p", "hint", "No trading days in this period.")); return box; }
    if (days) return linkedBlock(tf, d, box, head, days);
    const { runs, changes, start, end } = d.tl, bars = d.bars, span = end - start + 1;
    head.append(el("span", "", `${closeLabel(bars[start].d, tf)} → ${closeLabel(bars[end].d, tf)} · ${span} bars · ${changes.length} changes`));
    const grid = el("div", "tl-grid"), stats = cfg.price ? TL.colourStats(runs) : null;
    priceRow(grid, bars.slice(start, end + 1).map((x, j) => ({ x: (j + 0.5) / span, p: x.c })));
    for (const [k, label] of TL.KEYS) {
      indicatorRow(grid, k, label, runs[k], (r) => [(r.i0 - start) / span, (r.i1 - r.i0 + 1) / span], tf, stats,
        (lab, r) => `${lab} has been ${WORD[r.state].toLowerCase()} since ${closeLabel(r.from, tf)} (${r.text})`);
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
    box.append(changeLog(tf, changes));
    return box;
  }

  // The same block on the period's shared axis: every timeframe lines up underneath the others.
  function linkedBlock(tf, d, box, head, days) {
    d.tlAll ||= TL.timeline(d.bars, tf, d.bars.length);
    const cut = TL.inPeriod(d.tlAll, d.bars, tf, days);
    head.append(el("span", "", `${shortDay(days[0])} → ${shortDay(days.at(-1))} · linked · ${cut.changes.length} change${cut.changes.length === 1 ? "" : "s"}`));
    if (!cut.covered) {
      box.append(el("p", "hint", `No ${TF_NAME[tf].toLowerCase()} bars in this period: they reach back to ${shortDay(cut.first)}.`));
      return box;
    }
    if (cut.first.slice(0, 10) > days[0]) head.append(el("span", "tl-warn", `${TF_NAME[tf].toLowerCase()} bars only reach back to ${shortDay(cut.first)}`));
    const grid = el("div", "tl-grid"), stats = cfg.price ? TL.colourStats(cut.runs) : null;
    priceRow(grid, d.bars.map((x) => ({ at: TL.placeBar(x.d, tf, days), p: x.c })).filter((q) => q.at).map((q) => ({ x: (q.at[0] + q.at[1]) / 2, p: q.p })));
    for (const [k, label] of TL.KEYS) {
      indicatorRow(grid, k, label, cut.runs[k], (r) => [r.x0, r.x1 - r.x0], tf, stats,
        (lab, r) => `At the period's end ${lab} was ${WORD[r.state].toLowerCase()}, from ${closeLabel(r.from, tf)} to ${closeLabel(r.to, tf)}`);
    }
    grid.append(el("span"));
    const axis = el("div", "tl-axis"), every = days.length > 15 ? 5 : 1;
    days.forEach((day, i) => {
      if (i % every) return;
      const t = el("span", "", shortDay(day));
      t.style.left = `${(100 * i) / days.length}%`;
      axis.append(t);
    });
    grid.append(axis, el("span"));
    // a moment marked from WINNERS: a line through every strip at that bar's close
    const at = cfg.mark && TL.placeBar(cfg.mark.d, cfg.mark.tf, days);
    if (at) {
      for (const s of grid.querySelectorAll(".tl-strip, .tl-price")) {
        const m = el("i", "tl-mark");
        m.style.left = `${100 * at[1]}%`;
        m.title = `the entry: ${closeLabel(cfg.mark.d, cfg.mark.tf)}`;
        s.append(m);
      }
    }
    box.append(grid, changeLog(tf, cut.changes));
    return box;
  }

  function changeLog(tf, changes) {
    const det = el("details", "tl-changes");
    det.open = !!cfg.open?.[tf];
    det.addEventListener("toggle", () => { cfg.open = { ...(cfg.open || {}), [tf]: det.open }; save(); });
    det.append(el("summary", "", `CHANGES (${changes.length}) · newest first`));
    const ul = el("ol", "tl-log");
    for (const c of changes.slice(0, 120)) {
      const li = el("li", `tl-ch ${c.to > 0 ? "g" : c.to < 0 ? "r" : "w"}`);
      li.append(el("span", "tl-when", closeLabel(c.at, tf)), el("b", "", c.label),
        el("span", "tl-move", `${WORD[c.from]} → ${WORD[c.to]}`),
        el("span", "tl-after", c.after ? `after ${TL.lasted(c.after.bars, tf)} ${WORD[c.from].toLowerCase()}`
          + (cfg.price && c.after.move != null ? ` · ${TL.moveText(c.after.move, c.after.pct)}` : "") : ""),
        el("small", "", c.text));
      ul.append(li);
    }
    if (changes.length > 120) ul.append(el("li", "hint", `…and ${changes.length - 120} older`));
    det.append(ul);
    return det;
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
    $("tl-price").setAttribute("aria-pressed", !!cfg.price);
    const pre = $("tl-period");
    if (!pre.querySelector("button[data-p]")) {
      const std = el("button", "tg", "STANDARD");
      std.dataset.p = "std";
      std.title = "Each timeframe shows its own usual stretch";
      std.addEventListener("click", () => { cfg.link.on = false; cfg.mark = null; save(); render(); });
      pre.append(std, ...Object.entries(PRESETS).map(([k, [lab, n]]) => {
        const b = el("button", "tg", lab);
        b.dataset.p = k;
        b.addEventListener("click", () => {
          // count back over days with bars, so holidays don't use up the preset
          cfg.mark = null;
          let ds = lastTradingDays(n, latestDay());
          for (let extra = n; extra < n + 10; extra++) {
            cfg.link = { on: true, from: ds[0], to: ds.at(-1), preset: k };
            if (linkedDays().length >= n) break;
            ds = lastTradingDays(extra + 1, latestDay());
          }
          save(); render();
        });
        return b;
      }));
    }
    for (const b of pre.querySelectorAll("button[data-p]")) b.setAttribute("aria-pressed", b.dataset.p === "std" ? !cfg.link.on : cfg.link.on && cfg.link.preset === b.dataset.p);
    if (document.activeElement !== $("tl-from")) $("tl-from").value = cfg.link.from || "";
    if (document.activeElement !== $("tl-to")) $("tl-to").value = cfg.link.to || "";
    $("tl-dates").classList.toggle("on", cfg.link.on && !cfg.link.preset);
    $("tl-empty").hidden = !!cfg.sym;
    $("tl-blocks").replaceChildren(...(cfg.sym ? TFS.filter((t) => cfg.tfs.includes(t)).map(block) : []));
  }

  $("tl-price").addEventListener("click", () => { cfg.price = !cfg.price; save(); render(); });
  // a custom period: both dates set (in either order) links every timeframe to it
  for (const id of ["tl-from", "tl-to"]) {
    $(id).addEventListener("change", () => {
      let from = $("tl-from").value, to = $("tl-to").value;
      if (from && to && from > to) [from, to] = [to, from];
      cfg.link = { on: !!(from && to), from, to, preset: null };
      cfg.mark = null;
      save(); render();
    });
  }
  for (const b of $("tl-tfs").querySelectorAll("button")) {
    b.addEventListener("click", () => {
      const tf = b.dataset.tf;
      cfg.tfs = cfg.tfs.includes(tf) ? cfg.tfs.filter((t) => t !== tf) : [...cfg.tfs, tf];
      save(); render(); refresh();
    });
  }
  // From WINNERS: this ticker, linked to that day, with the entry moment marked on every timeframe.
  function openAt(sym, d, tf) {
    cfg.sym = sym;
    cfg.link = { on: true, from: d.slice(0, 10), to: d.slice(0, 10), preset: null };
    cfg.mark = { d, tf };
    if (!cfg.tfs.includes(tf)) cfg.tfs = [...cfg.tfs, tf];
    cfg.price = true;
    save(); render(); refresh();
  }
  return { refresh, render, openAt };
}
