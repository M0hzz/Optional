// The TRADER: an overlay on every tab, Alpaca through optlab's server (broker.py). PAPER by default. Every order goes
// PREVIEW (all checks run on the server) → PLACE (only that previewed order, once). Nothing trades by itself.
// Collapsed it's a bar with your open positions; FOLLOW picks up the ticker you're looking at (app calls focus()).

import * as T from "./trade.js";

const el = (tag, cls = "", text = "") => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== "") e.textContent = text; return e; };
const usd = (v, d = 2) => (v == null ? "—" : `$${Number(v).toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d })}`);
const FIELDS = ["kind", "symbol", "side", "qty", "limit", "stop", "target"];

export function createTrade(app) {
  const { $, api, put } = app;
  let st = null, err = "", preview = null, signal = null, note = "", busy = false, timer = null;
  // Order assist: live prices for the ticket's symbol; `auto` = the fields it may (re)fill. Typing in a field takes it over.
  let aid = null, auto = new Set(), risk = "normal", optAt = "mid", spend = null, seq = 0;
  // The contract picker (OPTION with a plain ticker): {root, price, exps, date, call, rows, strike, err, loading}.
  let pk = null, pseq = 0;
  // The overlay: open or collapsed, following or not (saved); the ticker on screen and one waiting to be switched to.
  const UI_KEY = "optlab-trader-v1";
  let ui = { open: false, follow: true };
  try { ui = { ...ui, ...JSON.parse(localStorage.getItem(UI_KEY) || "{}") }; } catch { /* defaults */ }
  const saveUi = () => { try { localStorage.setItem(UI_KEY, JSON.stringify(ui)); } catch { /* private window */ } };
  let looking = null, offer = null;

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
      auto = new Set(order.limit ? [] : ["limit", "qty", "stop", "target"]);
    }
    kindChanged();
    render();
    if (order) lookup();
  }

  // ------------------------------------------------ order assist
  const posQty = (sym) => st?.positions?.find((p) => p.symbol === sym)?.qty || 0;
  const spendNow = () => spend ?? st?.settings?.max_per_trade ?? 1000;
  async function lookup() {
    const f = $("tr-form"), sym = f.elements.symbol.value.trim().toUpperCase().replace(/\s+/g, ""), my = ++seq;
    if (!sym) { aid = null; renderAssist(); return; }
    const occ = T.parseOcc(sym);
    if (occ && f.elements.kind.value !== "option") { f.elements.kind.value = "option"; kindChanged(); }
    if (!occ && f.elements.kind.value === "option") {                 // a ticker: pick its contract
      aid = null;
      if (/^[A-Z.]{1,8}$/.test(sym)) loadPicker(sym);
      else { pk = { err: `${sym} isn't a ticker or a contract.` }; renderAssist(); }
      return;
    }
    if (occ && pk?.root !== occ.root) loadPicker(occ.root, { date: occ.date, call: occ.call, strike: occ.strike, keep: true });
    aid = { sym, loading: true }; renderAssist();
    const next = { sym };
    try {
      if (occ) {
        const d = await api(`/api/chain/${encodeURIComponent(occ.root)}/${occ.date}`);
        next.row = (d[occ.call ? "calls" : "puts"] || []).find((r) => String(r.occ).replace(/\s+/g, "") === sym);
        next.under = d.price;
        if (!next.row) next.err = `No quote for that contract (${occ.root} ${occ.date} ${occ.strike} ${occ.call ? "call" : "put"}): check the strike and date.`;
      } else {
        const [q, b] = await Promise.all([api(`/api/quotes?symbols=${encodeURIComponent(sym)}`), api(`/api/bars/${encodeURIComponent(sym)}?tf=1d`).catch(() => null)]);
        next.price = q.quotes?.[sym]?.price ?? null;
        next.atr = b?.levels?.atr ?? null;
        if (next.price == null) next.err = `No live price for ${sym}.`;
      }
    } catch (e) { next.err = occ ? `No live option quote: ${e.message}` : e.message; }
    if (my !== seq) return;
    aid = next;
    apply();
  }
  // ------------------------------------------------ the contract picker
  async function loadPicker(root, want = {}) {
    const my = ++pseq;
    pk = { root, loading: true, call: want.call ?? pk?.call ?? true }; renderAssist();
    try {
      const s = await api(`/api/chain/${encodeURIComponent(root)}`);
      if (my !== pseq) return;
      const exps = (s.expirations || []).filter((e) => e.dte >= 0);
      if (!exps.length) throw new Error(`No option expirations for ${root}.`);
      const date = exps.some((e) => e.date === want.date) ? want.date : (exps.find((e) => e.dte >= 1) || exps[0]).date;
      pk = { root, price: s.price, exps, date, call: pk.call, rows: [], loading: true };
      await loadExp(want.strike, want.keep);
    } catch (e) {
      if (my !== pseq) return;
      pk = { root, err: `No option chain for ${root}: ${e.message} (option prices come from Tastytrade; when it's down there are none).` };
      renderAssist();
    }
  }
  async function loadExp(strike = null, keep = false) {
    const my = ++pseq, p = pk;
    p.loading = true; renderAssist();
    try {
      const d = await api(`/api/chain/${encodeURIComponent(p.root)}/${p.date}`);
      if (my !== pseq) return;
      p.price = d.price ?? p.price;
      p.all = d;
      p.loading = false;
      pickSide(strike, keep);
    } catch (e) {
      if (my !== pseq) return;
      pk = { ...p, loading: false, rows: [], err: `No quotes for ${p.root} ${p.date}: ${e.message}` };
      renderAssist();
    }
  }
  function pickSide(strike = null, keep = false) {
    const p = pk;
    p.rows = T.nearStrikes(p.all?.[p.call ? "calls" : "puts"] || [], p.price);
    p.err = p.rows.length ? null : `No ${p.call ? "calls" : "puts"} quoted on ${p.date}.`;
    const target = strike ?? p.strike ?? p.price;
    const row = p.rows.reduce((b, r) => (b == null || Math.abs(r.strike - target) < Math.abs(b.strike - target) ? r : b), null);
    if (row) choose(row, keep); else renderAssist();
  }
  function choose(row, keep = false) {
    const E = $("tr-form").elements, occ = String(row.occ).replace(/\s+/g, "");
    pk.strike = row.strike;
    E.symbol.value = occ;
    if (!keep) { auto.add("limit"); auto.add("qty"); }
    aid = { sym: occ, row, under: pk.price };
    apply();
  }

  function apply() {
    const f = $("tr-form"), E = f.elements, opt = E.kind.value === "option", sell = E.side.value === "sell";
    const set = (k, v) => { if (v != null && (auto.has(k) || E[k].value === "")) E[k].value = v; };
    if (aid && !aid.err) set("limit", opt ? T.optionPrice(aid.row, optAt) : aid.price);
    else if (aid?.err && auto.has("limit")) E.limit.value = "";          // never leave another symbol's price behind
    const lim = Number(E.limit.value);
    if (sell) set("qty", posQty(E.symbol.value.trim().toUpperCase()) || null);
    else if (lim > 0) set("qty", T.sizeFor(spendNow(), lim, opt ? "option" : "stock"));
    if (!opt && !sell && lim > 0) {
      const br = risk === "off" ? { stop: "", target: "" } : T.bracket(lim, aid?.atr, risk);
      if (br) { set("stop", br.stop); set("target", br.target); }
    }
    if (preview && !preview.placed) preview = null;
    renderAssist(); render();
  }
  const chip = (label, on, title, fn) => {
    const b = el("button", "tg", label); b.type = "button"; b.setAttribute("aria-pressed", !!on); if (title) b.title = title;
    b.addEventListener("click", fn); return b;
  };
  function renderAssist() {
    const box = $("tr-assist");
    if (!box) return;
    const E = $("tr-form").elements, opt = E.kind.value === "option", sell = E.side.value === "sell";
    const out = [el("span", "k", "ASSIST")];
    if (opt && pk) {
      const pick = el("span", "tr-pick");
      if (pk.root) pick.append(el("b", "", `${pk.root}${pk.price ? ` ${usd(pk.price)}` : ""}`));
      if (pk.exps) {
        const ex = el("select"); ex.title = "Expiration";
        for (const e of pk.exps.slice(0, 40)) { const o = el("option", "", `${e.date} (${e.dte}d)`); o.value = e.date; o.selected = e.date === pk.date; ex.append(o); }
        ex.addEventListener("change", () => { pk.date = ex.value; loadExp(pk.strike); });
        const cp = el("span", "toggles");
        for (const [c, t] of [[true, "CALL"], [false, "PUT"]]) cp.append(chip(t, pk.call === c, t === "CALL" ? "Bets on up" : "Bets on down", () => { pk.call = c; if (pk.all) pickSide(pk.strike); else loadExp(pk.strike); }));
        pick.append(ex, cp);
        if (pk.rows?.length) {
          const sk = el("select"); sk.title = "Strike (bid / ask for one contract)";
          for (const r of pk.rows) {
            const o = el("option", "", `${r.strike} · ${r.bid ?? "—"} / ${r.ask ?? "—"}${r.delta != null ? ` · Δ${Math.abs(r.delta).toFixed(2)}` : ""}`);
            o.value = r.occ; o.selected = r.strike === pk.strike; sk.append(o);
          }
          sk.addEventListener("change", () => choose(pk.rows.find((r) => r.occ === sk.value)));
          pick.append(sk);
        }
      }
      if (pk.loading) pick.append(el("span", "hint", "loading…"));
      out.push(pick);
      if (pk.err) { out.push(el("span", "tr-warn", pk.err)); box.replaceChildren(...out); return; }
    }
    if (!aid) { if (!(opt && pk)) out.push(el("span", "hint", opt ? "Type the ticker (SPY), then pick the expiration, CALL or PUT, and the strike." : "Type a symbol: the price, size, stop and target fill in.")); }
    else if (aid.loading) out.push(el("span", "hint", `Looking up ${aid.sym}…`));
    else if (aid.err) out.push(el("span", "tr-warn", aid.err));
    else if (opt) {
      const r = aid.row, spr = r.bid > 0 && r.ask > 0 ? ` (spread ${Math.round(100 * (r.ask - r.bid) / ((r.ask + r.bid) / 2))}%)` : "";
      out.push(el("span", "tr-aid", `bid ${r.bid ?? "—"} · ask ${r.ask ?? "—"}${spr}${aid.under ? ` · stock ${usd(aid.under)}` : ""}`));
      const g = el("span", "toggles"); g.append(el("span", "k", "PRICE"));
      for (const [k, t] of [["bid", "BID: cheapest, may not fill"], ["mid", "MID: the middle, often fills"], ["ask", "ASK: fills now, costs the spread"]])
        g.append(chip(k.toUpperCase(), optAt === k, t, () => { optAt = k; auto.add("limit"); auto.add("qty"); apply(); }));
      out.push(g);
    } else {
      out.push(el("span", "tr-aid", `${aid.sym} ${usd(aid.price)}${aid.atr ? ` · daily ATR ${usd(aid.atr)}` : ""}`));
      out.push(chip("LAST PRICE", false, "Set the limit to the last price", () => { auto.add("limit"); apply(); }));
      if (!sell && aid.atr) {
        const g = el("span", "toggles"); g.append(el("span", "k", "STOP/TARGET"));
        for (const k of ["off", "tight", "normal", "wide"]) {
          const br = k === "off" ? null : T.bracket(Number(E.limit.value) || aid.price, aid.atr, k);
          g.append(chip(k.toUpperCase(), risk === k, br ? `Risk $${br.risk} a share for $${(2 * br.risk).toFixed(2)} (2:1)` : "No stop or target",
            () => { risk = k; auto.add("stop"); auto.add("target"); apply(); }));
        }
        out.push(g);
      }
    }
    if (!sell) {
      const l = el("label", "tr-spend", "SPEND $"); const i = el("input"); i.type = "number"; i.min = "1"; i.value = spendNow();
      i.title = "Quantity = as many as fit in this (your per-trade limit by default)";
      i.addEventListener("change", () => { spend = Number(i.value) || null; auto.add("qty"); apply(); });
      l.append(i); out.push(l);
    }
    if (aid && !aid.loading) out.push(chip("↻", false, "Fetch the price again", () => { auto.add("limit"); lookup(); }));
    box.replaceChildren(...out);
  }
  function kindChanged() {
    const f = $("tr-form"), opt = f.elements.kind.value === "option";
    for (const k of ["stop", "target", "extended"]) f.elements[k].closest("label").hidden = opt || f.elements.side.value === "sell";
    f.elements.symbol.placeholder = opt ? "SPY261127C00500000" : "SPY";
  }
  function ticket(t) {
    if (!$("tr-form")) return;
    offer = null;
    setOpen(true);
    fill(t);
  }

  // ------------------------------------------------ the overlay and follow
  function setOpen(open) {
    ui.open = open; saveUi();
    $("tr-panel").hidden = !open;
    $("trader").classList.toggle("open", open);
    $("tr-arrow").textContent = open ? "▼" : "▲";
    if (open) refresh();
  }
  const curSym = () => $("tr-form").elements.symbol.value;
  // Select a ticker in the ticket: same kind (an option opens its contract picker), a fresh lookup.
  function select(sym) {
    const E = $("tr-form").elements;
    offer = null; preview = null; signal = null; note = "";
    E.symbol.value = sym;
    if (E.side.value === "sell" && !posQty(sym)) { E.side.value = "buy"; kindChanged(); }
    if (E.kind.value === "stock") { E.stop.value = ""; E.target.value = ""; }
    auto = new Set(["limit", "qty", "stop", "target"]);
    lookup();
    render();
  }
  // The app says you're looking at `sym` (force: you clicked it, rather than a screen redrawing).
  function focus(sym, force = false) {
    sym = String(sym || "").trim().toUpperCase();
    if (!sym || (!force && sym === looking)) return;
    looking = sym;
    const typed = ["limit", "stop", "target"].some((k) => !auto.has(k) && $("tr-form").elements[k].value !== "");
    const act = T.followAction(sym, { follow: ui.follow, current: curSym(), pending: !!(preview && !preview.placed && preview.preview_id),
      editing: $("trader").contains(document.activeElement) && document.activeElement !== document.body, typed });
    if (act === "switch") select(sym);
    else { offer = act === "offer" ? sym : null; renderHead(); }
  }
  function renderHead() {
    const pl = T.positionsLine(st?.positions);
    const sum = $("tr-sum");
    sum.replaceChildren();
    if (st?.problem && !st.account) sum.append(el("span", "tr-warn", "not connected"));
    else {
      sum.append(el("span", "", pl.text));
      if (pl.n) sum.append(" ", el("b", pl.total > 0 ? "up" : pl.total < 0 ? "dn" : "", `${pl.total >= 0 ? "+" : "−"}${usd(Math.abs(pl.total))}`));
      for (const p of (st?.positions || []).filter((x) => x.qty).slice(0, 4)) {
        const c = el("button", `tr-chip ${p.pl > 0 ? "up" : p.pl < 0 ? "dn" : ""}`, `${T.rootOf(p.symbol)}${p.kind === "option" ? "◆" : ""} ${p.pl >= 0 ? "+" : "−"}${Math.abs(p.pl ?? 0).toFixed(0)}`);
        c.title = `${p.qty} ${p.symbol} · avg ${usd(p.avg)} · now ${usd(p.price)}: open it in the ticket`;
        c.addEventListener("click", (e) => { e.stopPropagation(); ticket(T.fromPosition(p)); });
        sum.append(c);
      }
      if (st?.settings?.halted) sum.append(el("b", "tr-halt", " HALTED"));
    }
    const fo = $("tr-follow");
    fo.replaceChildren();
    const sym = T.rootOf(curSym());
    if (sym) fo.append(el("span", "tr-on", sym));
    if (offer) {
      const b = el("button", "btn sm tr-offer", `SWITCH TO ${offer}`);
      b.title = ui.follow ? "You're in the middle of a ticket, so it waited" : "FOLLOW is off";
      b.addEventListener("click", () => { select(offer); setOpen(true); });
      fo.append(b);
    }
    const f = el("button", "tg", "FOLLOW");
    f.setAttribute("aria-pressed", ui.follow);
    f.title = "Pick up the ticker you're looking at (tab, timelapse, card). It never replaces a ticket you're in the middle of.";
    f.addEventListener("click", () => { ui.follow = !ui.follow; saveUi(); if (ui.follow && offer) select(offer); else renderHead(); });
    fo.append(f);
  }
  function renderPos() {
    const box = $("tr-pos");
    box.replaceChildren();
    const ps = st?.positions || [];
    if (!ps.length) return;
    const cur = T.rootOf(curSym());
    box.append(el("h3", "", "OPEN POSITIONS"));
    for (const p of ps) {
      const row = el("div", `tr-li tr-prow ${p.pl > 0 ? "up" : p.pl < 0 ? "dn" : ""}${T.rootOf(p.symbol) === cur ? " sel" : ""}`);
      const pct = p.avg ? ` (${((p.price / p.avg - 1) * 100).toFixed(1)}%)` : "";
      row.append(el("b", "", `${p.qty} ${p.symbol}`), ` · avg ${usd(p.avg)} · now ${usd(p.price)} · ${p.pl >= 0 ? "+" : "−"}${usd(Math.abs(p.pl ?? 0))}${pct}`);
      if (p.qty > 0) { const b = el("button", "btn sm", "SELL TICKET"); b.addEventListener("click", () => fill(T.fromPosition(p))); row.append(" ", b); }
      box.append(row);
    }
  }
  const held = (sym) => st?.positions?.find((p) => p.symbol === sym && p.kind === "stock")?.qty || 0;
  const fromAlert = (a) => ticket(T.fromAlert(a, { maxPerTrade: st?.settings?.max_per_trade ?? 1000, held: held(a.sym) }));
  const fromContract = (row) => ticket(T.fromContract(row));

  // ------------------------------------------------ rendering
  function render() {
    const box = $("tr-body");
    if (!box) return;
    renderHead();
    renderPos();
    if (box.contains(document.activeElement) && !busy) return;      // you're typing in the limits: don't redraw under you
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
    const jBox = el("div"); jBox.append(el("h3", "", "JOURNAL"));
    for (const j of (st?.journal || []).slice(0, 10)) {
      const o = j.order, t = new Date(j.t * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
      jBox.append(el("div", `tr-li tr-j-${j.event}`, `${t} ${j.event.toUpperCase()}${j.mode ? ` ${j.mode}` : ""}` +
        (o ? ` · ${o.side} ${o.qty} ${o.symbol} @ ${o.limit}` : "") + (j.signal ? ` · from ${j.signal.sym} ${j.signal.tf} ${j.signal.word || ""} (${j.signal.tier})` : "") +
        (j.problems ? ` · ${j.problems.join(" ")}` : "") + (j.error ? ` · ${j.error}` : "")));
    }
    if (!st?.journal?.length) jBox.append(el("p", "hint", "Nothing yet."));
    lists.append(openBox, jBox);
    out.push(lists);
    box.replaceChildren(...out);
    const pb = $("tr-form").querySelector("[type=submit]");
    pb.disabled = busy || !st || !!(st.problem && !st.account);
  }

  function init() {
    const f = $("tr-form");
    if (!f) return;
    const fresh = () => { auto = new Set(["limit", "qty", "stop", "target"]); signal = null; note = ""; lookup(); };
    f.elements.kind.addEventListener("change", () => {
      const occ = T.parseOcc(f.elements.symbol.value);
      if (f.elements.kind.value === "stock") { pk = null; if (occ) f.elements.symbol.value = occ.root; }
      kindChanged(); fresh();
    });
    f.elements.side.addEventListener("change", () => { kindChanged(); auto = new Set(["limit", "qty", "stop", "target"]); apply(); });
    f.elements.symbol.addEventListener("change", fresh);
    f.addEventListener("input", (e) => {
      const k = e.target.name;
      if (["limit", "qty", "stop", "target"].includes(k)) {
        auto.delete(k);                                    // yours now
        if (k === "limit") apply();                        // size, stop and target follow your limit
      }
      if (preview && !preview.placed) { preview = null; render(); }
    });
    f.addEventListener("submit", (e) => {
      e.preventDefault();
      act(async () => { preview = await put("/api/trade/preview", { order: readForm(), signal }); });
    });
    kindChanged();
    renderAssist();
    refresh();
    $("tr-toggle").addEventListener("click", () => setOpen(!ui.open));
    $("tr-head").addEventListener("click", (e) => { if (e.target === e.currentTarget || e.target.id === "tr-sum") setOpen(!ui.open); });
    setOpen(ui.open);
    // Positions are tracked on every tab: every 10 s (5 s while it's open), not while the page is hidden.
    let last = 0;
    timer = setInterval(() => {
      if (busy || document.hidden) return;
      if (Date.now() - last >= (ui.open ? 5000 : 10000)) { last = Date.now(); refresh(); }
    }, 1000);
  }
  init();
  return { refresh, ticket, fromAlert, fromContract, focus, stop: () => clearInterval(timer) };
}
