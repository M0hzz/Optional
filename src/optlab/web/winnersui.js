// SIGNALS → WINNERS: every past bar tried as a call and a put (winners.js), the entries that would have made the target,
// what every indicator showed at each (with a jump to that moment in the timelapse), and whether those pictures came
// before winners more often than before everything else, checked on history they weren't found on.
import * as E from "./entry.js";
import * as W from "./winners.js";

const KEY = "optlab-sim-winners-v1";
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const when = (d) => `${MON[+d.slice(5, 7) - 1]} ${+d.slice(8, 10)}${d.length > 10 ? " " + d.slice(11, 16) : ""}`;
const pct = (x) => `${Math.round(100 * x)}%`;
const TFN = { "1m": "1m", "5m": "5m", "15m": "15m", "1h": "1h", "1d": "D" };
const STATE = { 1: "GREEN", 0: "WHITE", "-1": "RED" };

export function createWinners(app) {
  const { $, api } = app;
  let cfg = { sym: null, mode: "day5", side: 1, target: 0.1, stop: 0.1, dte: 7 };
  try { cfg = { ...cfg, ...JSON.parse(localStorage.getItem(KEY) || "{}") }; } catch { /* defaults */ }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch { /* private window */ } };
  const data = new Map();             // `${sym}|${tf}` -> {series, at}
  let cache = null, busy = false;     // {key, cands}

  async function refresh() {
    if (!app.visible() || busy) return;
    const syms = app.symbols();
    if (!cfg.sym || !syms.includes(cfg.sym)) cfg.sym = syms[0] || null;
    if (!cfg.sym) return render();
    busy = true;
    const now = Date.now();
    await Promise.all(E.TFS.filter((tf) => tf !== "1w").map(async (tf) => {
      const k = `${cfg.sym}|${tf}`, d = data.get(k);
      if (d && now - d.at < (tf === "1d" ? 600000 : 120000)) return;
      try { const r = await api(`/api/bars/${encodeURIComponent(cfg.sym)}?tf=${tf}`); data.set(k, { series: E.series(r.bars, tf), at: Date.now() }); cache = null; }
      catch (e) { data.set(k, { ...(d || {}), at: Date.now(), err: e.message }); }
    }));
    busy = false;
    render();
  }

  function candidates() {
    const ser = Object.fromEntries(E.TFS.map((tf) => [tf, data.get(`${cfg.sym}|${tf}`)?.series]).filter(([, s]) => s));
    const mode = W.MODES[cfg.mode];
    if (!ser[mode.tf] || !ser["1d"]) return null;
    const key = `${cfg.sym}|${cfg.mode}|${cfg.target}|${cfg.stop}|${cfg.dte}|${ser[mode.tf].bars.length}|${ser[mode.tf].bars.at(-1).d}`;
    if (cache?.key !== key) cache = { key, cands: W.scan(ser, mode, { target: cfg.target, stop: cfg.stop, dte: cfg.dte }), tf: mode.tf };
    return cache;
  }

  const wrap = (node) => { const d = el("div", "sb-wrap"); d.append(node); return d; };
  // a winner's indicator picture: one row per timeframe, one square per indicator
  function mini(snap) {
    const g = el("div", "wn-mini");
    for (const tf of W.SNAP_TFS) {
      g.append(el("span", "wn-tf", TFN[tf]));
      for (const [k, label] of W.KEYS) {
        const s = snap[tf]?.[k];
        const sq = el("i", `wn-sq ${s === 1 ? "g" : s === -1 ? "r" : s === 0 ? "w" : "na"}`);
        sq.title = `${tf} ${label}: ${s == null ? "no data" : STATE[s]}`;
        g.append(sq);
      }
    }
    return g;
  }

  function render() {
    if (!app.visible()) return;
    $("wn-tickers").replaceChildren(...app.symbols().map((s) => {
      const b = el("button", "tg", s);
      b.setAttribute("aria-pressed", s === cfg.sym);
      b.addEventListener("click", () => { cfg.sym = s; cache = null; save(); render(); refresh(); });
      return b;
    }));
    for (const [id, key, conv] of [["wn-mode", "mode", String], ["wn-side", "side", Number], ["wn-target", "target", Number], ["wn-stop", "stop", (v) => (v === "none" ? null : Number(v))], ["wn-dte", "dte", Number]]) {
      for (const b of $(id).querySelectorAll("button")) b.setAttribute("aria-pressed", conv(b.dataset.v) === cfg[key]);
    }
    const out = $("wn-body");
    if (!cfg.sym) { out.replaceChildren(el("p", "hint", "No tickers yet. Open a tab with a ticker, or add symbols to the home page's monitor.")); return; }
    const c = candidates();
    if (!c) { out.replaceChildren(el("p", "hint", "Loading bars…")); return; }
    const side = cfg.side, word = side > 0 ? "calls" : "puts", r = W.rates(c.cands, side), base = r.base.n ? r.base.wins / r.base.n : 0;
    const winners = W.distinct(c.cands, side);
    const goal = `+${pct(cfg.target)} before ${cfg.stop == null ? "time ran out" : `−${pct(cfg.stop)}`}`;
    const first = c.cands[0]?.d, last = c.cands.at(-1)?.d;
    const summary = el("div", "wn-summary");
    summary.append(el("b", "", `${winners.length} winning ${word.slice(0, -1)} move${winners.length === 1 ? "" : "s"}`),
      el("span", "", `${first ? `${when(first)} – ${when(last)}: ` : ""}of ${r.base.n} moments tried, ${r.base.wins} (${pct(base)}) would have made ${goal} on a ${cfg.dte}-day at-the-money ${word.slice(0, -1)}. That ${pct(base)} is what entering at any moment gets: an indicator only helps if it beats it.`));
    // 1 the winners
    const list = el("div", "wn-list");
    for (const x of [...winners].reverse().slice(0, 60)) {
      const row = el("div", "wn-row");
      const info = el("div", "wn-info");
      info.append(el("b", "", `${when(x.d)} · ${side > 0 ? "CALL" : "PUT"}`),
        el("span", "", `stock ${x.price.toFixed(2)} · est. premium $${(100 * x.premium).toFixed(0)} · +${pct(cfg.target)} by ${when(x.atD).slice(-5)}${x.gain > cfg.target + 0.02 ? ` (best seen +${pct(x.gain)})` : ""}`));
      const go = el("button", "tg", "TIMELAPSE ▸");
      go.title = "Open the timelapse on this day with this moment marked";
      go.addEventListener("click", () => app.openTimelapse(cfg.sym, x.d, c.tf));
      row.append(info, mini(x.snap), go);
      list.append(row);
    }
    // 2 what came before winners
    const heat = el("table", "wn-heat");
    const h = el("tr");
    h.append(el("th", "", ""), ...W.SNAP_TFS.map((tf) => el("th", "", TFN[tf] === "D" ? "DAY" : tf)));
    heat.append(h);
    for (const [k, label] of W.KEYS) {
      for (const s of [1, 0, -1]) {
        const tr = el("tr", s === -1 ? "last" : "");
        tr.append(el("th", "", `${label} ${STATE[s]}`));
        for (const tf of W.SNAP_TFS) {
          const x = r.cells[tf][k][s], td = el("td");
          if (x.n < 20) { td.textContent = x.n ? "·" : ""; td.className = "dim"; td.title = `${x.n} moments: too few`; }
          else {
            const rr = x.wins / x.n, lift = base ? rr / base : 1;
            td.textContent = pct(rr);
            td.className = lift >= 1.25 ? "hi" : lift <= 0.8 ? "lo" : "";
            td.title = `${tf} ${label} ${STATE[s]}: ${x.wins} of ${x.n} moments won (${pct(rr)}) vs ${pct(base)} overall`;
          }
          tr.append(td);
        }
        heat.append(tr);
      }
    }
    // 3 two-signal pictures, found early, checked late
    const cb = W.combos(c.cands, side);
    const ct = el("table", "wn-combos");
    const ch = el("tr");
    ch.append(...["PICTURE", "WHERE FOUND (FIRST 70%)", "UNSEEN (LAST 30%)", "VERDICT"].map((x) => el("th", "", x)));
    ct.append(ch);
    if (cb.base) {
      const bt = el("tr", "base");
      bt.append(el("td", "", "any moment"), el("td", "", `${pct(cb.base.train.wins / cb.base.train.n)} of ${cb.base.train.n}`),
        el("td", "", cb.base.test.n ? `${pct(cb.base.test.wins / cb.base.test.n)} of ${cb.base.test.n}` : "—"), el("td", "", "the yardstick"));
      ct.append(bt);
    }
    let held = 0;
    for (const f of cb.found) {
      const name = (cnd) => `${TFN[cnd[0]] === "D" ? "day" : cnd[0]} ${W.KEYS.find(([k]) => k === cnd[1])[1]} ${STATE[cnd[2]]}`;
      const tRate = f.test.n ? f.test.wins / f.test.n : null, bRate = cb.base.test.n ? cb.base.test.wins / cb.base.test.n : 0;
      const verdict = f.test.n < 8 ? "not enough unseen data" : tRate >= bRate + 0.1 ? "HELD UP" : "FADED";
      if (verdict === "HELD UP") held++;
      const tr = el("tr", verdict === "HELD UP" ? "held" : verdict === "FADED" ? "faded" : "dim");
      tr.append(el("td", "", `${name(f.a)} + ${name(f.b)}`), el("td", "", `${pct(f.rate)} of ${f.train.n}`),
        el("td", "", f.test.n ? `${pct(tRate)} of ${f.test.n}` : "—"), el("td", "", verdict));
      ct.append(tr);
    }
    const combosNote = !cb.found.length ? "Too few moments to look for combinations."
      : held ? `${held} of ${cb.found.length} pictures still beat the yardstick on history they weren't found on: worth watching, and worth checking again on more data.`
      : "None of the best-looking pictures held up on the history they weren't found on: on this data, what came before the winners also came before the losers.";
    out.replaceChildren(
      summary,
      el("h3", "wn-h", "1 · THE WINNERS (one per move, newest first) and what every indicator showed when you'd have entered"),
      el("p", "hint", "Each little grid: one row per timeframe (1 min to day), squares left to right VWAP · S&D ZONE · BIAS · EMA 9 · VOL. TIMELAPSE opens that day with the entry marked."),
      list.childNodes.length ? list : el("p", "hint", "No winning moves with these settings."),
      el("h3", "wn-h", `2 · WIN RATE BY WHAT AN INDICATOR SHOWED (${word}, vs ${pct(base)} for any moment)`),
      el("p", "hint", "Bright: won clearly more often than any moment did; dim red: clearly less. A dot: too few moments to say."),
      wrap(heat),
      el("h3", "wn-h", "3 · THE BEST TWO-SIGNAL PICTURES, CHECKED ON HISTORY THEY WEREN'T FOUND ON"),
      el("p", `wn-note ${held ? "up" : "down"}`, combosNote),
      wrap(ct),
    );
  }

  const bind = (id, key, conv) => {
    for (const b of $(id).querySelectorAll("button")) b.addEventListener("click", () => { cfg[key] = conv(b.dataset.v); save(); render(); });
  };
  bind("wn-mode", "mode", String);
  bind("wn-side", "side", Number);
  bind("wn-target", "target", Number);
  bind("wn-stop", "stop", (v) => (v === "none" ? null : Number(v)));
  bind("wn-dte", "dte", Number);
  return { refresh, render };
}
