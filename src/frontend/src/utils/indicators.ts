export interface Candle {
  time: number; // Unix seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** Exponential Moving Average */
export function calcEMA(values: number[], period: number): (number | null)[] {
  if (values.length < period) return values.map(() => null);
  const k = 2 / (period + 1);
  const result: (number | null)[] = new Array(period - 1).fill(null);
  let ema = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  result.push(ema);
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    result.push(ema);
  }
  return result;
}

/** Simple Moving Average */
export function calcSMA(values: number[], period: number): (number | null)[] {
  return values.map((_, i) => {
    if (i < period - 1) return null;
    return (
      values.slice(i - period + 1, i + 1).reduce((a, b) => a + b, 0) / period
    );
  });
}

/** Bollinger Bands */
export function calcBB(
  closes: number[],
  period = 20,
  mult = 2,
): { upper: number | null; middle: number | null; lower: number | null }[] {
  const sma = calcSMA(closes, period);
  return closes.map((_, i) => {
    const s = sma[i];
    if (s === null) return { upper: null, middle: null, lower: null };
    const slice = closes.slice(i - period + 1, i + 1);
    const std = Math.sqrt(
      slice.reduce((acc, v) => acc + (v - s) ** 2, 0) / period,
    );
    return { upper: s + mult * std, middle: s, lower: s - mult * std };
  });
}

/** Relative Strength Index */
export function calcRSI(closes: number[], period = 14): (number | null)[] {
  const result: (number | null)[] = [null];
  if (closes.length <= period) return closes.map(() => null);

  const changes = closes.slice(1).map((c, i) => c - closes[i]);
  const gains = changes.map((c) => (c > 0 ? c : 0));
  const losses = changes.map((c) => (c < 0 ? -c : 0));

  for (let i = 1; i < period; i++) result.push(null);

  let avgGain = gains.slice(0, period).reduce((a, b) => a + b, 0) / period;
  let avgLoss = losses.slice(0, period).reduce((a, b) => a + b, 0) / period;
  const rs0 = avgLoss === 0 ? Number.POSITIVE_INFINITY : avgGain / avgLoss;
  result.push(avgLoss === 0 ? 100 : 100 - 100 / (1 + rs0));

  for (let i = period; i < changes.length; i++) {
    avgGain = (avgGain * (period - 1) + gains[i]) / period;
    avgLoss = (avgLoss * (period - 1) + losses[i]) / period;
    const rs = avgLoss === 0 ? Number.POSITIVE_INFINITY : avgGain / avgLoss;
    result.push(avgLoss === 0 ? 100 : 100 - 100 / (1 + rs));
  }
  return result;
}

/** MACD (12, 26, 9) */
export function calcMACD(
  closes: number[],
  fast = 12,
  slow = 26,
  signal = 9,
): {
  macdLine: (number | null)[];
  signalLine: (number | null)[];
  histogram: (number | null)[];
} {
  const emaFast = calcEMA(closes, fast);
  const emaSlow = calcEMA(closes, slow);

  const macdLine: (number | null)[] = closes.map((_, i) => {
    const f = emaFast[i];
    const s = emaSlow[i];
    return f !== null && s !== null ? f - s : null;
  });

  const macdNonNull = macdLine.filter((v): v is number => v !== null);
  const signalRaw = calcEMA(macdNonNull, signal);
  const firstMacdIdx = macdLine.findIndex((v) => v !== null);

  const signalLine: (number | null)[] = new Array(closes.length).fill(null);
  signalRaw.forEach((v, i) => {
    const idx = firstMacdIdx + i;
    if (idx < closes.length) signalLine[idx] = v;
  });

  const histogram: (number | null)[] = closes.map((_, i) => {
    const m = macdLine[i];
    const s = signalLine[i];
    return m !== null && s !== null ? m - s : null;
  });

  return { macdLine, signalLine, histogram };
}

/** Average True Range (Wilder's) */
export function calcATR(
  highs: number[],
  lows: number[],
  closes: number[],
  period = 14,
): (number | null)[] {
  const tr: number[] = closes.map((_, i) => {
    if (i === 0) return highs[i] - lows[i];
    return Math.max(
      highs[i] - lows[i],
      Math.abs(highs[i] - closes[i - 1]),
      Math.abs(lows[i] - closes[i - 1]),
    );
  });

  const result: (number | null)[] = new Array(period - 1).fill(null);
  if (tr.length < period) return new Array(closes.length).fill(null);

  let atr = tr.slice(0, period).reduce((a, b) => a + b, 0) / period;
  result.push(atr);
  for (let i = period; i < tr.length; i++) {
    atr = (atr * (period - 1) + tr[i]) / period;
    result.push(atr);
  }
  return result;
}
