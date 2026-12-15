// The signal scorecard (SIGNALS → SCORES): every signal optlab makes, graded by the server (scores.py).
//
// Grading, the same for every signal: target one ATR in the signal's direction, stop one ATR against it, measured on
// the signal's own timeframe; watched on finer candles for 20 of the signal's candles; a candle that reaches both
// counts as the stop. The baseline to beat is random entries: the server grades 10 random entries on the same
// ticker and candles beside each signal (a little under 50% win, since a candle reaching both is a stop). UP FIRST shows how often price simply went up
// first at those same moments, so a signal that only "works" because the market rose stands out.
import * as B from "./board.js";
import * as ST from "./structure.js";

const LEVEL_LABEL = {
  support_test: "TESTING SUPPORT", resistance_test: "TESTING RESISTANCE", support_broke: "SUPPORT BROKE",
  resistance_broke: "RESISTANCE BROKE", support_bounce: "SUPPORT BOUNCE", resistance_failed: "FAILED BREAK UP",
  // good setups (setup.js): the same events once they pass the pickier rules, on rows of their own
  good_support_bounce: "GOOD · BOUNCE OFF SUPPORT", good_resistance_failed: "GOOD · FAILED BREAK UP",
  good_resistance_broke: "GOOD · BREAKOUT", good_support_broke: "GOOD · BREAKDOWN",
};
const TF_LABEL = { "1m": "1 MIN", "5m": "5 MIN", "15m": "15 MIN", "30m": "30 MIN", "1h": "HOUR", "1d": "DAY", "1w": "WEEK", all: "ALL" };
const TF_ORDER = ["all", "1m", "5m", "15m", "30m", "1h", "1d", "1w"];
export const MIN_N = 30;           // fewer decided signals than this: too few to tell anything
const OUTCOME = { target: "TARGET", stop: "STOP", timeout: "TIMED OUT", lost: "NO DATA" };

export const signalLabel = (key) => LEVEL_LABEL[key] || B.BOARD.find(([k]) => k === key)?.[1] || (B.RETIRED[key] ? `${B.RETIRED[key]} (retired colour)` : null) || structLabel(key) || key.toUpperCase();

// A structure behaviour's key: "st_failed_break_up" (its direction is part of what it is).
export const structKey = (kind, dir) => `st_${kind.replace(/-/g, "_")}_${dir > 0 ? "up" : "dn"}`;
export function structLabel(key) {
  const m = /^st_(.+)_(up|dn)$/.exec(key || "");
  return m ? `STRUCTURE · ${ST.word(m[1].replace(/_/g, "-"), m[2] === "up" ? 1 : -1)}` : null;
}

// Which way a level event points. Breaks, bounces and failed breaks have a direction; a test leans the way its
// odds lean (57% or more: the break; 43% or less: the hold), and "about even" makes no call (graded for the record,
// not scored).
export function levelDir(kind, chance) {
  const tone = { "support-broke": -1, "resistance-broke": 1, "support-bounce": 1, "resistance-failed": -1 }[kind];
  if (tone !== undefined) return tone;
  const brk = kind === "support-test" ? -1 : kind === "resistance-test" ? 1 : 0;
  if (!brk || chance == null) return 0;
  return chance >= 57 ? brk : chance <= 43 ? -brk : 0;
}

