// The interactive price chart: candles, volume and the time-of-day RVOL in stacked panes that share one x axis.
//
//   wheel / pinch / + -   zoom around the cursor         drag      pan
//   hover / touch         crosshair with the bar's values double-click or RESET   back to the default view
//
// x is measured in "slots": one per day. Real days are 0 .. histLen-1; the simulated future continues from
// histLen-1 (today) as fractional slots, so a step 2.5 days ahead sits at histLen - 1 + 2.5.
// While both real and simulated days are in view, the simulated ones get at least 30% of the width, so a
// 5-day scenario stays readable next to years of history.
const SIM_SHARE = 0.3;

const C = {
  bg: "#050816", grid: "#151d40", axis: "#6f7ea8", text: "#dfe9ff",
  up: "#26d07c", down: "#ff4d6d", upSim: "rgba(38, 208, 124, 0.55)", downSim: "rgba(255, 77, 109, 0.55)",
  res: "#ff8a3d", sup: "#3db8ff", shared: "#ffd84a", day: "#c77dff", week: "#f2f4ff", strike: "#ffc531", be: "#eaf6ff",
  vwap: "#2ee6d6", ema9: "#ffe066", ema21: "#ff7ae6", sma50: "#9db4ff", sma200: "#c9cfdf",
  poc: "#ff9f1a", va: "rgba(91, 160, 255, 0.9)", svwap: "#3d8bff", svwap1: "rgba(255, 166, 61, 0.85)", svwapUp2: "rgba(255, 77, 109, 0.7)", svwapLo2: "rgba(38, 208, 124, 0.7)",
  story: "#7dff5a", roll: "#ffffff", band: "rgba(125, 255, 90, 0.10)",
  vol: "rgba(111, 126, 168, 0.55)", volSim: "rgba(125, 255, 90, 0.35)",
};
export const COLORS = C;
const FONT = "11px ui-monospace, Menlo, Consolas, monospace";

export class PriceChart {
  constructor(canvas, { onViewChange } = {}) {
    this.cv = canvas;
    this.g = canvas.getContext("2d");
    this.m = null;                    // the model (set by setModel)
    this.view = null;                 // {a, b}: the slots shown
    this.hover = null;                // {x, y} in CSS pixels
    this.onViewChange = onViewChange;
    this.pointers = new Map();
    this._wire();
  }

  // m: {bars, histLen, futureBars, closes, ind, overlays, osc, levels, strike, breakeven, band, story, roll,
  //     simBars, simVol, lever, markers, defaultBars, svwap}
  //   svwap: the regular-session VWAP and bands ({vwap, u1, l1, u2, l2, start} per bar, from board.js), or null
  //   vwapZones: {vwap, zones} from board.js computeBoard: the 20-bar moving VWAP and every supply / demand zone
  //     ({i, kind, top, bottom, brokeAt?, dropped?}), drawn from the bar that made it until it broke or was dropped
  //   frvp: the fixed-range volume profile of the last 100 bars (board.js volumeProfile), or null
  //   rvol: time-of-day cumulative RVOL per bar (board.js), for the lower pane when osc is "rvol"
  setModel(m, view) {
    const prevLast = this.m ? this.lastSlot() : null;
    this.m = m;
    if (view) this.view = { ...view };
    if (!this.view) this.resetView();
    else if (prevLast != null && this.lastSlot() !== prevLast && this.view.b >= prevLast - 0.5) {
      // the simulated days grew or shrank while you were looking at the right edge: follow them
      this.view = { a: this.view.a, b: this.lastSlot() + 0.8 };
      this.onViewChange?.(this.view);
    }
    this.draw();
  }

  lastSlot() { return this.m.histLen - 1 + Math.max(this.m.futureBars, 0); }

  defaultView() {
    const end = this.lastSlot() + 0.8, show = Math.min(this.m.defaultBars, this.m.histLen) + Math.max(this.m.futureBars, 0) + 1;
    return { a: end - show, b: end };
  }

  resetView() {
    this.view = this.defaultView();
    this.onViewChange?.(this.view);
  }

  zoom(f, atX = null) {
    const { a, b } = this.view, w = b - a;
    const anchor = atX == null ? (a + b) / 2 : this.invX(atX);
    const nw = Math.min(Math.max(w * f, 8), this.m.histLen + this.m.futureBars + 20);
    const k = (anchor - a) / w;
    this.view = { a: anchor - k * nw, b: anchor - k * nw + nw };
    this._clamp();
    this.onViewChange?.(this.view);
    this.draw();
  }

  pan(dSlots) {
    this.view = { a: this.view.a + dSlots, b: this.view.b + dSlots };
    this._clamp();
    this.onViewChange?.(this.view);
    this.draw();
  }

  _clamp() {
    const w = this.view.b - this.view.a, lo = -2, hi = this.lastSlot() + 3;
    if (this.view.a < lo) this.view = { a: lo, b: lo + w };
    if (this.view.b > hi) this.view = { a: hi - w, b: hi };
  }

