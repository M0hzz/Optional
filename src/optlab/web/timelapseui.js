// SIGNALS → TIMELAPSE: one ticker's board squares replayed over time, one block per timeframe. Each indicator is a strip
// of colour runs (green, white, red; deeper = stronger), with how long its current colour has lasted, and below it a
// log of every change: when, which way, and how long the colour before it had lasted.
import * as TL from "./timelapse.js";
import * as F from "./flipstats.js";
import * as ST from "./structure.js";
import * as FS from "./flipstatsui.js";
import { createReplay } from "./replayui.js";

const KEY = "optlab-sim-timelapse-v1";
const TFS = ["1m", "5m", "15m", "30m", "1h", "1d", "1w"];
// calendar days of stored history to ask for (the candle store keeps every candle fetched; Yahoo alone has 5 days of
// 1-minute and 10 of 5-minute candles)
const HISTORY = { "1m": 30, "5m": 90, "15m": 180, "30m": 365, "1h": 730 };
const TF_NAME = { "1m": "1 MIN", "5m": "5 MIN", "15m": "15 MIN", "30m": "30 MIN", "1h": "HOUR", "1d": "DAY", "1w": "WEEK" };
const TF_MIN = { "1m": 1, "5m": 5, "15m": 15, "30m": 30, "1h": 60 };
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
  let cfg = { sym: null, tfs: ["5m", "15m", "1h", "1d"], link: { on: true, from: "", to: "", preset: "2d" } };
  try { cfg = { ...cfg, ...JSON.parse(localStorage.getItem(KEY) || "{}") }; } catch { /* defaults */ }
  cfg.tfs = cfg.tfs.filter((t) => TFS.includes(t));
  cfg.link ||= { on: false, from: "", to: "" };
  cfg.fs = { h: 6, scope: "one", span: "all", ...(cfg.fs || {}) };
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
  // a preset period: the latest n sessions with bars (holidays don't use one up)
  function applyPreset(k) {
    const n = PRESETS[k][1];
    let ds = lastTradingDays(n, latestDay());
    for (let extra = n; extra < n + 10; extra++) {
      cfg.link = { on: true, from: ds[0], to: ds.at(-1), preset: k };
      if (linkedDays().length >= n) break;
      ds = lastTradingDays(extra + 1, latestDay());
    }
  }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch { /* private window */ } };
  const data = new Map();                    // `${sym}|${tf}` -> {bars, at, err, tl}
  let busy = false;

  const symbols = () => app.symbols();
  // Structure behaviours as series for AFTER A CHANGE: the behaviour's direction on the candle it completed, 0 on the
  // rest (from STRUCT_FROM on, once levels and zones have enough candles behind them).
  const STRUCT_FROM = 100;
  function structSets(bars, events) {
    const out = {};
    for (const e of events) {
      const k = `st:${e.kind}|${e.dir}`;
      out[k] ||= bars.map((_, i) => (i < STRUCT_FROM ? null : 0));
      out[k][e.i] = e.dir;
    }
    return out;
  }
  let fsNote = "", fsMemo = { key: null, res: null, running: false };
  // A ticker's chosen timeframes with their colours on every candle (after warm-up), finest first.
  const feeds = (sym) => TFS.filter((tf) => cfg.tfs.includes(tf)).map((tf) => {
    const d = data.get(`${sym}|${tf}`);
    if (!d?.bars?.length || d.bars.length < 30) return null;
    d.tlAll ||= TL.timeline(d.bars, tf, d.bars.length);
    d.series ||= F.series(d.bars, tf, d.tlAll);
    d.stEvents ||= ST.scan(d.bars, tf, { from: STRUCT_FROM });
    d.stSets ||= structSets(d.bars, d.stEvents);
    return { tf, bars: d.bars, series: d.series, events: d.stSets, at: d.at };
  }).filter(Boolean);
  // The pooled numbers take a while over many tickers: worked out a ticker at a time, without freezing the page, and
  // kept until the data, the timeframes or the period change.
  function flipStats(days) {
    const syms = cfg.fs.scope === "all" ? symbols() : [cfg.sym];
    const key = JSON.stringify([syms, cfg.tfs, days?.[0], days?.at(-1), syms.map((s) => cfg.tfs.map((tf) => data.get(`${s}|${tf}`)?.at))]);
    if (fsMemo.key !== key && !fsMemo.running) {
      fsMemo = { key, res: fsMemo.res, running: true };
      (async () => {
        const out = FS.fresh();
        for (const sym of syms) { await new Promise((r) => setTimeout(r, 0)); FS.compute([sym], feeds, days, out); }
        fsMemo = { key, res: out, running: false };
        render();
      })();
    }
    return fsMemo.res;
  }
  const replay = createReplay({ cfg, save, render: () => render(), feeds, data, api });
  // ALL ALIGNED: the indicator's colour where every chosen timeframe agrees, on the finest one's candles, as runs.
  const alMemo = new Map();
  function alignedRuns(k) {
    const fs = feeds(cfg.sym);
    if (fs.length < 2) return null;
    const mk = JSON.stringify([cfg.sym, k, fs.map((f) => [f.tf, f.at])]);
    if (alMemo.has(mk)) return alMemo.get(mk);
    if (alMemo.size > 64) alMemo.clear();
    const out = alignedRunsOf(fs, k);
    alMemo.set(mk, out);
    return out;
  }
  function alignedRunsOf(fs, k) {
    const s = F.aligned(fs, k), bars = fs[0].bars, runs = [];
    for (let i = 0; i < s.length; i++) {
      if (s[i] == null) continue;
      const last = runs.at(-1);
      if (last && last.state === s[i] && last.i1 === i - 1) { last.i1 = i; last.to = bars[i].d; }
      else runs.push({ state: s[i], i0: i, i1: i, from: bars[i].d, to: bars[i].d, peak: 0.7, text: "every chosen timeframe" });
    }
    for (const r of runs) {
      r.ongoing = r.i1 === bars.length - 1;
      r.p0 = bars[r.i0].c; r.p1 = bars[Math.min(r.i1 + 1, bars.length - 1)].c;
      r.move = r.p1 - r.p0; r.pct = r.p0 ? (100 * r.move) / r.p0 : 0;
    }
    return { tf: fs[0].tf, bars, runs };
  }
  const visible = () => app.onTimelapse();

  async function refresh() {
    if (!visible() || busy) return;
    const syms = symbols();
    if (!cfg.sym || !syms.includes(cfg.sym)) cfg.sym = syms[0] || null;
    if (!cfg.sym) return render();
    busy = true;
    const load = async (sym, tf, every) => {
      const k = `${sym}|${tf}`, d = data.get(k);
      if (d && Date.now() - d.at < every) return;
      try {
        const r = await api(`/api/bars/${encodeURIComponent(sym)}?tf=${tf}${HISTORY[tf] ? `&days=${HISTORY[tf]}` : ""}`);
        data.set(k, { bars: r.bars, at: Date.now(), tl: TL.timeline(r.bars, tf) });
      } catch (e) { data.set(k, { ...(d || {}), at: Date.now(), err: e.message }); }
    };
    await Promise.all(cfg.tfs.map((tf) => load(cfg.sym, tf, TF_MIN[tf] ? 30000 : 600000)));
    if (cfg.fs.scope === "all") {                 // the others for the pooled numbers: refreshed less often, one at a time
      for (const sym of syms.filter((x) => x !== cfg.sym)) {
        fsNote = `loading ${sym}…`;
        await Promise.all(cfg.tfs.map((tf) => load(sym, tf, TF_MIN[tf] ? 300000 : 1800000)));
      }
      fsNote = "";
    }
    busy = false;
    render();
  }

  // ------------------------------------------------------------------ rows (shared by both layouts)
  const cls = (st) => (st > 0 ? "g" : st < 0 ? "r" : "w");
  const pctShort = (p) => `${p > 0 ? "+" : p < 0 ? "−" : ""}${Math.abs(p).toFixed(2)}%`;
  // An indicator's row: its label (with, under PRICE, its average move while green and while red), the strip of colour
  // runs placed by place(r) -> [left, width] (0-1), and its colour at the end with how long it held.
  function indicatorRow(grid, k, label, list, place, tf, stats, endWords, rowName = label, range = "", warm = null) {
    const key = el("span", "tl-key", rowName);
    if (range) key.title = range;
    const st = stats?.[k];
    if (cfg.price && st) {
      const part = (s, word) => (st[s] ? `${word} ${pctShort(st[s].avg)}` : "");
      for (const t of [part(1, "G"), part(-1, "R")].filter(Boolean)) key.append(el("small", "", t));
      key.title = [range, ...["1", "0", "-1"].filter((s) => st[s]).map((s) => `While ${WORD[s].toLowerCase()} (${st[s].n} finished stretches): `
        + `the price moved ${pctShort(st[s].avg)} on average and rose in ${Math.round(100 * st[s].up)}% of them`)].filter(Boolean).join("\n");
    }
    grid.append(key);
    const strip = el("div", "tl-strip");
    if (warm) {                                              // not enough history yet for a colour you could trust
      const [x, w] = place(warm), seg = el("i", "tl-seg tl-warm");
      seg.style.left = `${100 * x}%`;
      seg.style.width = `${100 * w}%`;
      seg.title = `${label} · ${TF_NAME[tf]}: warming up until ${closeLabel(warm.to, tf)}, ${warm.why}`;
      strip.append(seg);
    }
    for (const r of list) {
      const [x, w] = place(r);
      const seg = el("i", `tl-seg ${cls(r.state)}`);
      seg.style.left = `${100 * x}%`;
      seg.style.width = `${100 * w}%`;
      seg.style.setProperty("--a", (r.state === 0 ? 0.5 : 0.3 + 0.7 * Math.min(1, Math.abs(r.peak))).toFixed(2));
      seg.title = `${label} · ${TF_NAME[tf]}: ${WORD[r.state]} from ${closeLabel(r.from, tf)} to ${closeLabel(r.to, tf)} · lasted ${TL.lasted(r.i1 - r.i0 + 1, tf)}`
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

  // ------------------------------------------------------------------ the timeframes' timelines, cut to the view
  // One entry per chosen timeframe, finest first: its colour runs, changes, price stats and how to place a run on the
  // strip; or why it's missing. Linked: everything on the period's shared axis. Standard: each its own stretch.
  function cutsFor(days) {
    const out = [];
    for (const tf of TFS.filter((t) => cfg.tfs.includes(t))) {
      const d = data.get(`${cfg.sym}|${tf}`);
      if (!d?.tl) { out.push({ tf, missing: d?.err || "loading…" }); continue; }
      if (days) {
        d.tlAll ||= TL.timeline(d.bars, tf, d.bars.length);
        const cut = TL.inPeriod(d.tlAll, d.bars, tf, days);
        if (!cut.covered) { out.push({ tf, missing: `no ${TF_NAME[tf].toLowerCase()} bars this far back (they reach back to ${shortDay(cut.first)})` }); continue; }
        out.push({ tf, d, runs: cut.runs, changes: cut.changes, warm: cut.warm, stats: cfg.price ? TL.colourStats(cut.runs) : null,
                   place: (r) => [r.x0, r.x1 - r.x0],
                   range: cut.first.slice(0, 10) > days[0] ? `${TF_NAME[tf].toLowerCase()} bars only reach back to ${shortDay(cut.first)}` : "",
                   endWords: (lab, r) => `At the period's end ${lab} (${TF_NAME[tf].toLowerCase()}) was ${WORD[r.state].toLowerCase()}, from ${closeLabel(r.from, tf)} to ${closeLabel(r.to, tf)}` });
      } else {
        const { runs, changes, start, end, warm } = d.tl, span = end - start + 1;
        out.push({ tf, d, runs, changes, warm, stats: cfg.price ? TL.colourStats(runs) : null,
                   place: (r) => [(r.i0 - start) / span, (r.i1 - r.i0 + 1) / span],
                   range: `${closeLabel(d.bars[start].d, tf)} → ${closeLabel(d.bars[end].d, tf)}`,
                   endWords: (lab, r) => `${lab} (${TF_NAME[tf].toLowerCase()}) has been ${WORD[r.state].toLowerCase()} since ${closeLabel(r.from, tf)} (${r.text})` });
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ one indicator, its timeframes stacked
  function indicatorBlock(k, label, cuts, days) {
    const box = el("section", "tl-block"), head = el("div", "tl-head");
    const changes = cuts.flatMap((c) => (c.changes || []).filter((x) => x.key === k).map((x) => ({ ...x, tf: c.tf })));
    head.append(el("b", "", label),
      el("span", "", `${days ? `${shortDay(days[0])} → ${shortDay(days.at(-1))} · linked` : "standard: each timeframe its own stretch (link a PERIOD to line them up)"} · ${changes.length} change${changes.length === 1 ? "" : "s"}`));
    box.append(head);
    const grid = el("div", "tl-grid");
    // the price, on the shared axis, from the finest timeframe shown
    const fine = days && cuts.find((c) => c.d);
    if (fine) priceRow(grid, fine.d.bars.map((x) => ({ at: TL.placeBar(x.d, fine.tf, days), p: x.c })).filter((q) => q.at).map((q) => ({ x: (q.at[0] + q.at[1]) / 2, p: q.p })));
    for (const c of cuts) {
      if (c.missing) {
        grid.append(el("span", "tl-key", TF_NAME[c.tf]), el("div", "tl-strip tl-missing", c.missing), el("span", "tl-now", "—"));
        continue;
      }
      const wm = c.warm?.[k] ? { ...c.warm[k], to: c.d.bars[c.warm[k].i1].d } : null;
      if (!c.runs[k]?.length && !wm) {                                // e.g. the session VWAP on daily bars
        const why = (k === "svwap" || k === "rvol") && !TF_MIN[c.tf] ? "intraday only: each daily or weekly bar is a session of its own" : "no readings on this timeframe yet";
        grid.append(el("span", "tl-key", TF_NAME[c.tf]), el("div", "tl-strip tl-missing", why), el("span", "tl-now", "—"));
        continue;
      }
      indicatorRow(grid, k, label, c.runs[k] || [], c.place, c.tf, c.stats, c.endWords, TF_NAME[c.tf], c.range, wm);
    }
    const al = alignedRuns(k), fineCut = al && cuts.find((c) => c.tf === al.tf && c.d);
    if (fineCut) {
      let list = al.runs, place;
      if (days) {
        list = list.map((r) => {
          let x0 = null, x1 = null;
          for (let i = r.i0; i <= r.i1; i++) { const p = TL.placeBar(al.bars[i].d, al.tf, days); if (!p) continue; x0 ??= p[0]; x1 = p[1]; }
          return x0 == null ? null : { ...r, x0, x1 };
        }).filter(Boolean);
        place = (r) => [r.x0, r.x1 - r.x0];
      } else {
        const { start, end } = fineCut.d.tl, span = end - start + 1;
        list = list.filter((r) => r.i1 >= start).map((r) => ({ ...r, i0: Math.max(r.i0, start) }));
        place = (r) => [(r.i0 - start) / span, (r.i1 - r.i0 + 1) / span];
      }
      const n = cuts.filter((c) => c.d).length;
      indicatorRow(grid, k, label, list, place, al.tf, null, (lab, r) => `${lab}: all ${n} timeframes ${WORD[r.state].toLowerCase()} from ${closeLabel(r.from, al.tf)} to ${closeLabel(r.to, al.tf)}`
        + (r.state === 0 ? " (white: they don't all agree)" : ""), "ALIGNED", `green when every chosen timeframe is green, red when every one is red, white otherwise; on ${TF_NAME[al.tf].toLowerCase()} candles`);
    }
    if (days) {
      grid.append(el("span"));
      const axis = el("div", "tl-axis"), every = days.length > 15 ? 5 : 1;
      days.forEach((day, i) => {
        if (i % every) return;
        const t = el("span", "", shortDay(day));
        t.style.left = `${(100 * i) / days.length}%`;
        axis.append(t);
      });
      grid.append(axis, el("span"));
    }
    box.append(grid, changeLog(k, changes));
    return box;
  }

  // ------------------------------------------------------------------ structure: behaviours at places, not colours
  // One lane per timeframe: a mark at each behaviour (▲ points up, ▼ down), hover for what and where; the list below.
  // What backs a behaviour up: other timeframes pointing the same way at the same time, or a 1-minute run.
  const backing = (e) => [e.with?.length ? `with ${e.with.map((t) => TF_NAME[t]).join(", ")}` : "", e.run ? `${e.run} in a row` : ""].filter(Boolean).join(" · ");
  function structureBlock(cuts, days) {
    const box = el("section", "tl-block"), head = el("div", "tl-head"), grid = el("div", "tl-grid");
    const all = [];
    // which behaviours are listed: everything from 5 minutes up, 1 minute only when another timeframe agrees or in a
    // run (ST.curate); worked out first so 1-minute marks with nothing behind them can be drawn faint
    const visible = [];
    for (const c of cuts) {
      if (c.missing || !c.d) continue;
      const span = c.d.tl.end - c.d.tl.start + 1;
      for (const e of c.d.stEvents || []) {
        const x = days ? TL.placeBar(c.d.bars[e.i].d, c.tf, days)?.[0] ?? null : e.i >= c.d.tl.start ? (e.i - c.d.tl.start) / span : null;
        if (x != null) visible.push({ ...e, tf: c.tf });
      }
    }
    const keyOf = (e) => `${e.tf}|${e.i}|${e.kind}|${e.dir}`;
    const curArr = ST.curate(visible), cur = new Map(curArr.map((e) => [keyOf(e), e]));
    // hover: a mark and its row (and every behaviour linked with it) glow together
    const groups = ST.linkGroups(curArr), groupOf = new Map(), els = new Map();
    for (const g of groups) { const ks = g.members.map(keyOf); for (const k of ks) groupOf.set(k, ks); }
    const reg = (k, node) => { if (!els.has(k)) els.set(k, []); els.get(k).push(node); node.dataset.k = k; };
    const glow = (keys, on, from) => {
      box.classList.toggle("st-hovering", on);
      for (const k of keys) for (const node of els.get(k) || []) node.classList.toggle("glow", on);
      if (on && from === "mark" && det.open) {            // bring the row into view inside the list, not the page
        const row = (els.get(keys[0]) || []).find((x) => x.tagName === "LI");
        if (row && (row.offsetTop < ul.scrollTop || row.offsetTop > ul.scrollTop + ul.clientHeight - 24)) ul.scrollTop = row.offsetTop - ul.clientHeight / 3;
      }
    };
    const hover = (node, k, from) => {
      const keys = groupOf.get(k) || [k];
      node.addEventListener("mouseenter", () => glow(keys, true, from));
      node.addEventListener("mouseleave", () => glow(keys, false, from));
    };
    const det = el("details", "tl-changes"), ul = el("ol", "tl-log");
    for (const c of cuts) {
      if (c.missing || !c.d) continue;
      const fs = feeds(cfg.sym).find((f) => f.tf === c.tf);
      const evs = c.d.stEvents || [];
      const span = c.d.tl.end - c.d.tl.start + 1;
      const xOf = (i) => (days ? TL.placeBar(c.d.bars[i].d, c.tf, days)?.[0] ?? null : i >= c.d.tl.start ? (i - c.d.tl.start) / span : null);
      const lane = el("div", "tl-strip st-lane");
      let shown = 0, last = null;
      for (const e of evs) {
        const x = xOf(e.i);
        if (x == null) continue;
        const ce = cur.get(`${c.tf}|${e.i}|${e.kind}|${e.dir}`) || { ...e, tf: c.tf, keep: true, with: [], run: 0, rank: 0 };
        shown++; if (ce.keep) last = e;
        const m = el("i", `st-mk ${e.dir > 0 ? "up" : "dn"}${e.vol >= 1.5 ? " heavy" : ""}${ce.keep ? "" : " faint"}`, e.dir > 0 ? "▲" : "▼");
        m.style.left = `${100 * x}%`;
        m.title = `${closeLabel(e.d, c.tf)} · ${TF_NAME[c.tf]}: ${ST.eventLine(e)}${backing(ce) ? ` · ${backing(ce)}` : ""}${ce.keep ? "" : " · not listed: no other timeframe agrees and not part of a run"}`;
        reg(keyOf(ce), m); hover(m, keyOf(ce), "mark");
        lane.append(m);
        all.push(ce);
      }
      if (!fs) continue;
      grid.append(el("span", "tl-key", TF_NAME[c.tf]), lane,
        el("span", "tl-now st-now", last ? `${last.word} ${last.dir > 0 ? "▲" : "▼"}` : shown ? "" : "none here"));
    }
    const listed = all.filter((e) => e.keep), dropped = all.length - listed.length;
    head.append(el("b", "", "STRUCTURE"), el("span", "", `behaviours at levels, zones, the value area, the opening range and yesterday's range · ${all.length} here · ▲ points up, ▼ down; bigger: 1.5× volume or more; faint: 1 minute with nothing behind it`));
    box.append(head, grid);
    det.open = !!cfg.open?.structure;
    det.addEventListener("toggle", () => { cfg.open = { ...(cfg.open || {}), structure: det.open }; save(); });
    det.append(el("summary", "", `BEHAVIOURS (${listed.length}) · newest first${dropped ? ` · ${dropped} on 1 minute left out (no other timeframe agreed, not part of a run)` : ""}`));
    // Linked behaviours on different timeframes are one entry: the longest timeframe's behaviour heads it, the others
    // sit under it. Over 150 rows: the longest timeframes (then the biggest groups) are kept first; shown newest first.
    const row = (e, inGroup = []) => {
      const li = el("li", `tl-ch st st-r${Math.min(e.rank, 6)} ${e.dir > 0 ? "up" : "dn"}`);
      const others = { ...e, with: e.with.filter((t) => !inGroup.includes(t)) };
      li.append(el("span", "tl-when", closeLabel(e.d, e.tf)), el("b", "", TF_NAME[e.tf]), el("span", "tl-move", `${e.word} ${e.dir > 0 ? "▲" : "▼"}`),
        el("span", "tl-after", ST.placeText(e.place)),
        el("small", "", [backing(others), e.vol != null ? `${e.vol.toFixed(1)}× volume` : ""].filter(Boolean).join(" · ")));
      reg(keyOf(e), li); hover(li, keyOf(e), "row");
      return li;
    };
    const ranked = groups.slice().sort((a, b) => b.rank - a.rank || b.members.length - a.members.length || b.to - a.to);
    const pick = [];
    let rows = 0;
    for (const g of ranked) { if (rows >= 150) break; pick.push(g); rows += g.members.length; }
    pick.sort((a, b) => b.to - a.to);
    for (const g of pick) {
      if (g.members.length === 1) { ul.append(row(g.members[0])); continue; }
      const tfs = g.members.map((e) => e.tf), lead = g.members[0];
      const li = el("li", `st-grp ${g.dir > 0 ? "up" : "dn"}`), sub = el("ol", "st-sub");
      const head2 = el("div", "st-gh");
      const per = [...new Set(tfs)].map((t) => { const n = tfs.filter((x) => x === t).length; return `${TF_NAME[t]}${n > 1 ? ` ×${n}` : ""}`; });
      head2.append(el("b", "", `LINKED ${g.dir > 0 ? "▲" : "▼"}`), el("span", "", `${tfs.length} behaviours on ${per.length} timeframes · ${per.join(" + ")}`),
        el("small", "", `led by ${TF_NAME[lead.tf]} ${lead.word} at ${closeLabel(lead.d, lead.tf)}`));
      hover(head2, keyOf(lead), "row");
      for (const e of g.members) sub.append(row(e, tfs));
      li.append(head2, sub);
      ul.append(li);
    }
    if (rows < listed.length) ul.append(el("li", "hint", `…and ${listed.length - rows} more on the shorter timeframes`));
    det.append(ul);
    box.append(det);
    return box;
  }

  // When a bar's reading was final, in minutes: for sorting changes from different timeframes together.
  const closeMinutes = (d, tf) => {
    const day = Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 60000;
    if (TF_MIN[tf]) return day + Math.min(+d.slice(11, 13) * 60 + +d.slice(14, 16) + TF_MIN[tf], 960);
    return day + (tf === "1w" ? 4 * 1440 : 0) + 960;
  };
  function changeLog(k, changes) {
    changes.sort((a, b) => closeMinutes(b.at, b.tf) - closeMinutes(a.at, a.tf));
    const det = el("details", "tl-changes");
    det.open = !!cfg.open?.[k];
    det.addEventListener("toggle", () => { cfg.open = { ...(cfg.open || {}), [k]: det.open }; save(); });
    det.append(el("summary", "", `CHANGES ON EVERY TIMEFRAME (${changes.length}) · newest first`));
    const ul = el("ol", "tl-log");
    for (const c of changes.slice(0, 150)) {
      const li = el("li", `tl-ch ${c.to > 0 ? "g" : c.to < 0 ? "r" : "w"}`);
      li.append(el("span", "tl-when", closeLabel(c.at, c.tf)), el("b", "", TF_NAME[c.tf]),
        el("span", "tl-move", `${WORD[c.from]} → ${WORD[c.to]}`),
        el("span", "tl-after", c.after ? `after ${TL.lasted(c.after.bars, c.tf)} ${WORD[c.from].toLowerCase()}`
          + (cfg.price && c.after.move != null ? ` · ${TL.moveText(c.after.move, c.after.pct)}` : "") : ""),
        el("small", "", c.text));
      ul.append(li);
    }
    if (changes.length > 150) ul.append(el("li", "hint", `…and ${changes.length - 150} older`));
    det.append(ul);
    return det;
  }

  function render() {
    if (!visible()) return;
    const syms = symbols();
    if (cfg.sym) app.focus?.(cfg.sym);              // the trader follows the timelapse's ticker
    $("tl-tickers").replaceChildren(...syms.map((s) => {
      const b = el("button", "tg", s);
      b.setAttribute("aria-pressed", s === cfg.sym);
      b.addEventListener("click", () => { cfg.sym = s; save(); app.focus?.(s, true); render(); refresh(); });
      return b;
    }));
    for (const b of $("tl-tfs").querySelectorAll("button")) b.setAttribute("aria-pressed", cfg.tfs.includes(b.dataset.tf));
    $("tl-price").setAttribute("aria-pressed", !!cfg.price);
    const pre = $("tl-period");
    if (!pre.querySelector("button[data-p]")) {
      const std = el("button", "tg", "STANDARD");
      std.dataset.p = "std";
      std.title = "Each timeframe shows its own usual stretch";
      std.addEventListener("click", () => { cfg.link.on = false; save(); render(); });
      pre.append(std, ...Object.entries(PRESETS).map(([k, [lab]]) => {
        const b = el("button", "tg", lab);
        b.dataset.p = k;
        b.addEventListener("click", () => { applyPreset(k); save(); render(); });
        return b;
      }));
    }
    if (cfg.link.on && cfg.link.preset) applyPreset(cfg.link.preset);      // keeps "2 DAYS" the latest two sessions
    for (const b of pre.querySelectorAll("button[data-p]")) b.setAttribute("aria-pressed", b.dataset.p === "std" ? !cfg.link.on : cfg.link.on && cfg.link.preset === b.dataset.p);
    if (document.activeElement !== $("tl-from")) $("tl-from").value = cfg.link.from || "";
    if (document.activeElement !== $("tl-to")) $("tl-to").value = cfg.link.to || "";
    $("tl-dates").classList.toggle("on", cfg.link.on && !cfg.link.preset);
    $("tl-empty").hidden = !!cfg.sym;
    if (!cfg.sym) { $("tl-blocks").replaceChildren(); return; }
    const days = linkedDays();
    if (days && !days.length) { $("tl-blocks").replaceChildren(el("p", "hint", "No trading days in this period.")); return; }
    const cuts = cutsFor(days);
    const blocks = [structureBlock(cuts, days), ...TL.KEYS.map(([k, label]) => indicatorBlock(k, label, cuts, days))];
    const over = cfg.fs.span === "period" && days ? days : null;
    const res = flipStats(over);
    const period = over ? `${shortDay(over[0])} → ${shortDay(over.at(-1))}` : "all the history on hand";
    const panel = res ? FS.statsPanel(res, { h: cfg.fs.h, scope: cfg.fs.scope, nSyms: syms.length, period, span: cfg.fs.span, linked: !!days,
      onSpan: (x) => { if (x === "period" && !days) return; cfg.fs.span = x; save(); render(); },
      loading: fsNote || (fsMemo.running ? "measuring…" : ""),
      onH: (h) => { cfg.fs.h = h; save(); render(); },
      onScope: (sc) => { cfg.fs.scope = sc; save(); render(); refresh(); } }) : el("p", "hint", "Measuring what happened after each change…");
    $("tl-blocks").replaceChildren(replay.panel(days), ...blocks, panel);
    replay.decorate($("tl-blocks"), days);
  }

  $("tl-price").addEventListener("click", () => { cfg.price = !cfg.price; save(); render(); });
  // a custom period: both dates set (in either order) links every timeframe to it
  for (const id of ["tl-from", "tl-to"]) {
    $(id).addEventListener("change", () => {
      let from = $("tl-from").value, to = $("tl-to").value;
      if (from && to && from > to) [from, to] = [to, from];
      cfg.link = { on: !!(from && to), from, to, preset: null };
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
  return { refresh, render };
}
