// A price chart of trades: candles (or a line when zoomed out), VWAP, and each trade's entry (▲ call, ▼ put), exit
// (● green for a gain, red for a loss) joined by a dashed line, with its result, and its take-profit and stop levels
// while it was open. Draws a window [a, b] of bar indexes.
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

//   bars: [{d, o, h, l, c}], vwap: [number | null], trades: [{i, j, side, entry, exit, label, good, tp, sl}]
export function drawTrades(canvas, { bars, vwap = [], trades = [], a, b, focus = null }) {
  const dpr = window.devicePixelRatio || 1, W = canvas.clientWidth || 600, H = canvas.clientHeight || 240;
  canvas.width = W * dpr; canvas.height = H * dpr;
  const g = canvas.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  a = Math.max(0, a); b = Math.min(bars.length - 1, b);
  if (!(b > a)) return;
  const shown = trades.filter((t) => t.j >= a && t.i <= b);
  let lo = Infinity, hi = -Infinity;
  for (let i = a; i <= b; i++) { lo = Math.min(lo, bars[i].l); hi = Math.max(hi, bars[i].h); }
  for (const t of shown) for (const p of [t.entry, t.exit, t.tp, t.sl]) if (p != null) { lo = Math.min(lo, p); hi = Math.max(hi, p); }
  const pad = (hi - lo) * 0.08 || hi * 0.002; lo -= pad; hi += pad;
  const L = 6, R = 58, T = 14, B = 18, n = b - a + 1;
  const X = (i) => L + ((i - a + 0.5) / n) * (W - L - R), Y = (p) => T + (1 - (p - lo) / (hi - lo)) * (H - T - B);
  const slot = (W - L - R) / n;
  g.font = "10px monospace";
  // days
  for (let i = a; i <= b; i++) {
    const d = bars[i].d.slice(0, 10);
    if (i > a && d === bars[i - 1].d.slice(0, 10)) continue;
    g.strokeStyle = "#1d2750"; g.beginPath(); g.moveTo(X(i) - slot / 2, T); g.lineTo(X(i) - slot / 2, H - B); g.stroke();
    g.fillStyle = "#7f8fb8"; g.fillText(`${MON[+d.slice(5, 7) - 1]} ${+d.slice(8, 10)}`, X(i) - slot / 2 + 3, H - 5);
  }
  // price
  if (slot >= 3) {
    for (let i = a; i <= b; i++) {
      const x = bars[i], up = x.c >= x.o, col = up ? "#3fae5a" : "#c4405a";
      g.strokeStyle = col; g.beginPath(); g.moveTo(X(i), Y(x.h)); g.lineTo(X(i), Y(x.l)); g.stroke();
      g.fillStyle = col; const y0 = Y(Math.max(x.o, x.c)), y1 = Y(Math.min(x.o, x.c));
      g.fillRect(X(i) - Math.max(slot * 0.32, 1), y0, Math.max(slot * 0.64, 2), Math.max(y1 - y0, 1));
    }
  } else {
    g.strokeStyle = "#eaf6ff"; g.lineWidth = 1.2; g.beginPath();
    for (let i = a; i <= b; i++) (i === a ? g.moveTo(X(i), Y(bars[i].c)) : g.lineTo(X(i), Y(bars[i].c)));
    g.stroke(); g.lineWidth = 1;
  }
  // VWAP
  g.strokeStyle = "rgba(34,230,255,0.8)"; g.lineWidth = 1.3; g.beginPath();
  let on = false;
  for (let i = a; i <= b; i++) { const v = vwap[i]; if (v == null) { on = false; continue; } (on ? g.lineTo(X(i), Y(v)) : g.moveTo(X(i), Y(v))); on = true; }
  g.stroke(); g.lineWidth = 1;
  // trades (results are labelled where there's room, and always on the focused one)
  let lastLabel = -Infinity;
  for (const t of shown) {
    const xi = X(t.i), xj = X(t.j), col = t.good ? "#7dff5a" : "#ff4d6d", isFocus = focus != null && t.i === focus;
    for (const [p, c] of [[t.tp, "rgba(125,255,90,0.6)"], [t.sl, "rgba(255,77,109,0.6)"]]) {
      if (p == null) continue;
      g.strokeStyle = c; g.setLineDash([2, 3]); g.beginPath(); g.moveTo(xi, Y(p)); g.lineTo(xj, Y(p)); g.stroke(); g.setLineDash([]);
    }
    g.strokeStyle = col; g.setLineDash([4, 3]); g.lineWidth = isFocus ? 2 : 1.2;
    g.beginPath(); g.moveTo(xi, Y(t.entry)); g.lineTo(xj, Y(t.exit)); g.stroke(); g.setLineDash([]); g.lineWidth = 1;
    // entry triangle: up for a call, down for a put
    const s = isFocus ? 7 : 5.5, ye = Y(t.entry);
    g.fillStyle = t.side > 0 ? "#7dff5a" : "#ff4d6d"; g.strokeStyle = "#050816";
    g.beginPath();
    if (t.side > 0) { g.moveTo(xi, ye - s); g.lineTo(xi - s, ye + s); g.lineTo(xi + s, ye + s); }
    else { g.moveTo(xi, ye + s); g.lineTo(xi - s, ye - s); g.lineTo(xi + s, ye - s); }
    g.closePath(); g.fill(); g.stroke();
    // exit dot and result
    g.fillStyle = col; g.beginPath(); g.arc(xj, Y(t.exit), isFocus ? 5 : 4, 0, 2 * Math.PI); g.fill(); g.stroke();
    if (t.label && (isFocus || xj - lastLabel > 64)) {
      g.fillStyle = col; g.font = isFocus ? "bold 11px monospace" : "10px monospace";
      g.fillText(t.label, Math.min(xj + 6, W - R - 44), Y(t.exit) - 7);
      g.font = "10px monospace";
      lastLabel = xj;
    }
  }
  // price axis
  g.fillStyle = "#7f8fb8";
  for (const p of [hi - pad, (hi + lo) / 2, lo + pad]) g.fillText(p.toFixed(2), W - R + 4, Y(p) + 3);
  g.fillStyle = "rgba(34,230,255,0.9)"; g.fillText("VWAP", L + 2, T - 3);
}