// A logged signal (signals.js) as the server takes it, or null when it can't be graded (no price or ATR).
export function scoreSignal(e, { price, atr, changePct = null, rvol = null, level = null, mood = null, setup = null } = {}) {
  if (!(price > 0) || !(atr > 0) || atr >= price) return null;
  if (e.key === "struct") {                     // a structure behaviour: its own direction, the place it happened at
    if (!e.to) return null;
    const context = { chg: changePct == null ? null : +changePct.toFixed(2), rvol: rvol == null ? null : +rvol.toFixed(2), place: e.place, vol: e.vol };
    if (mood) context.mood = mood;
    return { t: e.t, sym: e.sym, tf: e.tf, key: structKey(e.kind, e.to), word: e.word, dir: Math.sign(e.to), entry: +price.toFixed(4), atr: +atr.toFixed(4), context };
  }
  const isLevel = e.key === "level" || e.key === "good";
  const dir = e.key === "good" ? Math.sign(e.to || 0) : isLevel ? levelDir(e.kind, e.chance) : Math.sign(e.to || 0);
  if (!isLevel && !dir) return null;            // a square turning neutral says nothing to grade
  const round = (x, n = 2) => (x == null || !Number.isFinite(x) ? null : +x.toFixed(n));
  const context = { chg: round(changePct), rvol: round(rvol) };
  if (mood) context.mood = mood;
  if (setup || e.setup) context.setup = setup || e.setup;
  if (e.key === "good") context.level = e.level;
  else if (isLevel) Object.assign(context, { level: e.level, chance: e.chance, shared: e.shared || [], confirmed: !!e.confirmed });
  else {
    Object.assign(context, { row: e.row, s: round(e.s) });
    if (level) context.lv = { kind: level.event?.kind ?? null, at: round(level.event?.level), chance: level.odds?.chance ?? null,
                              htf: level.htf?.bias ?? null, ltf: level.ltf?.bias ?? null };
  }
  return { t: e.t, sym: e.sym, tf: e.tf, key: isLevel ? `${e.key === "good" ? "good_" : ""}${e.kind.replace("-", "_")}` : e.key,
           word: isLevel ? e.word : e.to > 0 ? "GREEN" : "RED", dir, entry: +price.toFixed(4), atr: +atr.toFixed(4), context };
}

// The server's summary rows with the verdict worked out: win % of the decided ones (target or stop), its 95% margin,
// and whether that beats a coin flip.
export function scoreRows(summary) {
  return (summary?.rows || []).map((r) => {
    const decided = r.target + r.stop;
    const win = decided ? r.target / decided : null;
    const margin = decided ? 1.96 * Math.sqrt(Math.max(win * (1 - win), 0.0625) / decided) : null;
    // the random entries graded beside these signals (scores.py CONTROLS each); a coin flip's 50% before they exist
    const rd = (r.random?.target ?? 0) + (r.random?.stop ?? 0);
    const rwin = rd ? r.random.target / rd : 0.5;
    const diff = win == null ? null : win - rwin;
    const dm = decided ? 1.96 * Math.sqrt(Math.max(win * (1 - win), 0.0625) / decided + (rd ? Math.max(rwin * (1 - rwin), 0.0625) / rd : 0)) : null;
    const vs = rd ? "random entries" : "a coin flip";
    let verdict = "too few to tell", tone = "few";
    if (decided >= MIN_N) {
      if (diff - dm > 0) [verdict, tone] = [`beats ${vs}`, "good"];
      else if (diff + dm < 0) [verdict, tone] = [`worse than ${vs}`, "bad"];
      else [verdict, tone] = [`no better than ${vs} so far`, "even"];
    }
    return { ...r, decided, win, margin, rwin, rdecided: rd, diff, dm, verdict, tone, upFirst: r.moved ? r.up_first / r.moved : null };
  }).sort((a, b) => signalLabel(a.key).localeCompare(signalLabel(b.key)) || TF_ORDER.indexOf(a.tf) - TF_ORDER.indexOf(b.tf));
}

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const pct = (x) => (x == null ? "–" : `${Math.round(x * 100)}%`);
const atrs = (x) => (x == null ? "–" : `${x >= 0 ? "+" : ""}${x.toFixed(2)}`);

