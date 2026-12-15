// TIMELAPSE → AFTER A CHANGE: what the price did after each square changed colour, against normal (flipstats.js),
// for one ticker or pooled over every monitor ticker; whether all timeframes agreeing does better; how often a flip on
// the finest timeframe spreads to the coarser ones and how fast; and which squares are really the same thing.
import * as F from "./flipstats.js";
import * as TL from "./timelapse.js";
import * as ST from "./structure.js";

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const pct = (x) => `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(2)}%`;
const LABEL = Object.fromEntries(TL.KEYS);
const TF_NAME = { "1m": "1 MIN", "5m": "5 MIN", "15m": "15 MIN", "30m": "30 MIN", "1h": "HOUR", "1d": "DAY", "1w": "WEEK" };
const mins = (m) => (m < 60 ? `${m} min` : m < 390 ? `${(m / 60).toFixed(1)} h` : `${(m / 1440).toFixed(1)} days`);

// Sum everything over the tickers given. feeds(sym) -> [{tf, bars, series}] finest first (the timeframes it has).
export const fresh = () => ({ acc: {}, spread: {}, agree: {}, syms: 0, fine: null });
export function compute(syms, feeds, days, out = fresh()) {
  const day = days ? new Set(days) : null;
  const keepFor = (bars) => (day ? (i) => day.has(bars[i].d.slice(0, 10)) : () => true);
  for (const sym of syms) {
    const fs = feeds(sym);
    if (!fs.length) continue;
    out.syms++;
    const fine = fs[0];
    out.fine ||= fine.tf;
    for (const f of fs) {
      const sets = { ...f.series, ...(f.events || {}) };      // the squares, and each structure behaviour (st:kind|dir)
      if (f === fine && fs.length > 1) for (const [k] of TL.KEYS) sets[`aligned:${k}`] = F.aligned(fs, k);
      F.collect(f.bars, sets, { keep: keepFor(f.bars), acc: (out.acc[f.tf] ||= {}) });
    }
    const keep = keepFor(fine.bars);
    for (const g of fs.slice(1)) {
      for (const [k] of TL.KEYS) {
        const mapped = F.onto(fine.bars, fine.tf, g.bars, g.tf, g.series[k]);
        F.spread(fine.bars, fine.tf, fine.series[k], mapped, { keep, acc: ((out.spread[g.tf] ||= {})[k] ||= { n: 0, spread: 0, minutes: [] }) });
      }
    }
    F.agreement(fine.series, { keep, acc: out.agree });
  }
  return out;
}

// One side (green: long, red: short) of a row: after vs normal over h candles, n, best/worst, target-first rate.
function side(flip, base, h) {
  const td = el("td", "fs-side");
  const f = F.read(flip), b = F.read(base);
  const x = f?.h[h], y = b?.h[h];
  if (!f?.n || !x) { td.append(el("span", "fs-dim", f?.n ? `n=${f.n}, too recent: not ${h} candles since` : "no changes · n=0")); td.classList.add("fs-low"); return td; }
  const edge = x.avg - y.avg, m = 2 * Math.hypot(x.se, y.se);
  td.classList.toggle("fs-low", f.low);
  td.classList.toggle("fs-beat", !f.low && edge > m);
  td.classList.toggle("fs-lag", !f.low && edge < -m);
  td.append(el("b", "", pct(x.avg)), el("span", "fs-dim", ` vs ${pct(y.avg)} normal`), el("span", "fs-n", ` · n=${f.n}`));
  td.append(el("small", "", `best ${pct(x.best)} · worst ${pct(x.worst)}` + (f.win != null ? ` · target first ${Math.round(100 * f.win)}% vs ${Math.round(100 * b.win)}%` : "")));
  td.title = `${f.n} changes${f.low ? ` (under ${F.MIN_N}: too few to go on)` : ""}. In at the next candle's open, out at the close ${h} candles later, `
    + `${F.COST}% taken off for costs: ${pct(x.avg)} on average (±${(2 * x.se).toFixed(2)}), up in ${Math.round(100 * x.up)}% of them. `
    + `The same trade from every candle in the stretch: ${pct(y.avg)} (n=${y.n}). Difference ${pct(edge)} (±${m.toFixed(2)})${!f.low && Math.abs(edge) > m ? ", more than chance" : ", within chance"}.`
    + (f.win != null ? `\nGraded like SCORES (1 ATR target and stop, ${F.GRADE} candles): target first in ${Math.round(100 * f.win)}% of the ${f.decided} decided, against ${Math.round(100 * b.win)}% from every candle.` : "");
  return td;
}

