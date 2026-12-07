// Moving averages for the tab charts' lines (and board.js). Pure functions: no page, no network. Tested with node --test.
//   EMA 9 / EMA 21   short-term trend lines
//   SMA 50 / SMA 200 medium- and long-term trend lines
// Values are null until there is enough history for them.

export function sma(x, n) {
  const out = new Array(x.length).fill(null);
  let sum = 0;
  for (let i = 0; i < x.length; i++) {
    sum += x[i];
    if (i >= n) sum -= x[i - n];
    if (i >= n - 1) out[i] = sum / n;
  }
  return out;
}

// Seeded with the simple average of the first n values, then exponential with k = 2 / (n + 1).
export function ema(x, n) {
  const out = new Array(x.length).fill(null), k = 2 / (n + 1);
  let prev = null;
  for (let i = 0; i < x.length; i++) {
    if (x[i] == null) continue;
    if (prev == null) {
      if (i >= n - 1 && x.slice(i - n + 1, i + 1).every((v) => v != null)) {
        prev = x.slice(i - n + 1, i + 1).reduce((a, b) => a + b, 0) / n;
        out[i] = prev;
      }
      continue;
    }
    prev = x[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function compute(closes) {
  return { ema9: ema(closes, 9), ema21: ema(closes, 21), sma50: sma(closes, 50), sma200: sma(closes, 200) };
}
