import type { Candle } from "./indicators";
import { calcATR, calcBB, calcEMA, calcMACD, calcRSI } from "./indicators";
import { calcSwingSR } from "./supportResistance";

export interface ScalpingSignal {
  direction: "LONG" | "SHORT";
  entryPrice: number;
  tp1: number;
  tp2: number;
  sl: number;
  reason: string;
  strength: "Weak" | "Moderate" | "Strong";
  timestamp: number;
}

export function calcScalpingSignals(
  candles: Candle[],
  activeIndicatorKeys: Set<string>,
): ScalpingSignal[] {
  if (candles.length < 50) return [];

  const closes = candles.map((c) => c.close);
  const highs = candles.map((c) => c.high);
  const lows = candles.map((c) => c.low);
  const n = candles.length;
  const last = candles[n - 1];
  const prevClose = candles[n - 2]?.close ?? last.close;
  const entry = last.close;

  // ─── EMA 200 Trend Filter ────────────────────────────────────────────────
  const ema200Arr = calcEMA(closes, 200);
  const ema200 = ema200Arr[n - 1] as number | null;
  // Determine allowed direction: LONG if price above EMA200, SHORT if below
  // null = not enough data, allow both (fallback)
  const trendAllowsLong = ema200 === null || entry > ema200;
  const trendAllowsShort = ema200 === null || entry < ema200;

  // ATR for TP/SL
  const atrArr = calcATR(highs, lows, closes);
  const atr = (atrArr[n - 1] as number | null) ?? entry * 0.005;

  let longScore = 0;
  let shortScore = 0;
  const longReasons: string[] = [];
  const shortReasons: string[] = [];

  // ─── RSI ─────────────────────────────────────────────────────────────────
  const rsiArr = calcRSI(closes);
  const rsiVal = rsiArr[n - 1] as number | null;
  if (rsiVal !== null) {
    if (rsiVal < 35) {
      longScore++;
      longReasons.push("RSI oversold");
    } else if (rsiVal > 65) {
      shortScore++;
      shortReasons.push("RSI overbought");
    }
  }

  // ─── MACD histogram ──────────────────────────────────────────────────────
  const { histogram } = calcMACD(closes);
  const histCurr = histogram[n - 1] as number | null;
  const histPrev = histogram[n - 2] as number | null;
  if (histCurr !== null && histPrev !== null) {
    if (histPrev < 0 && histCurr > 0) {
      longScore++;
      longReasons.push("MACD bullish cross");
    } else if (histPrev > 0 && histCurr < 0) {
      shortScore++;
      shortReasons.push("MACD bearish cross");
    }
  }

  // ─── EMA9 vs EMA21 cross ─────────────────────────────────────────────────
  const ema9 = calcEMA(closes, 9);
  const ema21 = calcEMA(closes, 21);
  const ema9Curr = ema9[n - 1] as number | null;
  const ema9Prev = ema9[n - 2] as number | null;
  const ema21Curr = ema21[n - 1] as number | null;
  const ema21Prev = ema21[n - 2] as number | null;
  if (
    ema9Curr !== null &&
    ema9Prev !== null &&
    ema21Curr !== null &&
    ema21Prev !== null
  ) {
    if (ema9Prev <= ema21Prev && ema9Curr > ema21Curr) {
      longScore++;
      longReasons.push("EMA9 cross up");
    } else if (ema9Prev >= ema21Prev && ema9Curr < ema21Curr) {
      shortScore++;
      shortReasons.push("EMA9 cross down");
    }
  }

  // ─── Bollinger Bands ─────────────────────────────────────────────────────
  const bbArr = calcBB(closes);
  const bbLast = bbArr[n - 1];
  if (bbLast.lower !== null && bbLast.upper !== null) {
    if (last.close <= bbLast.lower) {
      longScore++;
      longReasons.push("BB lower touch");
    } else if (last.close >= bbLast.upper) {
      shortScore++;
      shortReasons.push("BB upper touch");
    }
  }

  // ─── Near S/R ─────────────────────────────────────────────────────────────
  const { support, resistance } = calcSwingSR(candles);
  const nearSupport = support.some((s) => Math.abs(entry - s) / entry < 0.002);
  const nearResistance = resistance.some(
    (r) => Math.abs(entry - r) / entry < 0.002,
  );
  if (nearSupport) {
    longScore++;
    longReasons.push("Near support");
  }
  if (nearResistance) {
    shortScore++;
    shortReasons.push("Near resistance");
  }

  function strength(score: number): "Weak" | "Moderate" | "Strong" {
    if (score >= 4) return "Strong";
    if (score === 3) return "Moderate";
    return "Weak";
  }

  const order = { Strong: 3, Moderate: 2, Weak: 1 };

  // ─── Apply EMA200 trend filter ────────────────────────────────────────────
  const trendNote = ema200 !== null ? ` [EMA200: ${ema200.toFixed(0)}]` : "";

  const candidates: ScalpingSignal[] = [];

  if (longScore >= 1 && trendAllowsLong) {
    candidates.push({
      direction: "LONG",
      entryPrice: entry,
      tp1: entry + atr * 1.5,
      tp2: entry + atr * 3.0,
      sl: entry - atr * 1.0,
      reason: longReasons.join(" · ") + trendNote,
      strength: strength(longScore),
      timestamp: last.time * 1000,
    });
  }

  if (shortScore >= 1 && trendAllowsShort) {
    candidates.push({
      direction: "SHORT",
      entryPrice: entry,
      tp1: entry - atr * 1.5,
      tp2: entry - atr * 3.0,
      sl: entry + atr * 1.0,
      reason: shortReasons.join(" · ") + trendNote,
      strength: strength(shortScore),
      timestamp: last.time * 1000,
    });
  }

  // ─── Strength filter: if conflict, keep only strongest ───────────────────
  // If still both directions present (EMA200 was null), resolve by score
  const hasLong = candidates.some((s) => s.direction === "LONG");
  const hasShort = candidates.some((s) => s.direction === "SHORT");

  let signals: ScalpingSignal[];

  if (hasLong && hasShort) {
    // Conflict: keep only the stronger direction; tie = keep none
    if (longScore > shortScore) {
      signals = candidates.filter((s) => s.direction === "LONG");
    } else if (shortScore > longScore) {
      signals = candidates.filter((s) => s.direction === "SHORT");
    } else {
      // Equal score and both directions -- no signal to avoid confusion
      signals = [];
    }
  } else {
    signals = candidates;
  }

  // Sort by strength desc
  signals.sort((a, b) => order[b.strength] - order[a.strength]);

  // Suppress unused param warnings
  void activeIndicatorKeys;
  void prevClose;

  return signals.slice(0, 3);
}