export function statsPanel(res, { h, scope, nSyms, onH, onScope, period, loading, span, onSpan, linked }) {
  const box = el("section", "tl-block fs");
  const head = el("div", "tl-head");
  head.append(el("b", "", "AFTER A CHANGE"), el("span", "", `${period} · ${res.syms} ticker${res.syms === 1 ? "" : "s"} · next ${h} candles · in at the next candle's open, less ${F.COST}% · grey: fewer than ${F.MIN_N} changes`));
  box.append(head);
  const ctl = el("div", "tl-controls");
  const tg = (lab, on, fn, title) => { const b = el("button", "tg", lab); b.setAttribute("aria-pressed", on); b.addEventListener("click", fn); if (title) b.title = title; return b; };
  const sc = el("div", "toggles"), hz = el("div", "toggles");
  sc.append(tg("THIS TICKER", scope === "one", () => onScope("one")), tg(`ALL MONITOR TICKERS (${nSyms})`, scope === "all", () => onScope("all"), "Pool the changes of every ticker in the monitor"));
  hz.append(el("span", "k", "CANDLES"), ...F.HORIZONS.map((x) => tg(String(x), x === h, () => onH(x))));
  const sp0 = el("div", "toggles");
  sp0.append(el("span", "k", "OVER"), tg("ALL HISTORY", span !== "period" || !linked, () => onSpan("all"), "Every candle on hand (the candle store keeps more each day)"),
    tg("THE PERIOD", span === "period" && linked, () => onSpan("period"), linked ? "Only the linked period's candles" : "Link a PERIOD first"));
  ctl.append(sc, hz, sp0);
  if (loading) ctl.append(el("span", "fs-dim", loading));
  box.append(ctl);
  if (!res.syms) { box.append(el("p", "hint", "Nothing to measure yet.")); return box; }

  // the main table: timeframe × square, then the aligned rows on the finest timeframe
  const t = el("table", "fs-table"), hr = el("tr");
  hr.append(el("th", "", ""), el("th", "", "→ GREEN, LONG"), el("th", "", "→ RED, SHORT"));
  t.append(hr);
  for (const [tf, acc] of Object.entries(res.acc)) {
    const names = Object.keys(acc).filter((k) => k !== "base" && !k.startsWith("aligned:") && !k.startsWith("st:"));
    const sts = Object.keys(acc).filter((k) => k.startsWith("st:")).sort();
    const al = Object.keys(acc).filter((k) => k.startsWith("aligned:"));
    for (const k of [...names, ...al, ...sts]) {
      const tr = el("tr", k.startsWith("aligned:") ? "fs-al" : "");
      const name = k.startsWith("aligned:") ? `ALL ALIGNED ${LABEL[k.slice(8)]}` : k.startsWith("st:") ? `STRUCTURE · ${ST.word(k.slice(3).split("|")[0], +k.split("|")[1])}` : LABEL[k];
      tr.append(el("th", "", `${TF_NAME[tf]} ${name}`), side(acc[k][1], acc.base[1], h), side(acc[k][-1], acc.base[-1], h));
      if (k.startsWith("aligned:")) tr.title = "Every chosen timeframe the same colour, timed on the finest timeframe's candles (a coarser candle counts once it has closed)";
      t.append(tr);
    }
  }
  box.append(t);

  // spread: finest → coarser
  const sp = Object.entries(res.spread);
  if (sp.length) {
    const s = el("table", "fs-table fs-small"), r0 = el("tr");
    r0.append(el("th", "", `${TF_NAME[res.fine]} CHANGE SPREADS TO`), ...sp.map(([tf]) => el("th", "", TF_NAME[tf])));
    s.append(r0);
    for (const [k, label] of TL.KEYS) {
      const tr = el("tr");
      tr.append(el("th", "", label));
      for (const [tf, by] of sp) {
        const x = by[k], td = el("td");
        if (!x?.n) { td.append(el("span", "fs-dim", "—")); td.classList.add("fs-low"); }
        else {
          const med = F.median(x.minutes);
          td.append(el("b", "", `${Math.round((100 * x.spread) / x.n)}%`), el("span", "fs-dim", med != null ? ` · median ${mins(med)}` : ""), el("span", "fs-n", ` · n=${x.n}`));
          td.classList.toggle("fs-low", x.n < F.MIN_N);
          td.title = `Of ${x.n} ${TF_NAME[res.fine].toLowerCase()} changes to green or red while the ${TF_NAME[tf].toLowerCase()} showed another colour, `
            + `${x.spread} saw the ${TF_NAME[tf].toLowerCase()} turn the same way before the ${TF_NAME[res.fine].toLowerCase()} changed again`
            + (med != null ? `, after ${mins(med)} (median)` : "");
        }
        tr.append(td);
      }
      s.append(tr);
    }
    box.append(s);
  }

  // which squares are the same thing
  const keys = TL.KEYS.map(([k]) => k);
  const ag = el("table", "fs-table fs-small fs-agree"), a0 = el("tr");
  a0.append(el("th", "", `${TF_NAME[res.fine]}: SAME COLOUR`), ...keys.map((k) => el("th", "", LABEL[k])));
  ag.append(a0);
  for (const a of keys) {
    const tr = el("tr");
    tr.append(el("th", "", LABEL[a]));
    for (const b of keys) {
      const c = res.agree[`${a}|${b}`] || res.agree[`${b}|${a}`], td = el("td");
      if (a === b) td.append(el("span", "fs-dim", "·"));
      else if (!c?.[1]) td.append(el("span", "fs-dim", "—"));
      else {
        const p = c[0] / c[1];
        td.textContent = `${Math.round(100 * p)}%`;
        td.style.setProperty("--p", p.toFixed(2));
        td.classList.add("fs-heat");
        td.title = `${LABEL[a]} and ${LABEL[b]} showed the same colour on ${c[0]} of ${c[1]} candles where both had one`;
      }
      tr.append(td);
    }
    ag.append(tr);
  }
  box.append(ag, el("p", "hint", "Green trades long and red short, so a positive number is the colour paying off. Normal is the same trade "
    + "from every candle in the stretch: a colour change is only worth acting on if it beats that by more than chance (a green "
    + "outline; red: worse than normal). Squares that agree most of the time are telling you the same thing twice."));
  return box;
}
