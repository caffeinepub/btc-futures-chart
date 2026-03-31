import type { Candle } from "./indicators";

export interface SRLevel {
  price: number;
  strength: number; // number of touches
  type: "support" | "resistance";
}

export interface PivotPoints {
  PP: number;
  R1: number;
  R2: number;
  S1: number;
  S2: number;
}

/** Cluster nearby price levels (within threshold %) */
function clusterLevels(levels: number[], threshold = 0.003): number[] {
  if (levels.length === 0) return [];
  const sorted = [...levels].sort((a, b) => a - b);
  const clusters: number[][] = [[sorted[0]]];

  for (let i = 1; i < sorted.length; i++) {
    const last = clusters[clusters.length - 1];
    const avg = last.reduce((a, b) => a + b, 0) / last.length;
    if (Math.abs(sorted[i] - avg) / avg < threshold) {
      last.push(sorted[i]);
    } else {
      clusters.push([sorted[i]]);
    }
  }

  return clusters.map((c) => c.reduce((a, b) => a + b, 0) / c.length);
}

/** Swing highs/lows S/R levels */
export function calcSwingSR(
  candles: Candle[],
  window = 5,
  maxLevels = 5,
): { support: number[]; resistance: number[] } {
  const highs: number[] = [];
  const lows: number[] = [];

  const slice = candles.slice(-200);

  for (let i = window; i < slice.length - window; i++) {
    const c = slice[i];
    let isHigh = true;
    let isLow = true;
    for (let j = i - window; j <= i + window; j++) {
      if (j !== i) {
        if (slice[j].high >= c.high) isHigh = false;
        if (slice[j].low <= c.low) isLow = false;
      }
    }
    if (isHigh) highs.push(c.high);
    if (isLow) lows.push(c.low);
  }

  const clusteredR = clusterLevels(highs);
  const clusteredS = clusterLevels(lows);

  const currentPrice = candles[candles.length - 1]?.close ?? 0;

  // Resistance = above current price, Support = below
  const resistance = clusteredR
    .filter((p) => p > currentPrice)
    .sort((a, b) => a - b)
    .slice(0, maxLevels);

  const support = clusteredS
    .filter((p) => p < currentPrice)
    .sort((a, b) => b - a)
    .slice(0, maxLevels);

  return { support, resistance };
}

/** Classic Pivot Points from previous daily candle */
export function calcPivotPoints(candle: Candle): PivotPoints {
  const { high: H, low: L, close: C } = candle;
  const PP = (H + L + C) / 3;
  const R1 = 2 * PP - L;
  const R2 = PP + (H - L);
  const S1 = 2 * PP - H;
  const S2 = PP - (H - L);
  return { PP, R1, R2, S1, S2 };
}

/** Volume-weighted price levels: group volume into price buckets */
export function calcVolumeProfile(
  candles: Candle[],
  buckets = 30,
  topLevels = 3,
): { support: number[]; resistance: number[] } {
  const slice = candles.slice(-200);
  if (slice.length === 0) return { support: [], resistance: [] };

  const minP = Math.min(...slice.map((c) => c.low));
  const maxP = Math.max(...slice.map((c) => c.high));
  const step = (maxP - minP) / buckets;

  const volumeByBucket: number[] = new Array(buckets).fill(0);
  for (const c of slice) {
    const mid = (c.high + c.low) / 2;
    const idx = Math.min(Math.floor((mid - minP) / step), buckets - 1);
    volumeByBucket[idx] += c.volume;
  }

  // Sort buckets by volume descending
  const indexed = volumeByBucket
    .map((vol, i) => ({ vol, price: minP + (i + 0.5) * step }))
    .sort((a, b) => b.vol - a.vol)
    .slice(0, topLevels);

  const currentPrice = slice[slice.length - 1]?.close ?? 0;
  const support = indexed
    .filter((x) => x.price < currentPrice)
    .map((x) => x.price);
  const resistance = indexed
    .filter((x) => x.price >= currentPrice)
    .map((x) => x.price);

  return { support, resistance };
}