// The options-pricing grades (voledge.py) with a verdict per group: how often the stock moved more than the options
// priced, against every reading together (the baseline: options are usually priced a little high, so "moved more"
// is usually under half). Cheap and priced-cheap groups should move more than the baseline; pricey and rich less.
export const EDGE_MIN = { ivrv: 30, earn: 20 };
export function edgeRows(rows, kind) {
  const all = rows.find((r) => r.word === "all") || { n: 0, more: 0 };
  const pAll = all.n ? all.more / all.n : null;
  return rows.map((r) => {
    const p = r.n ? r.more / r.n : null;
    const want = r.word === "cheap" ? 1 : r.word === "pricey" || r.word === "rich" ? -1 : 0;
    let verdict = r.word === "all" ? "the baseline" : "too few to tell", tone = r.word === "all" ? "even" : "few";
    if (r.word !== "all" && r.n >= EDGE_MIN[kind] && pAll != null) {
      const others = all.n - r.n, pO = others ? (all.more - r.more) / others : pAll;
      const m = 1.96 * Math.sqrt(Math.max(p * (1 - p), 0.0625) / r.n + (others ? Math.max(pO * (1 - pO), 0.0625) / others : 0));
      const diff = p - pO;
      if (!want) [verdict, tone] = ["—", "even"];
      else if (diff * want - m > 0) [verdict, tone] = ["the reading works", "good"];
      else if (diff * want + m < 0) [verdict, tone] = ["the reading is backwards", "bad"];
      else [verdict, tone] = ["no clear difference yet", "even"];
    }
    return { ...r, p, pAll, verdict, tone };
  });
}

