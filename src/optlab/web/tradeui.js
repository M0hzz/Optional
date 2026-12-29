// The TRADING panel on the Omni-Console: Alpaca through optlab's server (broker.py). PAPER by default. Every order
// goes PREVIEW (all checks run on the server) → PLACE (only that previewed order, once). Nothing trades by itself.

import * as T from "./trade.js";

const el = (tag, cls = "", text = "") => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== "") e.textContent = text; return e; };
const usd = (v, d = 2) => (v == null ? "—" : `$${Number(v).toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d })}`);
const FIELDS = ["kind", "symbol", "side", "qty", "limit", "stop", "target"];

export function createTrade(app) {
  const { $, api, put } = app;
  let st = null, err = "", preview = null, signal = null, note = "", busy = false, timer = null;

  async function refresh() {
    try { st = await api("/api/trade"); err = ""; } catch (e) { err = e.message; }
    render();
  }
  async function act(fn) {
    if (busy) return;
    busy = true; render();
    try { await fn(); err = ""; } catch (e) { err = e.message; }
    busy = false;
    await refresh();
  }

  // ------------------------------------------------ the ticket
  function readForm() {
    const f = $("tr-form"), o = {};
    for (const k of FIELDS) o[k] = f.elements[k].value.trim();
    o.extended = f.elements.extended.checked;
    return o;
  }
  function fill({ order, signal: sig = null, note: n = "" }) {
    const f = $("tr-form");
    preview = null; signal = sig; note = n;
    if (order) {
      for (const k of FIELDS) f.elements[k].value = order[k] ?? "";
      f.elements.extended.checked = !!order.extended;
    }
    kindChanged();
    render();
  }
  function kindChanged() {
    const f = $("tr-form"), opt = f.elements.kind.value === "option";
    for (const k of ["stop", "target", "extended"]) f.elements[k].closest("label").hidden = opt || f.elements.side.value === "sell";
    f.elements.symbol.placeholder = opt ? "SPY261127C00500000" : "SPY";
  }
  function ticket(t) {
    app.showOmni();
    if (!$("tr-form")) return;
    fill(t);
    $("trade").scrollIntoView({ behavior: "smooth", block: "start" });
  }
  const held = (sym) => st?.positions?.find((p) => p.symbol === sym && p.kind === "stock")?.qty || 0;
  const fromAlert = (a) => ticket(T.fromAlert(a, { maxPerTrade: st?.settings?.max_per_trade ?? 1000, held: held(a.sym) }));
  const fromContract = (row) => ticket(T.fromContract(row));

  // ------------------------------------------------ rendering
  function render() {
    const box = $("tr-body");
    if (!box) return;
    const s = st?.settings, live = st?.mode === "live";
    const badge = $("tr-mode");
    badge.textContent = st ? (live ? "LIVE: REAL MONEY" : "PAPER") : "…";
    badge.className = `tag tr-mode ${live ? "live" : "paper"}`;

    const out = [];
    const bar = el("div", "tr-bar");
    if (s) {
      const on = el("button", "tg", s.enabled ? "TRADING ON" : "TRADING OFF");
      on.setAttribute("aria-pressed", s.enabled);
      on.title = "Off: optlab refuses every order. On: orders still need PREVIEW then PLACE.";
      on.addEventListener("click", () => act(() => put("/api/trade/settings", { settings: { enabled: !s.enabled } })));
      bar.append(on);
      if (s.halted) {
        const r = el("button", "btn", "RESUME"); r.addEventListener("click", () => act(() => put("/api/trade/resume", {})));
        bar.append(el("b", "tr-halt", "HALTED"), r);
      } else {
        const k = el("button", "btn tr-kill", "KILL SWITCH");
        k.title = "Cancel every open order and refuse new ones until RESUME";
        k.addEventListener("click", () => { if (confirm("Cancel ALL open orders and halt trading?")) act(() => put("/api/trade/kill", {})); });
        bar.append(k);
      }
    }
    const a = st?.account;
    if (a) bar.append(el("span", "tr-acct", `cash ${usd(a.cash)} · equity ${usd(a.equity)} · buying power ${usd(a.buying_power)}` +
      (a.equity != null && a.last_equity != null ? ` · today ${a.equity - a.last_equity >= 0 ? "+" : "−"}${usd(Math.abs(a.equity - a.last_equity))}` : "") +
      ` · options level ${a.options_level ?? "—"} · ${st.today ?? 0} order${st.today === 1 ? "" : "s"} today`));
    out.push(bar);
    if (st?.problem) out.push(el("p", "tr-err", st.problem));
    if (err) out.push(el("p", "tr-err", err));

    if (s) {
      const lim = el("form", "tr-limits");
      lim.append(el("span", "k", "LIMITS"));
      for (const [k, label, pre] of [["max_per_trade", "PER TRADE", "$"], ["max_orders_day", "ORDERS A DAY", ""], ["daily_loss_stop", "DAILY LOSS STOP", "$"]]) {
        const l = el("label", "", `${label} ${pre}`); const i = el("input"); i.type = "number"; i.min = "1"; i.name = k; i.value = s[k];
        l.append(i); lim.append(l);
      }
      const sv = el("button", "btn", "SAVE"); sv.type = "submit"; lim.append(sv);
      lim.addEventListener("submit", (e) => {
        e.preventDefault();
        const ch = {}; for (const k of ["max_per_trade", "max_orders_day", "daily_loss_stop"]) ch[k] = Number(lim.elements[k].value);
        act(() => put("/api/trade/settings", { settings: ch }));
      });
      out.push(lim);
    }

    // preview result
    const pv = $("tr-preview");
    pv.replaceChildren();
    if (note) pv.append(el("p", "hint", note));
    if (preview) {
      const o = preview.order;
      pv.append(el("p", "tr-what", `${o.side.toUpperCase()} ${o.qty} ${o.symbol} limit ${usd(o.limit, o.limit < 1 ? 4 : 2)}` +
        (o.stop != null ? ` · stop ${usd(o.stop)} · target ${usd(o.target)}` : "") + ` · ${o.side === "buy" ? "cost" : "about"} ${usd(preview.cost)} · ${preview.mode.toUpperCase()}`));
      for (const p of preview.problems) pv.append(el("p", "tr-err", `✗ ${p}`));
      for (const w of preview.warnings) pv.append(el("p", "tr-warn", `! ${w}`));
      if (preview.placed) pv.append(el("p", "tr-ok", `✓ Sent to Alpaca: ${preview.alpaca?.status || "accepted"}.`));
      else if (preview.ok && preview.preview_id) {
        const go = el("button", `btn go${preview.mode === "live" ? " tr-live" : ""}`, `PLACE ON ${preview.mode.toUpperCase()}`);
        go.disabled = busy;
        go.addEventListener("click", () => {
          if (preview.mode === "live" && !confirm("This is your LIVE account: real money. Place it?")) return;
          const id = preview.preview_id;
          preview = { ...preview, preview_id: null };
          act(async () => { const r = await put("/api/trade/place", { preview_id: id }); preview = r; note = ""; });
        });
        const no = el("button", "btn", "DISCARD"); no.addEventListener("click", () => { preview = null; render(); });
        pv.append(go, no, el("span", "hint", " A preview is good for 2 minutes, once."));
      }
    }

    // orders, positions, journal
    const lists = el("div", "tr-lists");
    const openBox = el("div"); openBox.append(el("h3", "", "OPEN ORDERS"));
    for (const o of st?.open || []) {
      const row = el("div", "tr-li", `${o.side} ${o.qty} ${o.symbol} @ ${o.limit} · ${o.status}${o.class !== "simple" ? ` · ${o.class}` : ""}`);
      const c = el("button", "btn sm", "CANCEL"); c.addEventListener("click", () => act(() => put(`/api/trade/cancel/${o.id}`, {})));
      row.append(" ", c); openBox.append(row);
    }
    if (!st?.open?.length) openBox.append(el("p", "hint", "None."));
    const posBox = el("div"); posBox.append(el("h3", "", "POSITIONS"));
    for (const p of st?.positions || []) {
      const row = el("div", `tr-li ${p.pl > 0 ? "up" : p.pl < 0 ? "dn" : ""}`, `${p.qty} ${p.symbol} · avg ${usd(p.avg)} · now ${usd(p.price)} · ${p.pl >= 0 ? "+" : "−"}${usd(Math.abs(p.pl ?? 0))}`);
      if (p.qty > 0) { const b = el("button", "btn sm", "SELL TICKET"); b.addEventListener("click", () => fill(T.fromPosition(p))); row.append(" ", b); }
      posBox.append(row);
    }
    if (!st?.positions?.length) posBox.append(el("p", "hint", "None."));
    const jBox = el("div"); jBox.append(el("h3", "", "JOURNAL"));
    for (const j of (st?.journal || []).slice(0, 10)) {
      const o = j.order, t = new Date(j.t * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
      jBox.append(el("div", `tr-li tr-j-${j.event}`, `${t} ${j.event.toUpperCase()}${j.mode ? ` ${j.mode}` : ""}` +
        (o ? ` · ${o.side} ${o.qty} ${o.symbol} @ ${o.limit}` : "") + (j.signal ? ` · from ${j.signal.sym} ${j.signal.tf} ${j.signal.word || ""} (${j.signal.tier})` : "") +
        (j.problems ? ` · ${j.problems.join(" ")}` : "") + (j.error ? ` · ${j.error}` : "")));
    }
    if (!st?.journal?.length) jBox.append(el("p", "hint", "Nothing yet."));
    lists.append(openBox, posBox, jBox);
    out.push(lists);
    box.replaceChildren(...out);
    const pb = $("tr-form").querySelector("[type=submit]");
    pb.disabled = busy || !st || !!(st.problem && !st.account);
  }

  function init() {
    const f = $("tr-form");
    if (!f) return;
    f.elements.kind.addEventListener("change", kindChanged);
    f.elements.side.addEventListener("change", kindChanged);
    f.addEventListener("input", () => { if (preview && !preview.placed) { preview = null; render(); } });
    f.addEventListener("submit", (e) => {
      e.preventDefault();
      act(async () => { preview = await put("/api/trade/preview", { order: readForm(), signal }); });
    });
    kindChanged();
    refresh();
    timer = setInterval(() => { if (app.onOmni() && !busy && !document.hidden) refresh(); }, 15000);
  }
  init();
  return { refresh, ticket, fromAlert, fromContract, stop: () => clearInterval(timer) };
}