  _wire() {
    const cv = this.cv;
    cv.addEventListener("wheel", (e) => {
      if (!this.m) return;
      e.preventDefault();
      const r = cv.getBoundingClientRect();
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) this.pan(e.deltaX / (this.L.x1 - this.L.x0) * (this.view.b - this.view.a));
      else this.zoom(Math.exp(e.deltaY * 0.0015), e.clientX - r.left);
    }, { passive: false });
    cv.addEventListener("pointerdown", (e) => {
      cv.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, moved: false });
    });
    cv.addEventListener("pointermove", (e) => {
      if (!this.m) return;
      const r = cv.getBoundingClientRect();
      const p = this.pointers.get(e.pointerId);
      if (p && this.pointers.size === 1 && (e.pointerType === "mouse" ? e.buttons & 1 : true)) {
        const dx = e.clientX - p.x;
        if (Math.abs(e.clientX - p.x0) > 4) p.moved = true;
        if (p.moved && dx) this.pan(this.invX(p.x - r.left) - this.invX(e.clientX - r.left));
        p.x = e.clientX; p.y = e.clientY;
      } else if (p && this.pointers.size === 2) {            // pinch
        const [q1, q2] = [...this.pointers.values()];
        const before = Math.abs(q1.x - q2.x);
        p.x = e.clientX; p.y = e.clientY;
        const after = Math.abs(q1.x - q2.x);
        if (before > 10 && after > 10) this.zoom(before / after, (q1.x + q2.x) / 2 - r.left);
      }
      this.hover = { x: e.clientX - r.left, y: e.clientY - r.top };
      this.draw();
    });
    const up = (e) => { this.pointers.delete(e.pointerId); if (e.pointerType !== "mouse") { this.hover = null; this.draw(); } };
    cv.addEventListener("pointerup", up);
    cv.addEventListener("pointercancel", up);
    cv.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") { this.hover = null; this.draw(); } });
    cv.addEventListener("dblclick", () => { if (this.m) { this.resetView(); this.draw(); } });
  }

  // ------------------------------------------------------------ drawing
  draw() {
    const m = this.m;
    if (!m) return;
    const cv = this.cv, dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
    if (!w || !h) return;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const g = this.g;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = C.bg;
    g.fillRect(0, 0, w, h);
    g.font = FONT;
    g.textBaseline = "alphabetic";

    const x0 = 8, x1 = w - 62, axisH = 18;
    const usable = h - axisH - 8;
    const volH = m.showVolume ? Math.round(usable * 0.14) : 0, oscH = m.osc === "rvol" ? Math.round(usable * 0.2) : 0, gap = 8;
    const priceH = usable - volH - oscH - gap * ((m.showVolume ? 1 : 0) + (oscH ? 1 : 0));
    const P = { top: 6, bot: 6 + priceH }, V = { top: P.bot + gap, bot: P.bot + gap + volH }, O = { top: (m.showVolume ? V.bot : P.bot) + gap, bot: (m.showVolume ? V.bot : P.bot) + gap + oscH };
    this.L = { x0, x1, P, V, O, w, h };
    const { a, b } = this.view;
    const hiIdx = m.histLen - 1;
    // piecewise x: real days on the left of `split`, simulated days on the right
    let split = x0 + (hiIdx - a) / (b - a) * (x1 - x0);
    const both = m.futureBars > 0 && a < hiIdx && b > hiIdx;
    if (both) split = Math.min(split, x1 - SIM_SHARE * (x1 - x0));
    const X = both
      ? (s) => (s <= hiIdx ? x0 + (s - a) / (hiIdx - a) * (split - x0) : split + (s - hiIdx) / (b - hiIdx) * (x1 - split))
      : (s) => x0 + (s - a) / (b - a) * (x1 - x0);
    this.X = X;
    this.invX = both
      ? (px) => (px <= split ? a + (px - x0) / (split - x0) * (hiIdx - a) : hiIdx + (px - split) / (x1 - split) * (b - hiIdx))
      : (px) => a + (px - x0) / (x1 - x0) * (b - a);
    const slotW = both ? (split - x0) / (hiIdx - a) : (x1 - x0) / (b - a);
    const simSlotW = both ? (x1 - split) / (b - hiIdx) : slotW;
    const visible = (s) => s >= a - 1 && s <= b + 1;
    const ia = Math.max(0, Math.floor(a)), ib = Math.min(m.histLen - 1, Math.ceil(b));

    // ---------------- y range of the price pane: what's on screen
    const vals = [];
    for (let i = ia; i <= ib; i++) vals.push(m.bars[i].h, m.bars[i].l);
    for (const sb of m.simBars) if (visible(sb.s)) vals.push(sb.h, sb.l);
    if (m.story) for (const p of m.story) if (visible(p.s)) vals.push(p.p);
    if (m.band) m.band.forEach((p) => { if (visible(p.s)) vals.push(p.lo, p.hi); });
    if (m.lever && visible(m.lever.s)) vals.push(m.lever.p);
    const overlays = this._overlays();
    for (const [series] of overlays) {
      for (let i = Math.max(ia, 0); i <= Math.min(Math.ceil(b), series.length - 1); i++) if (series[i] != null) vals.push(series[i]);
    }
    if (!vals.length) vals.push(m.bars[hiIdx].c);
    let lo = Math.min(...vals), hi = Math.max(...vals);
    const pad = (hi - lo) * 0.06 || hi * 0.01;
    lo -= pad; hi += pad;
    const Y = (v) => P.top + (P.bot - P.top) * (1 - (v - lo) / (hi - lo));
    const legendExtra = [];

    g.save();
    g.beginPath(); g.rect(x0, 0, x1 - x0, h); g.clip();
    // grid and the line between real and simulated
    g.strokeStyle = C.grid; g.lineWidth = 1;
    const ticks = niceTicks(lo, hi, 5);
    for (const t of ticks) { g.beginPath(); g.moveTo(x0, Y(t)); g.lineTo(x1, Y(t)); g.stroke(); }
    if (m.futureBars > 0 && visible(hiIdx)) {
      g.fillStyle = "rgba(125, 255, 90, 0.035)";
      g.fillRect(X(hiIdx), P.top, x1 - X(hiIdx), O.bot - P.top);
      g.strokeStyle = "rgba(125, 255, 90, 0.35)"; g.setLineDash([3, 4]);
      g.beginPath(); g.moveTo(X(hiIdx), P.top); g.lineTo(X(hiIdx), O.bot); g.stroke(); g.setLineDash([]);
      g.fillStyle = C.story; g.fillText("SIMULATION ▶", X(hiIdx) + 6, P.top + 12);
    }

    // levels
    for (const lv of m.levels) {
      if (lv.price < lo || lv.price > hi) continue;
      const color = lv.kind === "R" ? C.res : C.sup, shared = lv.shared?.length > 0;
      if (shared) {
        // a level other timeframes share: a gold glow behind the line, wider the more charts have it
        g.fillStyle = C.shared; g.globalAlpha = 0.1 + 0.05 * Math.min(3, lv.shared.length);
        const h = 3 + 2 * Math.min(3, lv.shared.length);
        g.fillRect(x0, Y(lv.price) - h / 2, x1 - x0, h);
        g.globalAlpha = 1;
      }
      g.strokeStyle = color; g.globalAlpha = lv.active || shared ? 0.95 : 0.45; g.lineWidth = lv.active ? 1.8 : shared ? 1.4 : 1;
      g.setLineDash(lv.active ? [] : [6, 5]);
      g.beginPath(); g.moveTo(x0, Y(lv.price)); g.lineTo(x1, Y(lv.price)); g.stroke();
      g.setLineDash([]); g.globalAlpha = 1;
    }
    // the daily and weekly levels (DAY LEVELS, WEEK LEVELS): long dashes across the whole chart, named at the left
    // in view: inside the price range and clear of the legend rows at the top; otherwise pinned to an edge (below)
    const inView = (lv) => lv.price >= lo && lv.price <= hi && Y(lv.price) > P.top + 30 && Y(lv.price) < P.bot - 4;
    this._llIn = inView;
    for (const lv of m.longLevels || []) {
      if (!inView(lv)) continue;
      const wk = lv.tf === "1w", y = Y(lv.price);
      g.strokeStyle = wk ? C.week : C.day; g.globalAlpha = 0.85; g.lineWidth = wk ? 2.2 : 1.6; g.setLineDash(wk ? [16, 5] : [10, 4]);
      g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke(); g.setLineDash([]); g.globalAlpha = 1;
      const t = `${lv.both ? "WEEK+DAY" : wk ? "WEEK" : "DAY"} ${lv.kind === "R" ? "RES" : "SUP"} ${fmt(lv.price)} ${lv.pct >= 0 ? "+" : "−"}${Math.abs(lv.pct).toFixed(1)}% · ${lv.between ? `${lv.between} in the way` : "clear path"}`;
      const ty = y - 5;
      g.fillStyle = "rgba(5, 8, 22, 0.75)"; g.fillRect(x0 + 4, ty - 10, g.measureText(t).width + 8, 13);
      g.fillStyle = wk ? C.week : C.day; g.fillText(t, x0 + 8, ty);
    }
    for (const [v, color, dash] of [[m.strike, C.strike, [2, 3]], [m.breakeven, C.be, [8, 4]]]) {
      if (v == null || v < lo || v > hi) continue;
      g.strokeStyle = color; g.globalAlpha = 0.7; g.setLineDash(dash); g.lineWidth = 1;
      g.beginPath(); g.moveTo(x0, Y(v)); g.lineTo(x1, Y(v)); g.stroke(); g.setLineDash([]); g.globalAlpha = 1;
    }

    // the band of 8 in 10 rolls
    if (m.band && m.band.length > 1) {
      g.fillStyle = C.band; g.beginPath();
      m.band.forEach((p, i) => (i ? g.lineTo(X(p.s), Y(p.hi)) : g.moveTo(X(p.s), Y(p.hi))));
      for (let i = m.band.length - 1; i >= 0; i--) g.lineTo(X(m.band[i].s), Y(m.band[i].lo));
      g.closePath(); g.fill();
    }
    // session VWAP bands, filled like the script: blue inside 1 sigma, red / green between 1 and 2 (each session apart)
    if (m.svwap) {
      const sv = m.svwap, s0 = Math.max(Math.floor(a), 0), s1 = Math.min(Math.ceil(b), sv.vwap.length - 1);
      const band = (top, bot, color) => {
        g.fillStyle = color;
        let i = s0;
        while (i <= s1) {
          while (i <= s1 && top[i] == null) i++;
          const st = i;
          while (i <= s1 && top[i] != null && (i === st || !sv.start[i])) i++;
          if (i - st < 2) continue;
          g.beginPath();
          for (let k = st; k < i; k++) (k === st ? g.moveTo(X(this._slot(k)), Y(top[k])) : g.lineTo(X(this._slot(k)), Y(top[k])));
          for (let k = i - 1; k >= st; k--) g.lineTo(X(this._slot(k)), Y(bot[k]));
          g.closePath(); g.fill();
        }
      };
      band(sv.u1, sv.l1, "rgba(61, 139, 255, 0.07)");
      band(sv.u2, sv.u1, "rgba(255, 77, 109, 0.06)");
      band(sv.l1, sv.l2, "rgba(38, 208, 124, 0.06)");
    }
    // supply (red) and demand (green) zones, each from its bar until it broke, was dropped or the last bar
    if (m.vwapZones) {
      const end = m.histLen - 1;
      g.save(); g.beginPath(); g.rect(x0, P.top, x1 - x0, P.bot - P.top); g.clip();
      for (const z of m.vwapZones.zones) {
        const last = Math.min(z.brokeAt ?? z.dropped ?? end, end);
        if (last < a - 1 || z.i > b + 1) continue;
        const xa = X(this._slot(z.i)), xb = X(this._slot(last)) + (last === end ? slotW / 2 : 0), yT = Y(z.top), yB = Y(z.bottom);
        const dem = z.kind === "demand", live = z.brokeAt == null && z.dropped == null;
        g.fillStyle = dem ? `rgba(38, 208, 124, ${live ? 0.16 : 0.07})` : `rgba(255, 77, 109, ${live ? 0.16 : 0.07})`;
        g.fillRect(xa, yT, Math.max(xb - xa, 2), yB - yT);
        g.strokeStyle = dem ? "rgba(38, 208, 124, 0.6)" : "rgba(255, 77, 109, 0.6)"; g.lineWidth = 1;
        g.setLineDash(live ? [] : [3, 3]); g.strokeRect(xa, yT, Math.max(xb - xa, 2), yB - yT); g.setLineDash([]);
      }
      g.restore();
      if (m.vwapZones.zones.length) legendExtra.push(["SUPPLY", "rgba(255, 77, 109, 0.9)"], ["DEMAND", "rgba(38, 208, 124, 0.9)"]);
    }
    // fixed-range volume profile: rows growing left from the right edge (down volume then up, the value area in blue),
    // with the POC and value-area lines from the profile's first bar
    if (m.frvp) {
      const p = m.frvp, maxW = (x1 - x0) * 0.22, big = Math.max(...p.total);
      for (let r = 0; r < p.total.length; r++) {
        if (!(p.total[r] > 0)) continue;
        const yT = Y(p.lo + (r + 1) * p.rowH), yB = Y(p.lo + r * p.rowH), wAll = Math.max(1, p.total[r] / big * maxW);
        const wDn = wAll * p.down[r] / p.total[r], inVA = r >= p.vaLowRow && r <= p.vaHighRow;
        g.fillStyle = inVA ? "rgba(61, 139, 255, 0.30)" : "rgba(255, 77, 109, 0.28)";
        g.fillRect(x1 - wAll, yT + 0.5, wDn, Math.max(yB - yT - 1, 1));
        g.fillStyle = inVA ? "rgba(61, 139, 255, 0.45)" : "rgba(38, 208, 124, 0.28)";
        g.fillRect(x1 - wAll + wDn, yT + 0.5, wAll - wDn, Math.max(yB - yT - 1, 1));
      }
      const xs = Math.max(x0, X(this._slot(p.start)));
      for (const [v, color, width, dash] of [[p.poc, C.poc, 2, []], [p.vah, C.va, 1, [5, 4]], [p.val, C.va, 1, [5, 4]]]) {
        g.strokeStyle = color; g.lineWidth = width; g.setLineDash(dash);
        g.beginPath(); g.moveTo(xs, Y(v)); g.lineTo(x1, Y(v)); g.stroke();
      }
      g.setLineDash([]);
    }
    // candles
    const bwHist = Math.max(1, Math.min(slotW * 0.68, 14)), bw = bwHist, bwSim = Math.max(1, Math.min(simSlotW * 0.68, 22));
    const candle = (s, o, hh, ll, c, sim) => {
      const upc = c >= o, col = sim ? (upc ? C.upSim : C.downSim) : (upc ? C.up : C.down);
      const x = X(s), bw = sim ? bwSim : bwHist;
      g.strokeStyle = col; g.fillStyle = col; g.lineWidth = 1;
      g.beginPath(); g.moveTo(Math.round(x) + 0.5, Y(hh)); g.lineTo(Math.round(x) + 0.5, Y(ll)); g.stroke();
      const yT = Y(Math.max(o, c)), yB = Y(Math.min(o, c));
      if (sim) { g.strokeRect(x - bw / 2, yT, bw, Math.max(yB - yT, 1)); }
      else g.fillRect(x - bw / 2, yT, bw, Math.max(yB - yT, 1));
    };
    for (let i = ia; i <= ib; i++) { const k = m.bars[i]; candle(i, k.o, k.h, k.l, k.c, false); }
    for (const sb of m.simBars) if (visible(sb.s)) candle(sb.s, sb.o, sb.h, sb.l, sb.c, true);

    // indicator lines
    for (const [series, color, width, , breaks] of overlays) {
      g.strokeStyle = color; g.lineWidth = width; g.beginPath();
      let on = false;
      const s0 = Math.max(Math.floor(a) - 1, 0), s1 = Math.min(Math.ceil(b) + 1, series.length - 1);
      for (let i = s0; i <= s1; i++) {
        const v = series[i];
        if (v == null) { on = false; continue; }
        if (breaks?.[i]) on = false;                                   // a new session: don't join it to the last
        const px = X(this._slot(i)), py = Y(v);
        if (on) g.lineTo(px, py); else { g.moveTo(px, py); on = true; }
      }
      g.stroke();
    }
    // the scenario's story and the roll being played
    const path = (pts, color, width, glow) => {
      if (!pts || pts.length < 2) return;
      g.strokeStyle = color; g.lineWidth = width; g.shadowColor = color; g.shadowBlur = glow;
      g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(X(p.s), Y(p.p)) : g.moveTo(X(p.s), Y(p.p)))); g.stroke();
      g.shadowBlur = 0;
    };
    path(m.story, C.story, m.roll ? 1.2 : 2, m.roll ? 0 : 8);
    path(m.roll, C.roll, 1.6, 6);
    for (const e of m.markers) {
      const s = this._slot(e.i), v = m.closes[e.i];
      if (!visible(s) || v == null) continue;
      const px = X(s), py = Y(v);
      g.fillStyle = e.dir > 0 ? C.up : e.dir < 0 ? C.down : C.strike;
      g.beginPath();
      if (e.dir >= 0) { g.moveTo(px, py - 16); g.lineTo(px - 6, py - 7); g.lineTo(px + 6, py - 7); }
      else { g.moveTo(px, py + 16); g.lineTo(px - 6, py + 7); g.lineTo(px + 6, py + 7); }
      g.closePath(); g.fill();
    }
    if (m.lever && visible(m.lever.s)) {
      g.fillStyle = C.text; g.shadowColor = C.text; g.shadowBlur = 12;
      g.beginPath(); g.arc(X(m.lever.s), Y(m.lever.p), 5, 0, Math.PI * 2); g.fill(); g.shadowBlur = 0;
    }

    // volume
    if (m.showVolume) {
      const vs = [];
      for (let i = ia; i <= ib; i++) vs.push(m.bars[i].v);
      for (const sv of m.simVol) if (visible(sv.s)) vs.push(sv.v);
      const vmax = Math.max(1, ...vs);
      const VY = (v) => V.bot - (V.bot - V.top) * (v / vmax);
      for (let i = ia; i <= ib; i++) {
        const k = m.bars[i];
        g.fillStyle = k.c >= k.o ? "rgba(38, 208, 124, 0.45)" : "rgba(255, 77, 109, 0.45)";
        g.fillRect(X(i) - bw / 2, VY(k.v), bw, V.bot - VY(k.v));
      }
      for (const sv of m.simVol) if (visible(sv.s)) { g.fillStyle = C.volSim; g.fillRect(X(sv.s) - bwSim / 2, VY(sv.v), bwSim, V.bot - VY(sv.v)); }
      if (m.avgVolume) {
        g.strokeStyle = "rgba(255, 197, 49, 0.6)"; g.setLineDash([4, 4]);
        g.beginPath(); g.moveTo(x0, VY(m.avgVolume)); g.lineTo(x1, VY(m.avgVolume)); g.stroke(); g.setLineDash([]);
      }
    }

    // oscillator
    if (m.osc === "rvol") {
      // time-of-day cumulative RVOL: a histogram coloured like the script, with its 0.8 / 1 / 1.5 / 2 lines
      const rv = m.rvol || [], s0 = Math.max(Math.floor(a) - 1, 0), s1 = Math.min(Math.ceil(b) + 1, rv.length - 1);
      let top = 2.5;
      for (let i = s0; i <= s1; i++) if (rv[i] != null) top = Math.max(top, rv[i] * 1.1);
      const OY = (v) => O.bot - (O.bot - O.top) * (v / top);
      for (const [v, c, dash] of [[0.8, "rgba(255,77,109,0.7)", [2, 3]], [1, C.axis, []], [1.5, "rgba(38,208,124,0.7)", [5, 4]], [2, "rgba(190,120,255,0.8)", [5, 4]]]) {
        g.strokeStyle = c; g.setLineDash(dash); g.beginPath(); g.moveTo(x0, OY(v)); g.lineTo(x1, OY(v)); g.stroke(); g.setLineDash([]);
      }
      for (let i = s0; i <= s1; i++) {
        const v = rv[i];
        if (v == null) continue;
        g.fillStyle = v >= 2 ? "rgba(190,120,255,0.85)" : v >= 1.5 ? "rgba(38,208,124,0.8)" : v < 0.8 ? "rgba(255,77,109,0.75)" : "rgba(61,139,255,0.75)";
        g.fillRect(X(this._slot(i)) - bw / 2, OY(v), bw, OY(0) - OY(v));
      }
      this.OY = OY; this.OTOP = top;
    }
    g.restore();

    // pane labels, right axis
    g.fillStyle = C.axis;
    for (const t of ticks) g.fillText(fmt(t), x1 + 6, Y(t) + 4);
    if (m.osc === "rvol") g.fillText(m.rvol ? "TIME-OF-DAY CUMULATIVE RVOL" : "RVOL: intraday timeframes only", x0 + 4, O.top + 12);
    if (m.osc === "rvol" && m.rvol && this.OY) for (const v of [1, 2]) g.fillText(`${v}×`, x1 + 6, this.OY(v) + 4);
    if (m.showVolume) g.fillText("VOLUME" + (m.avgVolume ? " · dashed: 20-bar average" : ""), x0 + 4, V.top + 12);
    // level tags on the axis
    for (const lv of m.levels) {
      if (lv.price < lo || lv.price > hi) continue;
      this._tag(g, x1, Y(lv.price), `${lv.shared?.length ? "★" : ""}${fmt(lv.price)}`, lv.kind === "R" ? C.res : C.sup, lv.active);
      if (lv.shared?.length) {
        // which other timeframes have it, just inside the price pane's right edge
        const t = `★ ALSO ${lv.shared.map((x) => x.toUpperCase()).join(" · ")}`;
        g.fillStyle = C.shared; g.fillText(t, x1 - g.measureText(t).width - 6, Y(lv.price) - 5);
      }
    }
    if (m.strike != null && m.strike > lo && m.strike < hi) this._tag(g, x1, Y(m.strike), `K ${fmt(m.strike)}`, C.strike, false);
    // long-term levels: a tag on the axis when in view; pinned to the top or bottom edge, with how far, when not
    const ll = m.longLevels || [];
    for (const lv of ll) if (this._llIn(lv)) this._tag(g, x1, Y(lv.price), `${lv.tf === "1w" ? "W" : "D"} ${fmt(lv.price)}`, lv.tf === "1w" ? C.week : C.day, false);
    const mid = (lo + hi) / 2;
    const off = (above) => ll.filter((lv) => !this._llIn(lv) && (above ? lv.price > mid : lv.price < mid)).sort((a, b) => (above ? a.price - b.price : b.price - a.price)).slice(0, 2);
    for (const [above, list] of [[true, off(true)], [false, off(false)]]) {
      list.forEach((lv, i) => {
        const t = `${above ? "▲" : "▼"} ${lv.both ? "WEEK+DAY" : lv.tf === "1w" ? "WEEK" : "DAY"} ${lv.kind === "R" ? "RES" : "SUP"} ${fmt(lv.price)} ${lv.pct >= 0 ? "+" : "−"}${Math.abs(lv.pct).toFixed(1)}% · ${lv.between ? `${lv.between} in the way` : "clear path"}`;
        const w = g.measureText(t).width + 10, x = x1 - w - 4, y = above ? P.top + 30 + i * 16 : P.bot - 8 - i * 16;
        g.fillStyle = "rgba(5, 8, 22, 0.85)"; g.fillRect(x, y - 11, w, 14);
        g.strokeStyle = lv.tf === "1w" ? C.week : C.day; g.lineWidth = 1; g.strokeRect(x, y - 11, w, 14);
        g.fillStyle = lv.tf === "1w" ? C.week : C.day; g.fillText(t, x + 5, y);
      });
    }
    // where the candles came from and how old they are (bottom left of the price pane); red when stale
    if (m.dataNote) {
      const t = m.dataNote.text, w = g.measureText(t).width + 10;
      g.fillStyle = m.dataNote.stale ? "rgba(255, 59, 92, 0.9)" : "rgba(5, 8, 22, 0.8)"; g.fillRect(x0 + 4, P.bot - 18, w, 14);
      g.fillStyle = m.dataNote.stale ? "#fff" : C.axis; g.fillText(t, x0 + 9, P.bot - 7);
    }
    // legend (top left)
    let lx = x0 + 6;
    const legend = [...overlays.filter((o) => o[3]).map((o) => [o[3], o[1]])];
    legend.push(...legendExtra);
    if (m.frvp) legend.push(["POC", C.poc], ["VAH/VAL", C.va]);
    if (m.levels.length) legend.push(["RES", C.res], ["SUP", C.sup]);
    if (m.levels.some((lv) => lv.shared?.length)) legend.push(["★ SHARED WITH OTHER TIMEFRAMES", C.shared]);
    if (ll.some((lv) => lv.tf === "1d")) legend.push(["DAY LEVELS", C.day]);
    if (ll.some((lv) => lv.tf === "1w")) legend.push(["WEEK LEVELS", C.week]);
    for (const [label, color] of legend) { g.fillStyle = color; g.fillText(label, lx, P.top + 12 + (m.futureBars > 0 ? 14 : 0)); lx += g.measureText(label).width + 10; }
    // x axis: dates for real days, D+n for simulated ones
    g.fillStyle = C.axis;
    const step = Math.max(1, Math.ceil(70 / slotW));
    let lastLabelX = -1e9;
    for (let s = Math.ceil(a); s <= Math.floor(b); s++) {
      let label = null;
      if (s >= 0 && s <= hiIdx) {
        const d = m.bars[s].d, prev = s > 0 ? m.bars[s - 1].d : null;
        const monthStart = prev && d.slice(0, 7) !== prev.slice(0, 7);
        if (m.intraday) {                                  // times within a day, the date where a new day starts
          const dayStart = !prev || d.slice(0, 10) !== prev.slice(0, 10);
          if (dayStart) label = shortDate(d); else if (s % step === 0) label = d.slice(11, 16);
        } else if (step <= 25 ? (s % step === 0) : monthStart) label = step > 25 && d.slice(5, 7) === "01" ? d.slice(0, 4) : shortDate(d);
      } else if (s > hiIdx && s <= this.lastSlot()) label = m.futureLabel ? m.futureLabel(s - hiIdx) : `D+${s - hiIdx}`;
      if (!label) continue;
      const px = X(s);
      if (px - lastLabelX < 60) continue;
      lastLabelX = px;
      g.fillText(label, px - g.measureText(label).width / 2, h - 5);
    }

    if (this.hover) this._crosshair(g, X, Y, lo, hi, a, b);
  }

  _slot(i) { return i; }

  _overlays() {
    const m = this.m, ind = m.ind, O = m.overlays, out = [];
    if (ind && O.ema) out.push([ind.ema9, C.ema9, 1.3, "EMA 9"], [ind.ema21, C.ema21, 1.3, "EMA 21"]);
    if (ind && O.sma50) out.push([ind.sma50, C.sma50, 1.6, "SMA 50"]);
    if (ind && O.sma200) out.push([ind.sma200, C.sma200, 1.6, "SMA 200"]);
    if (m.vwapZones) out.push([m.vwapZones.vwap, C.vwap, 2, "VWAP"]);
    const sv = m.svwap;
    if (sv) {
      out.push([sv.vwap, C.svwap, 2, "S-VWAP", sv.start], [sv.u1, C.svwap1, 1, "±1σ", sv.start], [sv.l1, C.svwap1, 1, null, sv.start],
               [sv.u2, C.svwapUp2, 1, "±2σ", sv.start], [sv.l2, C.svwapLo2, 1, null, sv.start]);
    }
    return out;
  }

  _line(g, s, s0, s1, X, Y, color, width) {
    g.strokeStyle = color; g.lineWidth = width; g.beginPath();
    let on = false;
    for (let i = s0; i <= s1; i++) {
      if (s[i] == null) { on = false; continue; }
      if (on) g.lineTo(X(i), Y(s[i])); else { g.moveTo(X(i), Y(s[i])); on = true; }
    }
    g.stroke();
  }

  _tag(g, x, y, text, color, strong) {
    const w = g.measureText(text).width + 8;
    g.fillStyle = strong ? color : C.bg;
    g.strokeStyle = color;
    g.fillRect(x + 2, y - 8, w, 15);
    g.strokeRect(x + 2, y - 8, w, 15);
    g.fillStyle = strong ? C.bg : color;
    g.fillText(text, x + 6, y + 4);
  }

  // The bar under the cursor and everything known about it.
  _crosshair(g, X, Y, lo, hi, a, b) {
    const m = this.m, { x0, x1, P, O } = this.L, { x, y } = this.hover;
    if (x < x0 || x > x1) return;
    const s = Math.round(this.invX(x));
    const hiIdx = m.histLen - 1;
    if (s < 0 || s > this.lastSlot()) return;
    const sx = X(s);
    g.strokeStyle = "rgba(223, 233, 255, 0.35)"; g.setLineDash([3, 3]); g.lineWidth = 1;
    g.beginPath(); g.moveTo(sx, P.top); g.lineTo(sx, O.bot); g.stroke();
    if (y >= P.top && y <= P.bot) {
      g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke();
      const v = lo + (hi - lo) * (1 - (y - P.top) / (P.bot - P.top));
      this._tag(g, x1, y, fmt(v), C.text, true);
    }
    g.setLineDash([]);
    const rows = [];
    let bar = null, title;
    if (s <= hiIdx) { bar = m.bars[s]; title = (m.barWord === "WEEK" ? "Week of " : "") + longDate(bar.d) + (m.intraday ? ` ${bar.d.slice(11, 16)}` : ""); }
    else { bar = m.simBars.find((q) => q.s === s); title = `SIMULATED ${m.futureLabel ? m.futureLabel(s - hiIdx) : "D+" + (s - hiIdx)}`; }
    if (bar) rows.push(["O", fmt(bar.o)], ["H", fmt(bar.h)], ["L", fmt(bar.l)], ["C", fmt(bar.c)]);
    else if (s > hiIdx && m.closes[s] != null) rows.push(["C (story)", fmt(m.closes[s])]);
    if (bar && s > 0) {
      const prev = s <= hiIdx ? m.bars[s - 1].c : (s - 1 === hiIdx ? m.bars[hiIdx].c : m.simBars.find((q) => q.s === s - 1)?.c);
      if (prev) rows.push(["CHG", `${bar.c >= prev ? "+" : ""}${(100 * (bar.c / prev - 1)).toFixed(2)}%`]);
    }
    const vol = s <= hiIdx ? m.bars[s].v : m.simVol.find((q) => q.s === s)?.v;
    if (vol != null) rows.push(["VOL", compact(vol) + (m.avgVolume ? ` (${(vol / m.avgVolume).toFixed(1)}×)` : "")]);
    const ind = m.ind;
    if (ind && s < m.closes.length) {
      const add = (label, v, d = 2) => { if (v != null) rows.push([label, v.toFixed(d)]); };
      if (m.overlays.ema) { add("EMA 9", ind.ema9[s]); add("EMA 21", ind.ema21[s]); }
      if (m.overlays.sma50) add("SMA 50", ind.sma50[s]);
      if (m.overlays.sma200) add("SMA 200", ind.sma200[s]);
      if (m.vwapZones?.vwap[s] != null) add("VWAP", m.vwapZones.vwap[s]);
      if (m.rvol?.[s] != null) add("RVOL", m.rvol[s]);
      if (m.svwap?.vwap[s] != null) { add("S-VWAP", m.svwap.vwap[s]); add("+1σ / −1σ", m.svwap.u1[s]); rows.push(["", m.svwap.l1[s].toFixed(2)]); }
    }
    for (const e of m.markers) if (e.i === s) rows.push(["▶", e.label]);
    // box
    g.font = FONT;
    const lw = Math.max(...rows.map((r) => g.measureText(r[0]).width), 0) + 10;
    const bwid = Math.max(g.measureText(title).width, ...rows.map((r) => lw + g.measureText(r[1]).width)) + 16;
    const bh = 20 + rows.length * 14;
    let bx = sx + 14, by = P.top + 6;
    if (bx + bwid > x1) bx = sx - 14 - bwid;
    g.fillStyle = "rgba(5, 8, 22, 0.92)"; g.strokeStyle = "#2c3a7a";
    g.fillRect(bx, by, bwid, bh); g.strokeRect(bx, by, bwid, bh);
    g.fillStyle = s > hiIdx ? C.story : C.text;
    g.fillText(title, bx + 8, by + 14);
    rows.forEach(([k, v], i) => {
      g.fillStyle = C.axis; g.fillText(k, bx + 8, by + 30 + i * 14);
      g.fillStyle = C.text; g.fillText(v, bx + 8 + lw, by + 30 + i * 14);
    });
  }
}

function niceTicks(lo, hi, n) {
  const span = hi - lo, raw = span / n, mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((s) => span / s <= n) || 10 * mag;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) out.push(+v.toFixed(10));
  return out;
}
const fmt = (v) => (Math.abs(v) >= 1000 ? v.toFixed(0) : Math.abs(v) >= 100 ? v.toFixed(1) : v.toFixed(2));
const compact = (v) => (v >= 1e9 ? (v / 1e9).toFixed(2) + "B" : v >= 1e6 ? (v / 1e6).toFixed(1) + "M" : v >= 1e3 ? (v / 1e3).toFixed(0) + "K" : String(Math.round(v)));
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const shortDate = (d) => `${MON.at(+d.slice(5, 7) - 1)} ${+d.slice(8, 10)}`;
const longDate = (d) => `${shortDate(d)} ${d.slice(0, 4)}`;
