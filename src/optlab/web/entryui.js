// SIGNALS → ENTRIES: the entry rule (entry.js) on every timeframe set for one ticker: where it stands now, and how it
// did when replayed over the bars the app has. Watches the chosen ticker while the page is open and pops up when a set
// says ENTER.
import * as E from "./entry.js";
import * as W from "./winners.js";
import { drawTrades } from "./tradechart.js";

const KEY = "optlab-sim-entries-v1";
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const money = (v) => `${v < 0 ? "−" : "+"}$${Math.abs(v).toFixed(v % 1 && Math.abs(v) < 100 ? 2 : 0)}`;
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const when = (d) => `${MON[+d.slice(5, 7) - 1]} ${+d.slice(8, 10)}${d.length > 10 ? " " + d.slice(11, 16) : ""}`;
const HOW = { target: "hit target", stop: "hit stop", turn: "middle turned", time: "time's up" };
const sampleWord = (n) => (n < 10 ? "too few to judge" : n < 30 ? "early read" : "fair sample");

export function createEntries(app) {
  const { $, api } = app;
  let cfg = { sym: null, delta: 0.5, strict: false, custom: { dir: "1h", setup: "15m", trig: "5m", days: 0 }, alerts: true, open: {},
              useTarget: true, useStop: true, chart: {}, win: {} };
  try { cfg = { ...cfg, ...JSON.parse(localStorage.getItem(KEY) || "{}") }; } catch { /* defaults */ }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch { /* private window */ } };
  const data = new Map();                // `${sym}|${tf}` -> {series, at, err}
  const lastCode = new Map();            // `${sym}|${trio}` -> code seen last
  let busy = false;
  const draws = [];                      // charts to draw once their cards are on the page

  // ------------------------------------------------------------------ the trade chart under a card
  // A window of the bars around the trades: the latest stretch to start (2 days of intraday bars, or 150 bars),
  // EARLIER / LATER to page, and clicking a trade in a list centres on it.
  function chartBlock(id, S, trades, note) {
    const wrap = el("div", "en-chart");
    const btn = el("button", "tg", cfg.chart[id] ? "HIDE CHART" : "SHOW ON CHART");
    btn.setAttribute("aria-pressed", !!cfg.chart[id]);
    btn.addEventListener("click", () => { cfg.chart[id] = !cfg.chart[id]; save(); render(); });
    const bar = el("div", "en-chart-bar");
    bar.append(btn);
    wrap.append(bar);
    if (!cfg.chart[id] || !S) return wrap;
    const n = S.bars.length, perDay = S.tf === "1m" ? 390 : S.tf === "5m" ? 78 : S.tf === "15m" ? 26 : S.tf === "1h" ? 7 : 1;
    const span = Math.min(n, perDay > 1 ? perDay * 2 : 150);
    let w = cfg.win[id];
    if (!w || w.a == null) w = cfg.win[id] = { a: n - span, b: n - 1, n, focus: null };
    else if (w.n !== n) {                                   // new bars: follow them only if you were at the latest
      if (w.b >= (w.n ?? n) - 1) { const len = w.b - w.a + 1; w.b = n - 1; w.a = Math.max(0, n - len); }
      w.a = Math.min(w.a, n - 1); w.b = Math.min(w.b, n - 1); w.n = n;
    }
    const page = (dir) => { const len = w.b - w.a + 1; w.a = Math.max(0, Math.min(n - len, w.a + dir * Math.round(len * 0.8))); w.b = w.a + len - 1; w.focus = null; save(); render(); };
    const earlier = el("button", "tg", "◀ EARLIER"), later = el("button", "tg", "LATER ▶"), latest = el("button", "tg", "LATEST");
    earlier.addEventListener("click", () => page(-1));
    later.addEventListener("click", () => page(1));
    latest.addEventListener("click", () => { cfg.win[id] = null; save(); render(); });
    const inView = trades.filter((t) => t.j >= w.a && t.i <= w.b).length;
    bar.append(earlier, later, latest, el("span", "hint", `${when(S.bars[w.a].d)} – ${when(S.bars[w.b].d)} · ${inView} of ${trades.length} trades in view${note ? ` · ${note}` : ""}`));
    const cv = el("canvas", "en-canvas");
    wrap.append(cv, el("p", "hint en-legend", "▲ call entry · ▼ put entry · ● exit (green gain, red loss) · dotted: take-profit and stop while open · cyan: VWAP"));
    draws.push(() => drawTrades(cv, { bars: S.bars, vwap: S.cb?.vwap || [], trades, a: w.a, b: w.b, focus: w.focus }));
    return wrap;
  }
  // centre a card's chart on one trade
  function focusTrade(id, t) {
    const w = cfg.win[id] || {}, len = w.a != null ? w.b - w.a + 1 : 160;
    const mid = Math.round((t.i + t.j) / 2), n = w.n ?? Infinity;
    cfg.win[id] = { ...w, a: Math.max(0, mid - Math.floor(len / 2)), b: Math.max(0, mid - Math.floor(len / 2)) + len - 1, focus: t.i };
    if (cfg.win[id].b >= n) { cfg.win[id].b = n - 1; cfg.win[id].a = Math.max(0, n - len); }
    cfg.chart[id] = true;
    save(); render();
  }

  const trios = () => [...E.TRIOS, { id: "custom", name: "CUSTOM", ...cfg.custom }];

  // ------------------------------------------------------------------ FROM WINNERS: the entries the winners dictate
  // The WINNERS tab's settings (entry bars, profit, stop, contract) decide what counts as a winner.
  const wcfg = () => { try { return { mode: "day5", target: 0.1, stop: 0.1, dte: 7, ...JSON.parse(localStorage.getItem("optlab-sim-winners-v1") || "{}") }; } catch { return { mode: "day5", target: 0.1, stop: 0.1, dte: 7 }; } };
  let learned = null;                    // {key, out}
  function fromWinners(s) {
    const w = wcfg(), mode = W.MODES[w.mode] || W.MODES.day5;
    if (!s[mode.tf] || !s["1d"]) return null;
    const key = `${cfg.sym}|${JSON.stringify(w)}|${s[mode.tf].bars.length}|${s[mode.tf].bars.at(-1).d}`;
    if (learned?.key !== key) {
      const cands = W.scan(s, mode, { target: w.target, stop: w.stop, dte: w.dte });
      const sides = {};
      for (const side of [1, -1]) {
        const model = W.learn(cands, side, mode.learn), pr = W.proof(cands, side, { tfs: mode.learn });
        const prate = pr && pr.picks.length ? pr.wins / pr.picks.length : null, arate = pr && pr.any.n ? pr.any.wins / pr.any.n : null;
        const tag = !pr || pr.picks.length < 8 ? "TOO FEW PICKS TO TELL" : prate >= arate + 0.1 ? `PASSED THE TEST (${pr.picks.length} picks)` : "FAILED THE TEST";
        sides[side] = { model, pr, prate, arate, tag };
      }
      learned = { key, w, mode, sides };
    }
    const now = W.snapshot(s, nowKey());
    for (const side of [1, -1]) { const x = learned.sides[side]; x.now = W.chance(x.model, now); }
    const best = [1, -1].map((sd) => ({ sd, x: learned.sides[sd] })).filter(({ x }) => x.model && x.now != null)
      .sort((a, b) => (b.x.now - b.x.model.base) - (a.x.now - a.x.model.base))[0];
    const edge = best ? best.x.now - best.x.model.base : 0;
    const code = !best ? "LOADING" : edge >= 0.1 ? "ENTER" : edge >= 0.05 ? "GET READY" : "NO TRADE";
    return { ...learned, best, edge, code };
  }
  const pctW = (x) => `${Math.round(100 * x)}%`;
  const STATEW = { 1: "GREEN", 0: "WHITE", "-1": "RED" };
  const KEYNAME = Object.fromEntries(W.KEYS);
  const tfW = (tf) => (tf === "1d" ? "day" : tf);
  function winnersCard(s) {
    const box = el("section", "en-card"), L = fromWinners(s);
    const head = el("div", "en-head");
    head.append(el("b", "", "FROM WINNERS"));
    box.append(head);
    if (!L) { box.append(el("p", "hint", "Loading bars…")); return box; }
    const { w, mode, best, code } = L, side = best?.sd;
    head.append(el("span", "en-tfs", `${mode.label.toLowerCase()} · a winner made +${pctW(w.target)} before ${w.stop == null ? "time ran out" : `−${pctW(w.stop)}`} on a ${w.dte}-day at-the-money option · change these in WINNERS`));
    const label = code === "ENTER" ? `ENTER ${side > 0 ? "CALLS" : "PUTS"}` : code === "NO TRADE" ? "NO EDGE NOW" : code;
    head.append(el("span", "en-code", label));
    box.classList.add(code === "ENTER" ? (side > 0 ? "enter-call" : "enter-put") : code === "GET READY" ? "ready" : "idle");
    if (best && code !== "NO TRADE") {
      const tag = best.x.tag;
      const passed = tag.startsWith("PASSED");
      box.append(el("p", `en-tag ${passed ? "up" : tag === "FAILED THE TEST" ? "down" : "dim"}`, `${tag}${passed ? ": a small sample still, so size the trade small" : ": treat this as a guess"}`));
    }
    const steps = el("ol", "en-steps");
    for (const sd of [1, -1]) {
      const x = L.sides[sd], li = el("li", x.model && x.now - x.model.base >= 0.1 ? "ok" : "");
      const word = sd > 0 ? "CALLS" : "PUTS";
      if (!x.model) { li.append(el("b", "", word), el("span", "", "too little history to learn from")); steps.append(li); continue; }
      const proofTxt = !x.pr ? "no test possible yet"
        : `test on history it never saw (${E.keyText(x.pr.from).slice(5, 10)} – ${E.keyText(x.pr.to).slice(5, 10)}): ${x.pr.picks.length ? `its ${x.pr.picks.length} picks won ${x.pr.wins} (${pctW(x.prate)})` : "it picked nothing"} vs ${pctW(x.arate)} for any moment → ${x.tag}`;
      li.append(el("b", "", word), el("span", "", `${pctW(x.now)} chance now vs ${pctW(x.model.base)} for any moment · ${proofTxt}`));
      steps.append(li);
    }
    box.append(steps);
    const lead = L.sides[side ?? 1];
    const drv = W.drivers(lead?.model, 6);
    if (drv.length) {
      const d = el("div", "en-drivers");
      d.append(el("span", "k", `WHAT THE ${side < 0 ? "PUT" : "CALL"} WINNERS FAVOURED (↑ more often before a win, ↓ less)`));
      for (const x of drv) {
        const chip = el("span", `en-drv ${x.lift > 0 ? "up" : "down"}`, `${x.lift > 0 ? "↑" : "↓"} ${tfW(x.tf)} ${KEYNAME[x.k]} ${STATEW[x.s]}`);
        chip.title = `${x.n} moments with ${tfW(x.tf)} ${KEYNAME[x.k]} ${STATEW[x.s]}: ${pctW(x.rate)} won, vs ${pctW(lead.model.base)} for any moment`;
        d.append(chip);
      }
      box.append(d);
    }
    // its picks on the history it never saw, played out with your exits
    const S = s[mode.tf], tradesW = [];
    for (const sd of [1, -1]) {
      for (const c of L.sides[sd].pr?.picks || []) {
        const r = W.simulate(S, c.i, sd, { target: cfg.useTarget ? w.target : null, stop: cfg.useStop ? w.stop : null, dte: w.dte, days: mode.days, sigma: c.sigma });
        if (!r) continue;
        tradesW.push({ i: c.i, j: r.at, side: sd, entry: S.bars[c.i].c, exit: S.bars[r.at].c, good: r.exitGain > 0, gain: r.exitGain, how: r.how, d: c.d,
                       label: `${r.exitGain >= 0 ? "+" : "−"}${Math.abs(Math.round(100 * r.exitGain))}%` });
      }
    }
    tradesW.sort((p, q) => p.i - q.i);
    if (tradesW.length) {
      const wins = tradesW.filter((t) => t.good).length, avg = tradesW.reduce((x, t) => x + t.gain, 0) / tradesW.length;
      box.append(el("p", "", `Its ${tradesW.length} picks on history it never saw, played out with ${cfg.useTarget ? `take-profit +${pctW(w.target)}` : "no take-profit"} and ${cfg.useStop && w.stop != null ? `stop −${pctW(w.stop)}` : "no stop"}: ${wins} ended up, average ${avg >= 0 ? "+" : "−"}${Math.abs(Math.round(100 * avg))}% on the option.`));
      const det = el("details", "en-trades");
      det.open = !!cfg.open.winners;
      det.addEventListener("toggle", () => { cfg.open.winners = det.open; save(); });
      det.append(el("summary", "", `ITS PICKS (${tradesW.length})`));
      const ul = el("ol", "en-list");
      for (const t of [...tradesW].reverse()) {
        const li = el("li", t.good ? "up" : "down");
        li.append(el("span", "", when(t.d)), el("b", "", t.side > 0 ? "CALLS" : "PUTS"), el("span", "", `${t.entry.toFixed(2)} → ${t.exit.toFixed(2)}`),
          el("span", "", HOW[t.how]), el("b", "", t.label));
        li.title = "click to see it on the chart";
        li.addEventListener("click", () => focusTrade("winners", t));
        ul.append(li);
      }
      det.append(ul);
      box.append(det);
    }
    box.append(chartBlock("winners", S, tradesW, "its picks on history it never saw"));
    return box;
  }
  const nowKey = () => { const c = app.clock(); return E.keyOf(c.day, Math.min(Math.max(c.minute, 0), 1439)); };
  const ser = (sym) => Object.fromEntries(E.TFS.map((tf) => [tf, data.get(`${sym}|${tf}`)?.series]).filter(([, s]) => s));

  async function refresh() {
    const syms = app.symbols();
    if (!cfg.sym || !syms.includes(cfg.sym)) cfg.sym = syms[0] || null;
    if (!cfg.sym || busy || !(app.visible() || cfg.alerts)) return render();
    busy = true;
    const now = Date.now();
    await Promise.all(E.TFS.map(async (tf) => {
      const k = `${cfg.sym}|${tf}`, d = data.get(k);
      if (d && now - d.at < (tf === "1d" || tf === "1w" ? 600000 : 30000)) return;
      try {
        const r = await api(`/api/bars/${encodeURIComponent(cfg.sym)}?tf=${tf}`);
        data.set(k, { series: E.series(r.bars, tf), at: Date.now() });
      } catch (e) { data.set(k, { ...(d || {}), at: Date.now(), err: e.message }); }
    }));
    busy = false;
    alertOnEntries();
    render();
  }

  // A pop-up (and a browser notification, if allowed) the first time a set says ENTER.
  function alertOnEntries() {
    const s = ser(cfg.sym);
    const L = fromWinners(s);
    if (L && L.best) {
      const k = `${cfg.sym}|winners`, was = lastCode.get(k), now = `${L.code}|${L.best.sd}`;
      lastCode.set(k, now);
      if (cfg.alerts && L.code === "ENTER" && was != null && was !== now) {
        app.toast(`${cfg.sym} ${L.best.sd > 0 ? "CALLS" : "PUTS"} · FROM WINNERS`, `${pctW(L.best.x.now)} chance of +${pctW(L.w.target)} vs ${pctW(L.best.x.model.base)} for any moment · ${L.best.x.tag.toLowerCase()}`, L.best.sd > 0 ? "g" : "r");
      }
    }
    for (const trio of trios()) {
      const p = E.present(s, trio, nowKey(), cfg.strict), k = `${cfg.sym}|${trio.id}`, was = lastCode.get(k);
      lastCode.set(k, `${p.code}|${p.at || ""}`);
      if (!cfg.alerts || p.code !== "ENTER" || was == null || was === `${p.code}|${p.at || ""}`) continue;
      app.toast(`${cfg.sym} ${p.side > 0 ? "CALLS" : "PUTS"} · ${trio.name}`, p.text, p.side > 0 ? "g" : "r");
    }
  }

  // ------------------------------------------------------------------ one timeframe set
  function card(trio, s, rules) {
    const box = el("section", "en-card");
    const p = E.present(s, trio, nowKey(), cfg.strict);
    const trades = E.backtest(s, trio, { target: rules.target, stop: rules.stop, delta: cfg.delta, strict: cfg.strict, useTarget: cfg.useTarget, useStop: cfg.useStop });
    const st = E.stats(trades);
    const code = p.code === "ENTER" ? (p.side > 0 ? "ENTER CALLS" : "ENTER PUTS") : p.code;
    box.classList.add(p.code === "ENTER" ? (p.side > 0 ? "enter-call" : "enter-put") : p.code === "GET READY" ? "ready" : "idle");
    const head = el("div", "en-head");
    const name = el("b", "", trio.name);
    head.append(name, el("span", "en-tfs", `${E.tfName(trio.dir)} → ${E.tfName(trio.setup)} → ${E.tfName(trio.trig)}${trio.days ? ` · holds up to ${trio.days} days` : " · day trade"}`),
      el("span", "en-code", code));
    box.append(head);
    if (trio.id === "custom") box.append(customPicker());
    if (p.code === "LOADING") { box.append(el("p", "hint", "Loading bars…")); return box; }
    // now: the three steps
    const steps = el("ol", "en-steps");
    const step = (ok, label, text) => { const li = el("li", ok ? "ok" : ok === false ? "no" : ""); li.append(el("b", "", label), el("span", "", text)); steps.append(li); };
    step(!!p.dir?.side, `1 DIRECTION · ${E.tfName(trio.dir)}`, p.dir ? (p.dir.side ? `${p.dir.side > 0 ? "CALLS" : "PUTS"}: ${p.dir.text}` : p.dir.text) : "—");
    step(p.setup ? p.setup.ok : null, `2 SETUP · ${E.tfName(trio.setup)}`, p.setup ? p.setup.text : "needs a direction first");
    step(p.code === "ENTER" ? true : p.setup?.ok ? false : null, `3 TRIGGER · ${E.tfName(trio.trig)}`,
      p.code === "ENTER" ? `fired ${when(p.at)} at ${p.price.toFixed(2)}` : p.setup?.ok ? p.text.replace(/^(CALLS|PUTS): /, "") : "needs the setup first");
    box.append(steps);
    // the replay
    const T = s[trio.trig];
    const span = T ? `${when(T.bars[30]?.d || T.bars[0].d)} – ${when(T.bars.at(-1).d)}` : "";
    const hist = el("div", "en-hist");
    if (!st.n) hist.append(el("p", "hint", `Replayed over ${span}: the rule never fired${cfg.strict ? " (strict)" : ""}.`));
    else {
      const coin = rules.stop / (rules.target + rules.stop);
      hist.append(el("p", "", `Replayed over ${span}: ${st.n} entr${st.n === 1 ? "y" : "ies"} (${st.calls} call${st.calls === 1 ? "" : "s"}, ${st.n - st.calls} put${st.n - st.calls === 1 ? "" : "s"}) · `
        + `${st.wins} won · ${st.targets} hit +$${rules.target}, ${st.stops} hit −$${rules.stop} · average ${money(st.avg)} a contract, ${money(st.total)} in all.`));
      const verdict = el("p", `en-verdict ${st.n < 10 ? "dim" : st.wins / st.n > coin + 0.08 && st.avg > 0 ? "up" : st.avg < 0 ? "down" : ""}`,
        `${Math.round((100 * st.wins) / st.n)}% won vs about ${Math.round(100 * coin)}% for a coin-flip entry · ${sampleWord(st.n)}`);
      hist.append(verdict);
      if (!trio.days) {
        const hours = el("div", "en-hours");
        for (let h = 9; h <= 15; h++) {
          const x = st.byHour[h], cell = el("span", "en-hour");
          cell.append(el("b", "", `${h}:00`), el("i", "", x ? `${x.wins}/${x.n}` : "—"));
          if (x) { cell.style.setProperty("--w", (x.wins / x.n).toFixed(2)); cell.classList.add(x.pnl > 0 ? "up" : x.pnl < 0 ? "down" : ""); cell.title = `${x.n} entries between ${h}:00 and ${h + 1}:00: ${x.wins} won, ${money(x.pnl)} in all`; }
          hours.append(cell);
        }
        hist.append(el("span", "k", "BY ENTRY HOUR (WON / ENTRIES)"), hours);
      }
      const det = el("details", "en-trades");
      det.open = !!cfg.open[trio.id];
      det.addEventListener("toggle", () => { cfg.open[trio.id] = det.open; save(); });
      det.append(el("summary", "", `EVERY ENTRY (${st.n})`));
      const ul = el("ol", "en-list");
      for (const x of [...trades].reverse()) {
        const li = el("li", x.pnl > 0 ? "up" : "down");
        li.append(el("span", "", when(x.at)), el("b", "", x.side > 0 ? "CALLS" : "PUTS"), el("span", "", `${x.entry.toFixed(2)} → ${x.exit.toFixed(2)}`),
          el("span", "", HOW[x.how]), el("b", "", money(x.pnl)));
        li.title = `${x.why}${x.against ? " (against the bias)" : ""} · click to see it on the chart`;
        li.addEventListener("click", () => focusTrade(trio.id, x));
        ul.append(li);
      }
      det.append(ul);
      hist.append(det);
    }
    box.append(hist);
    const per = cfg.delta * 100;
    box.append(chartBlock(trio.id, s[trio.trig], trades.map((x) => ({
      i: x.i, j: x.j, side: x.side, entry: x.entry, exit: x.exit, good: x.pnl > 0, label: money(x.pnl),
      tp: cfg.useTarget ? x.entry + x.side * rules.target / per : null, sl: cfg.useStop ? x.entry - x.side * rules.stop / per : null,
    }))));
    return box;
  }

  function customPicker() {
    const row = el("div", "en-custom");
    for (const [k, label] of [["dir", "DIRECTION"], ["setup", "SETUP"], ["trig", "TRIGGER"]]) {
      const sel = el("select");
      sel.setAttribute("aria-label", label);
      for (const tf of E.TFS) { const o = el("option", "", E.tfName(tf)); o.value = tf; o.selected = cfg.custom[k] === tf; sel.append(o); }
      sel.addEventListener("change", () => { cfg.custom[k] = sel.value; save(); render(); });
      const lab = el("label", "", label);
      lab.append(sel);
      row.append(lab);
    }
    const days = el("select");
    for (const [v, t] of [[0, "day trade"], [1, "1 day"], [3, "3 days"], [10, "10 days"]]) { const o = el("option", "", t); o.value = v; o.selected = +cfg.custom.days === v; days.append(o); }
    days.addEventListener("change", () => { cfg.custom.days = +days.value; save(); render(); });
    const lab = el("label", "", "HOLD");
    lab.append(days);
    row.append(lab);
    return row;
  }

  function render() {
    if (!app.visible()) return;
    const syms = app.symbols(), rules = app.rules();
    $("en-tickers").replaceChildren(...syms.map((sy) => {
      const b = el("button", "tg", sy);
      b.setAttribute("aria-pressed", sy === cfg.sym);
      b.addEventListener("click", () => { cfg.sym = sy; save(); render(); refresh(); });
      return b;
    }));
    for (const b of $("en-delta").querySelectorAll("button")) b.setAttribute("aria-pressed", +b.dataset.delta === cfg.delta);
    $("en-strict").setAttribute("aria-pressed", cfg.strict);
    $("en-alerts").setAttribute("aria-pressed", cfg.alerts);
    $("en-rules").textContent = `${cfg.useTarget ? `take-profit +$${rules.target}` : "no take-profit"} · ${cfg.useStop ? `stop −$${rules.stop}` : "no stop"} (your GO rules)`;
    $("en-tp").setAttribute("aria-pressed", cfg.useTarget);
    $("en-sl").setAttribute("aria-pressed", cfg.useStop);
    if (!cfg.sym) { $("en-cards").replaceChildren(el("p", "hint", "No tickers yet. Open a tab with a ticker, or add symbols to the home page's monitor.")); $("en-now").replaceChildren(); return; }
    const s = ser(cfg.sym);
    // the summary: the most actionable set right now
    const now = trios().map((t) => ({ t, p: E.present(s, t, nowKey(), cfg.strict) }));
    const rank = { ENTER: 0, "GET READY": 1, WAIT: 2, "NO TRADE": 3, LOADING: 4 };
    now.sort((a, b) => rank[a.p.code] - rank[b.p.code]);
    const L = fromWinners(s);
    if (L?.best && (L.code === "ENTER" || L.code === "GET READY")) {
      now.unshift({ t: { name: "FROM WINNERS" }, p: { code: L.code, side: L.best.sd,
        text: `${L.best.sd > 0 ? "CALLS" : "PUTS"} ${pctW(L.best.x.now)} chance of +${pctW(L.w.target)} vs ${pctW(L.best.x.model.base)} for any moment · ${L.best.x.tag.toLowerCase()}` } });
    }
    now.sort((a, b) => rank[a.p.code] - rank[b.p.code]);      // stable: the winners' verdict first among equals
    const top = now[0], banner = $("en-now");
    banner.className = `en-now ${top?.p.code === "ENTER" ? (top.p.side > 0 ? "enter-call" : "enter-put") : top?.p.code === "GET READY" ? "ready" : "idle"}`;
    banner.replaceChildren(
      el("b", "", !top || top.p.code === "LOADING" ? "LOADING…" : top.p.code === "ENTER" ? `ENTER ${top.p.side > 0 ? "CALLS" : "PUTS"} · ${cfg.sym}` : top.p.code === "GET READY" ? `GET READY · ${cfg.sym}` : `NOTHING TO DO NOW · ${cfg.sym}`),
      el("span", "", top && top.p.code !== "LOADING" ? `${top.t.name}: ${top.p.text}` : ""));
    draws.length = 0;
    $("en-cards").replaceChildren(winnersCard(s), el("h3", "wn-h", "RULE-BASED SETS (VWAP + EMA 9 across three timeframes)"), ...trios().map((t) => card(t, s, rules)));
    for (const d of draws.splice(0)) d();
  }

  $("en-strict").addEventListener("click", () => { cfg.strict = !cfg.strict; save(); render(); });
  $("en-tp").addEventListener("click", () => { cfg.useTarget = !cfg.useTarget; save(); render(); });
  $("en-sl").addEventListener("click", () => { cfg.useStop = !cfg.useStop; save(); render(); });
  window.addEventListener("resize", () => { if (app.visible()) render(); });
  $("en-alerts").addEventListener("click", () => { cfg.alerts = !cfg.alerts; save(); render(); });
  for (const b of $("en-delta").querySelectorAll("button")) b.addEventListener("click", () => { cfg.delta = +b.dataset.delta; save(); render(); });
  return { refresh, render };
}