export function createScores(app) {
  const { $, api } = app;
  let summary = null, error = null, busy = false;

  async function refresh() {
    if (busy) return;
    busy = true;
    try { summary = await api("/api/scores"); error = null; } catch (e) { error = e.message; } finally { busy = false; }
    render();
  }

  function render() {
    const box = $("sc-table"), recent = $("sc-recent");
    $("sc-error").hidden = !error;
    $("sc-error").textContent = error ? `Couldn't load the scores: ${error}` : "";
    if (!summary) return;
    $("sc-count").textContent = summary.total ? `${summary.total} SIGNALS SAVED` : "";
    $("sc-empty").hidden = !!summary.total;
    const all = scoreRows(summary), tfsOf = (k) => all.filter((r) => r.key === k && r.tf !== "all").length;
    const rows = all.filter((r) => r.tf !== "all" || tfsOf(r.key) > 1);     // ALL only when there's more than one
    const t = el("table", "sb sc-tab"), head = el("tr", "sb-head");
    for (const h of ["SIGNAL", "TIMEFRAME", "WIN %", "RANDOM", "VERDICT", "GRADED", "TARGET", "STOP", "TIMED OUT", "AVG R", "BEST / WORST", "UP FIRST", "OPEN"]) head.append(el("th", "", h));
    t.append(head);
    let last = null;
    for (const r of rows) {
      const tr = el("tr", `${r.key !== last ? "sb-first " : ""}${r.tf === "all" ? "sc-all" : ""}`);
      tr.append(el("th", "sc-sig", r.key !== last ? signalLabel(r.key) : ""), el("td", "sb-tf", TF_LABEL[r.tf] || r.tf));
      const w = el("td", `sc-win ${r.tone}`, r.decided >= MIN_N ? `${pct(r.win)} ±${Math.round(r.margin * 100)}` : r.decided ? `${pct(r.win)} (${r.decided})` : "–");
      w.title = `${r.target} reached the target first, ${r.stop} the stop, out of ${r.decided}`;
      const rnd = el("td", "sc-rnd", r.rdecided ? pct(r.rwin) : "–");
      rnd.title = r.rdecided ? `Random entries on the same tickers and candles, graded the same way: ${r.random.target} targets, ${r.random.stop} stops. Random wins a little under 50% because a candle that reaches both counts as the stop.` : "No random entries graded yet: compared with a coin flip's 50%";
      const v = el("td", `sc-verdict ${r.tone}`, r.decided >= MIN_N ? r.verdict : `too few to tell (${r.decided} of ${MIN_N})`);
      const bw = el("td", "", r.mfe == null ? "–" : `${atrs(r.mfe)} / ${atrs(r.mae)}`);
      bw.title = "Average best and worst move while it was open, in ATRs";
      const up = el("td", "", pct(r.upFirst));
      up.title = `At these moments price reached +1 ATR before -1 ATR ${r.up_first} times out of ${r.moved}, whatever the signal said`;
      const open = el("td", "", String(r.open));
      if (r.nocall) open.title = `${r.nocall} made no call (a test with about even odds): recorded, not scored`;
      tr.append(w, rnd, v, el("td", "", String(r.n)), el("td", "", String(r.target)), el("td", "", String(r.stop)),
        el("td", "", String(r.timeout)), el("td", "", atrs(r.avg_r)), bw, up, open);
      t.append(tr);
      last = r.key;
    }
    box.replaceChildren(rows.length ? t : "");

    const rt = el("table", "sb sb-log sc-recent"), rh = el("tr", "sb-head");
    for (const h of ["WHEN", "TICKER", "TIMEFRAME", "SIGNAL", "CALL", "PRICE", "ATR", "RESULT", "BEST / WORST"]) rh.append(el("th", "", h));
    rt.append(rh);
    for (const s of summary.recent || []) {
      const res = s.result, tr = el("tr");
      const when = new Date(s.t);
      tr.append(el("td", "", `${when.toLocaleDateString([], { month: "short", day: "numeric" })} ${when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`),
        el("td", "mon-sym", s.sym), el("td", "sb-tf", TF_LABEL[s.tf] || s.tf), el("td", "", `${signalLabel(s.key)}${s.key in LEVEL_LABEL ? "" : ` ${s.word}`}`),
        el("td", s.dir > 0 ? "up" : s.dir < 0 ? "down" : "", s.dir > 0 ? "▲ UP" : s.dir < 0 ? "▼ DOWN" : "◆ NO CALL"),
        el("td", "", s.entry.toFixed(2)), el("td", "", s.atr.toFixed(2)));
      const outcome = !res ? "open" : res.outcome ? OUTCOME[res.outcome] : `no call · went ${res.first}`;
      tr.append(el("td", `sc-out ${res?.outcome || "open"}`, res?.outcome === "timeout" ? `${outcome} ${atrs(res.r)}` : outcome),
        el("td", "", res?.mfe == null ? "–" : `${atrs(res.mfe)} / ${atrs(res.mae)}`));
      rt.append(tr);
    }
    recent.replaceChildren(summary.recent?.length ? rt : "");
    renderEdges(summary.edges);
  }

  function renderEdges(ed) {
    const box = $("sc-opt");
    if (!box || !ed) return;
    const WORD = { cheap: "CHEAP", normal: "NORMAL", pricey: "PRICEY", rich: "PRICED RICH", all: "ALL READINGS" };
    const table = (rows, kind, extra) => {
      const t = el("table", "sb sc-tab"), h = el("tr", "sb-head");
      for (const x of ["READING", "GRADED", "MOVED MORE THAN PRICED", "AVG MOVE ÷ PRICED", "VERDICT", "OPEN"]) h.append(el("th", "", x));
      t.append(h);
      for (const r of [...edgeRows(rows, kind), ...(extra ? [{ ...extra, word: "earnings", p: extra.n ? extra.more / extra.n : null, verdict: "kept apart", tone: "even" }] : [])]) {
        const tr = el("tr", r.word === "all" ? "sc-all" : "");
        tr.append(el("th", "sc-sig", r.word === "earnings" ? "EARNINGS WITHIN 5 SESSIONS" : kind === "earn" && r.word === "cheap" ? "PRICED CHEAP" : WORD[r.word]),
          el("td", "", String(r.n)), el("td", `sc-win ${r.tone}`, r.n ? `${pct(r.p)} (${r.more})` : "–"),
          el("td", "", r.ratio == null ? "–" : `${r.ratio.toFixed(2)}×`),
          el("td", `sc-verdict ${r.tone}`, r.verdict === "too few to tell" ? `too few to tell (${r.n} of ${EDGE_MIN[kind]})` : r.verdict),
          el("td", "", String(r.open)));
        t.append(tr);
      }
      return t;
    };
    box.replaceChildren(
      el("h3", "sc-sub", "IV AGAINST HOW MUCH THE STOCK MOVES · GRADED AFTER 5 SESSIONS"), table(ed.ivrv, "ivrv", ed.ivrv_earnings),
      el("h3", "sc-sub", "EARNINGS MOVE AGAINST PAST REPORTS · GRADED AFTER THE REPORT"), table(ed.earn, "earn"));
  }

  return { refresh, render };
}
