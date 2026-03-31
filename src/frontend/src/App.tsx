import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Candle } from "./utils/indicators";
import {
  calcATR,
  calcBB,
  calcEMA,
  calcMACD,
  calcRSI,
  calcSMA,
} from "./utils/indicators";
import {
  type ScalpingSignal,
  calcScalpingSignals,
} from "./utils/scalpingSignals";
import {
  calcPivotPoints,
  calcSwingSR,
  calcVolumeProfile,
} from "./utils/supportResistance";

// ─── LightweightCharts CDN global ──────────────────────────────────────────
declare const LightweightCharts: {
  createChart(
    container: HTMLElement,
    options?: Record<string, unknown>,
  ): {
    remove(): void;
    resize(w: number, h: number): void;
    addCandlestickSeries(opts?: Record<string, unknown>): LCSeries;
    addLineSeries(opts?: Record<string, unknown>): LCSeries;
    addHistogramSeries(opts?: Record<string, unknown>): LCSeries;
    timeScale(): LCTimeScale;
    priceScale(id?: string): {
      applyOptions(opts: Record<string, unknown>): void;
    };
    subscribeCrosshairMove(cb: (param: LCCrossHairParam) => void): void;
    applyOptions(opts: Record<string, unknown>): void;
  };
  CrosshairMode: { Normal: 0; Magnet: 1 };
  LineStyle: { Solid: 0; Dotted: 1; Dashed: 2; LargeDashed: 3 };
  PriceScaleMode: { Normal: 0; Logarithmic: 1; Percentage: 2; IndexedTo100: 3 };
};

type LCChart = ReturnType<typeof LightweightCharts.createChart>;
interface LCSeries {
  setData(data: unknown[]): void;
  update(item: unknown): void;
  applyOptions(opts: Record<string, unknown>): void;
  createPriceLine(opts: Record<string, unknown>): unknown;
  removePriceLine(line: unknown): void;
  priceScale(): { applyOptions(opts: Record<string, unknown>): void };
  coordinateToPrice(y: number): number | null;
}
interface LCTimeScale {
  subscribeVisibleLogicalRangeChange(cb: (range: unknown) => void): void;
  setVisibleLogicalRange(range: unknown): void;
  getVisibleLogicalRange(): unknown;
  scrollToRealTime(): void;
  applyOptions(opts: Record<string, unknown>): void;
}
interface LCCrossHairParam {
  time?: unknown;
  point?: { x: number; y: number };
  seriesData?: Map<LCSeries, { value?: number; close?: number }>;
}

// ─── Constants ─────────────────────────────────────────────────────────────────
const TIMEFRAMES = [
  { label: "1m", value: "1m" },
  { label: "5m", value: "5m" },
  { label: "15m", value: "15m" },
  { label: "1H", value: "1h" },
  { label: "4h", value: "4h" },
  { label: "1d", value: "1d" },
];

const INDICATOR_CHIPS = [
  { key: "bb", label: "BB" },
  { key: "ema", label: "EMA" },
  { key: "sma", label: "SMA" },
  { key: "vol", label: "Vol" },
  { key: "rsi", label: "RSI" },
  { key: "macd", label: "MACD" },
  { key: "atr", label: "ATR" },
  { key: "sr", label: "S/R" },
];

const COLORS = {
  bg: "#0B0E11",
  panel: "#0F141A",
  gridline: "#1E2A33",
  text: "#EAECEF",
  textMuted: "#848E9C",
  yellow: "#F0B90B",
  green: "#0ECB81",
  greenDim: "#0ECB8155",
  red: "#F6465D",
  redDim: "#F6465D55",
  maBlue: "#2E6BE6",
  maPurple: "#7A5CFF",
  maYellow: "#F3BA2F",
  maOrange: "#FF9900",
  pivot: "#848E9C",
};

// ─── Types ────────────────────────────────────────────────────────────────────
interface PriceInfo {
  price: number;
  change: number;
  changePct: number;
  high24h: number;
  low24h: number;
  volume24h: number;
}

type WsStatus = "connecting" | "connected" | "disconnected";

// ─── Helpers ────────────────────────────────────────────────────────────────────
function makeChartOptions(): Record<string, unknown> {
  return {
    layout: {
      background: { type: "solid", color: COLORS.bg },
      textColor: COLORS.textMuted,
      fontSize: 11,
    },
    grid: {
      vertLines: { color: COLORS.gridline },
      horzLines: { color: COLORS.gridline },
    },
    crosshair: { mode: 0 },
    rightPriceScale: { borderColor: COLORS.gridline },
    timeScale: {
      borderColor: COLORS.gridline,
      timeVisible: true,
      secondsVisible: false,
    },
    handleScroll: { mouseWheel: true, pressedMouseMove: true },
    handleScale: { mouseWheel: true, pinch: true },
  };
}

function toSeriesTime(unixMs: number): number {
  return Math.floor(unixMs / 1000);
}

type TimeSeriesPoint = { time: number; value: number };
type HistoPoint = { time: number; value: number; color: string };

function filterNonNull(
  times: number[],
  vals: (number | null)[],
): TimeSeriesPoint[] {
  const out: TimeSeriesPoint[] = [];
  for (let i = 0; i < times.length; i++) {
    if (vals[i] !== null)
      out.push({ time: times[i], value: vals[i] as number });
  }
  return out;
}

function fmtTime(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function fmtP(p: number): string {
  return p.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

// ─── ScalpingPanel component ────────────────────────────────────────────────────
function ScalpingPanel({ signals }: { signals: ScalpingSignal[] }) {
  const strengthColor = (s: ScalpingSignal["strength"]) => {
    if (s === "Strong") return COLORS.green;
    if (s === "Moderate") return COLORS.yellow;
    return COLORS.textMuted;
  };

  return (
    <div
      data-ocid="scalping.panel"
      style={{
        height: 180,
        background: COLORS.panel,
        borderTop: `1px solid ${COLORS.gridline}`,
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        flexShrink: 0,
      }}
    >
      {/* Header */}
      <div
        style={{
          padding: "6px 14px 5px",
          borderBottom: `1px solid ${COLORS.gridline}`,
          flexShrink: 0,
          display: "flex",
          alignItems: "center",
          gap: 12,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span
            style={{
              display: "inline-block",
              width: 8,
              height: 8,
              borderRadius: "50%",
              background: signals.length > 0 ? COLORS.yellow : COLORS.textMuted,
              boxShadow:
                signals.length > 0 ? `0 0 6px ${COLORS.yellow}` : "none",
            }}
          />
          <span
            style={{
              color: COLORS.text,
              fontWeight: 600,
              fontSize: 13,
              letterSpacing: "0.02em",
            }}
          >
            Scalping Signals
          </span>
        </div>
        <div style={{ color: COLORS.textMuted, fontSize: 10 }}>
          Auto-calculated · Entry/TP/SL levels
        </div>
      </div>

      {/* Signal list — horizontal scroll */}
      <div
        style={{
          flex: 1,
          overflowX: "auto",
          overflowY: "hidden",
          padding: "8px 10px",
          display: "flex",
          flexDirection: "row",
          gap: 8,
          alignItems: "flex-start",
        }}
      >
        {signals.length === 0 ? (
          <div
            data-ocid="scalping.empty_state"
            style={{
              display: "flex",
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              flex: 1,
              gap: 8,
              color: COLORS.textMuted,
              fontSize: 12,
              textAlign: "center",
            }}
          >
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              role="img"
              aria-label="Clock icon"
              style={{ opacity: 0.4, flexShrink: 0 }}
            >
              <circle cx="12" cy="12" r="10" />
              <polyline points="12 6 12 12 16 14" />
            </svg>
            <span>Waiting for signals… Conditions need confirmation</span>
          </div>
        ) : (
          signals.map((sig, idx) => (
            <div
              key={`${sig.direction}-${sig.timestamp}-${idx}`}
              data-ocid={`scalping.item.${idx + 1}`}
              style={{
                minWidth: 220,
                background: `${COLORS.bg}CC`,
                border: `1px solid ${
                  sig.direction === "LONG"
                    ? `${COLORS.green}44`
                    : `${COLORS.red}44`
                }`,
                borderRadius: 6,
                padding: "8px 12px",
                display: "flex",
                flexDirection: "column",
                gap: 5,
                flexShrink: 0,
              }}
            >
              {/* Top row: direction + strength + time */}
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <span
                    style={{
                      background:
                        sig.direction === "LONG"
                          ? `${COLORS.green}22`
                          : `${COLORS.red}22`,
                      color:
                        sig.direction === "LONG" ? COLORS.green : COLORS.red,
                      border: `1px solid ${
                        sig.direction === "LONG" ? COLORS.green : COLORS.red
                      }`,
                      borderRadius: 3,
                      padding: "1px 7px",
                      fontSize: 11,
                      fontWeight: 700,
                      letterSpacing: "0.05em",
                    }}
                  >
                    {sig.direction === "LONG" ? "▲ LONG" : "▼ SHORT"}
                  </span>
                  <span
                    style={{
                      background: `${strengthColor(sig.strength)}18`,
                      color: strengthColor(sig.strength),
                      border: `1px solid ${strengthColor(sig.strength)}55`,
                      borderRadius: 3,
                      padding: "1px 6px",
                      fontSize: 10,
                      fontWeight: 600,
                    }}
                  >
                    {sig.strength}
                  </span>
                </div>
                <span style={{ color: COLORS.textMuted, fontSize: 10 }}>
                  {fmtTime(sig.timestamp)}
                </span>
              </div>

              {/* Price levels */}
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr 1fr",
                  gap: "3px 8px",
                }}
              >
                {[
                  { label: "Entry", value: sig.entryPrice, color: COLORS.text },
                  { label: "SL", value: sig.sl, color: COLORS.red },
                  { label: "TP1", value: sig.tp1, color: COLORS.green },
                  { label: "TP2", value: sig.tp2, color: `${COLORS.green}CC` },
                ].map(({ label, value, color }) => (
                  <div key={label}>
                    <div
                      style={{
                        color: COLORS.textMuted,
                        fontSize: 9,
                        textTransform: "uppercase",
                        letterSpacing: "0.06em",
                      }}
                    >
                      {label}
                    </div>
                    <div
                      style={{
                        color,
                        fontSize: 11,
                        fontWeight: 600,
                        fontVariantNumeric: "tabular-nums",
                      }}
                    >
                      {fmtP(value)}
                    </div>
                  </div>
                ))}
              </div>

              {/* Reason */}
              <div
                style={{
                  color: COLORS.textMuted,
                  fontSize: 10,
                  lineHeight: 1.4,
                  borderTop: `1px solid ${COLORS.gridline}`,
                  paddingTop: 4,
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                }}
              >
                {sig.reason}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

// ─── App ─────────────────────────────────────────────────────────────────────────────
export default function App() {
  const [timeframe, setTimeframe] = useState("1h");
  const [activeIndicators, setActiveIndicators] = useState<Set<string>>(
    () => new Set(["bb", "ema", "vol", "rsi", "macd", "sr"]),
  );
  const [candles, setCandles] = useState<Candle[]>([]);
  const [priceInfo, setPriceInfo] = useState<PriceInfo>({
    price: 0,
    change: 0,
    changePct: 0,
    high24h: 0,
    low24h: 0,
    volume24h: 0,
  });
  const [wsStatus, setWsStatus] = useState<WsStatus>("disconnected");
  const [latency, setLatency] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [lcReady, setLcReady] = useState(false);
  const [showSignals, setShowSignals] = useState(true);

  // DOM refs
  const mainRef = useRef<HTMLDivElement>(null);
  const volRef = useRef<HTMLDivElement>(null);
  const rsiRef_ = useRef<HTMLDivElement>(null);
  const macdRef_ = useRef<HTMLDivElement>(null);
  const atrRef = useRef<HTMLDivElement>(null);
  const chartAreaRef = useRef<HTMLDivElement>(null);

  // Chart instance refs
  const mainChart = useRef<LCChart | null>(null);
  const volChart = useRef<LCChart | null>(null);
  const rsiChart = useRef<LCChart | null>(null);
  const macdChart = useRef<LCChart | null>(null);
  const atrChart = useRef<LCChart | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const candlesRef = useRef<Candle[]>([]);
  const reconnectRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isSyncing = useRef(false);
  const pingTs = useRef(0);

  // ── Scalping signals ─────────────────────────────────────────────────────────────
  const signals = useMemo(
    () => calcScalpingSignals(candles, activeIndicators),
    [candles, activeIndicators],
  );

  // ── Wait for LC CDN script ───────────────────────────────────────────────────────────
  useEffect(() => {
    const check = () => {
      if (typeof LightweightCharts !== "undefined") {
        setLcReady(true);
      } else {
        setTimeout(check, 100);
      }
    };
    check();
  }, []);

  // ── 24h ticker ─────────────────────────────────────────────────────────────────
  const fetchTicker = useCallback(async () => {
    try {
      const res = await fetch(
        "https://fapi.binance.com/fapi/v1/ticker/24hr?symbol=BTCUSDT",
      );
      const d = await res.json();
      setPriceInfo({
        price: Number.parseFloat(d.lastPrice),
        change: Number.parseFloat(d.priceChange),
        changePct: Number.parseFloat(d.priceChangePercent),
        high24h: Number.parseFloat(d.highPrice),
        low24h: Number.parseFloat(d.lowPrice),
        volume24h: Number.parseFloat(d.volume),
      });
    } catch {}
  }, []);

  // ── Fetch klines ─────────────────────────────────────────────────────────────────
  const fetchKlines = useCallback(async (tf: string) => {
    setIsLoading(true);
    try {
      const res = await fetch(
        `https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&interval=${tf}&limit=500`,
      );
      const data: unknown[][] = await res.json();
      const parsed: Candle[] = data.map((k) => ({
        time: toSeriesTime(k[0] as number),
        open: Number.parseFloat(k[1] as string),
        high: Number.parseFloat(k[2] as string),
        low: Number.parseFloat(k[3] as string),
        close: Number.parseFloat(k[4] as string),
        volume: Number.parseFloat(k[5] as string),
      }));
      candlesRef.current = parsed;
      setCandles(parsed);
      const last = parsed[parsed.length - 1];
      if (last) setPriceInfo((prev) => ({ ...prev, price: last.close }));
    } catch (e) {
      console.error("Failed to fetch klines", e);
    } finally {
      setIsLoading(false);
    }
  }, []);

  // ── WebSocket ────────────────────────────────────────────────────────────────────
  const connectWS = useCallback((tf: string) => {
    if (wsRef.current) {
      wsRef.current.onclose = null;
      wsRef.current.close();
      wsRef.current = null;
    }
    setWsStatus("connecting");
    const ws = new WebSocket(
      `wss://fstream.binance.com/ws/btcusdt@kline_${tf}`,
    );
    wsRef.current = ws;

    ws.onopen = () => {
      setWsStatus("connected");
      pingTs.current = Date.now();
    };

    ws.onmessage = (e) => {
      setLatency(Date.now() - pingTs.current);
      pingTs.current = Date.now();
      try {
        const msg = JSON.parse(e.data as string);
        const k = msg.k;
        const candle: Candle = {
          time: Math.floor(k.t / 1000),
          open: Number.parseFloat(k.o),
          high: Number.parseFloat(k.h),
          low: Number.parseFloat(k.l),
          close: Number.parseFloat(k.c),
          volume: Number.parseFloat(k.v),
        };
        setPriceInfo((prev) => ({ ...prev, price: candle.close }));
        const existing = candlesRef.current;
        const last = existing[existing.length - 1];
        if (last && last.time === candle.time) {
          const updated = [...existing.slice(0, -1), candle];
          candlesRef.current = updated;
          setCandles(updated);
        } else if (k.x) {
          const updated = [...existing, candle];
          candlesRef.current = updated;
          setCandles(updated);
        }
      } catch {}
    };

    ws.onerror = () => setWsStatus("disconnected");
    ws.onclose = () => {
      setWsStatus("disconnected");
      if (reconnectRef.current) clearTimeout(reconnectRef.current);
      reconnectRef.current = setTimeout(() => connectWS(tf), 3000);
    };
  }, []);

  // ── Bootstrap on timeframe / lcReady change ─────────────────────────────────────
  useEffect(() => {
    if (!lcReady) return;
    fetchKlines(timeframe);
    fetchTicker();
    connectWS(timeframe);
    const ticker = setInterval(fetchTicker, 10_000);
    return () => {
      clearInterval(ticker);
      if (reconnectRef.current) clearTimeout(reconnectRef.current);
      if (wsRef.current) {
        wsRef.current.onclose = null;
        wsRef.current.close();
      }
    };
  }, [timeframe, lcReady, fetchKlines, fetchTicker, connectWS]);

  // ── Destroy helpers ────────────────────────────────────────────────────────────────
  const destroyCharts = useCallback(() => {
    for (const ref of [mainChart, volChart, rsiChart, macdChart, atrChart]) {
      if (ref.current) {
        ref.current.remove();
        ref.current = null;
      }
    }
  }, []);

  const setupSync = useCallback((charts: (LCChart | null)[]) => {
    const active = charts.filter(Boolean) as LCChart[];
    if (active.length < 2) return;
    for (const source of active) {
      source.timeScale().subscribeVisibleLogicalRangeChange((range) => {
        if (isSyncing.current || !range) return;
        isSyncing.current = true;
        for (const target of active) {
          if (target !== source)
            target.timeScale().setVisibleLogicalRange(range);
        }
        isSyncing.current = false;
      });
    }
  }, []);

  // ── Build / rebuild charts ──────────────────────────────────────────────────────────
  useEffect(() => {
    if (!lcReady || candles.length === 0 || !mainRef.current) return;

    let savedRange: unknown = null;
    if (mainChart.current)
      savedRange = mainChart.current.timeScale().getVisibleLogicalRange();
    destroyCharts();

    const ind = activeIndicators;
    const closes = candles.map((c) => c.close);
    const highs = candles.map((c) => c.high);
    const lows = candles.map((c) => c.low);
    const times = candles.map((c) => c.time);

    // ── Main chart ────────────────────────────────────────────────────────────────────
    const mc = LightweightCharts.createChart(
      mainRef.current,
      makeChartOptions(),
    );
    mainChart.current = mc;

    const candleSeries = mc.addCandlestickSeries({
      upColor: COLORS.green,
      downColor: COLORS.red,
      borderVisible: false,
      wickUpColor: COLORS.green,
      wickDownColor: COLORS.red,
    });
    candleSeries.setData(
      candles.map((c) => ({
        time: c.time,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      })),
    );

    // EMA overlays
    if (ind.has("ema")) {
      const emaConfigs = [
        { period: 9, color: COLORS.maYellow, width: 1 },
        { period: 21, color: COLORS.red, width: 1 },
        { period: 50, color: COLORS.maBlue, width: 1 },
        { period: 200, color: COLORS.maPurple, width: 2 },
      ];
      for (const { period, color, width } of emaConfigs) {
        const s = mc.addLineSeries({
          color,
          lineWidth: width,
          title: `EMA${period}`,
          priceLineVisible: false,
          lastValueVisible: false,
        });
        s.setData(filterNonNull(times, calcEMA(closes, period)));
      }
    }

    // SMA overlays
    if (ind.has("sma")) {
      const smaConfigs = [
        { period: 50, color: "#FF9900", width: 1 },
        { period: 200, color: "#00BFFF", width: 2 },
      ];
      for (const { period, color, width } of smaConfigs) {
        const s = mc.addLineSeries({
          color,
          lineWidth: width,
          title: `SMA${period}`,
          priceLineVisible: false,
          lastValueVisible: false,
          lineStyle: 1,
        });
        s.setData(filterNonNull(times, calcSMA(closes, period)));
      }
    }

    // Bollinger Bands
    if (ind.has("bb")) {
      const bbData = calcBB(closes);
      const bbOpts = { priceLineVisible: false, lastValueVisible: false };
      const bbUpper = mc.addLineSeries({
        ...bbOpts,
        color: COLORS.maPurple,
        lineWidth: 1,
        title: "BB+",
      });
      const bbMiddle = mc.addLineSeries({
        ...bbOpts,
        color: `${COLORS.maPurple}88`,
        lineWidth: 1,
        lineStyle: 1,
        title: "BB mid",
      });
      const bbLower = mc.addLineSeries({
        ...bbOpts,
        color: COLORS.maPurple,
        lineWidth: 1,
        title: "BB-",
      });
      bbUpper.setData(
        filterNonNull(
          times,
          bbData.map((d) => d.upper),
        ),
      );
      bbMiddle.setData(
        filterNonNull(
          times,
          bbData.map((d) => d.middle),
        ),
      );
      bbLower.setData(
        filterNonNull(
          times,
          bbData.map((d) => d.lower),
        ),
      );
    }

    // S/R lines
    if (ind.has("sr")) {
      const { support, resistance } = calcSwingSR(candles);
      const { support: vpS, resistance: vpR } = calcVolumeProfile(candles);
      const pivots = calcPivotPoints(candles[candles.length - 1]);

      for (let i = 0; i < resistance.length; i++) {
        candleSeries.createPriceLine({
          price: resistance[i],
          color: COLORS.red,
          lineWidth: 1,
          lineStyle: 2,
          axisLabelVisible: true,
          title: `R${i + 1}`,
        });
      }
      for (let i = 0; i < support.length; i++) {
        candleSeries.createPriceLine({
          price: support[i],
          color: COLORS.green,
          lineWidth: 1,
          lineStyle: 2,
          axisLabelVisible: true,
          title: `S${i + 1}`,
        });
      }
      for (const p of vpR) {
        candleSeries.createPriceLine({
          price: p,
          color: `${COLORS.red}99`,
          lineWidth: 1,
          lineStyle: 3,
          axisLabelVisible: false,
          title: "VP R",
        });
      }
      for (const p of vpS) {
        candleSeries.createPriceLine({
          price: p,
          color: `${COLORS.green}99`,
          lineWidth: 1,
          lineStyle: 3,
          axisLabelVisible: false,
          title: "VP S",
        });
      }
      const pivotLines = [
        { price: pivots.PP, title: "PP", color: COLORS.pivot },
        { price: pivots.R1, title: "R1", color: `${COLORS.red}99` },
        { price: pivots.R2, title: "R2", color: `${COLORS.red}66` },
        { price: pivots.S1, title: "S1", color: `${COLORS.green}99` },
        { price: pivots.S2, title: "S2", color: `${COLORS.green}66` },
      ];
      for (const { price, title, color } of pivotLines) {
        candleSeries.createPriceLine({
          price,
          color,
          lineWidth: 1,
          lineStyle: 1,
          axisLabelVisible: true,
          title,
        });
      }
    }

    if (savedRange) mc.timeScale().setVisibleLogicalRange(savedRange);

    // ── Volume sub-panel ───────────────────────────────────────────────────────────
    let vc: LCChart | null = null;
    if (ind.has("vol") && volRef.current) {
      vc = LightweightCharts.createChart(volRef.current, {
        ...makeChartOptions(),
        timeScale: { visible: false },
        rightPriceScale: {
          borderColor: COLORS.gridline,
          scaleMargins: { top: 0.1, bottom: 0 },
        },
      });
      volChart.current = vc;
      const vs = vc.addHistogramSeries({
        priceFormat: { type: "volume" },
        priceScaleId: "",
      });
      vs.priceScale().applyOptions({ scaleMargins: { top: 0.1, bottom: 0 } });
      vs.setData(
        candles.map((c) => ({
          time: c.time,
          value: c.volume,
          color: c.close >= c.open ? COLORS.greenDim : COLORS.redDim,
        })) as HistoPoint[],
      );
      if (savedRange) vc.timeScale().setVisibleLogicalRange(savedRange);
    }

    // ── RSI sub-panel ──────────────────────────────────────────────────────────────
    let rsiC: LCChart | null = null;
    if (ind.has("rsi") && rsiRef_.current) {
      rsiC = LightweightCharts.createChart(rsiRef_.current, {
        ...makeChartOptions(),
        timeScale: { visible: false },
        rightPriceScale: {
          borderColor: COLORS.gridline,
          scaleMargins: { top: 0.1, bottom: 0.1 },
        },
      });
      rsiChart.current = rsiC;
      const rsiSeries = rsiC.addLineSeries({
        color: COLORS.maYellow,
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: true,
        title: "RSI",
      });
      rsiSeries.setData(filterNonNull(times, calcRSI(closes)));
      rsiSeries.createPriceLine({
        price: 70,
        color: COLORS.red,
        lineWidth: 1,
        lineStyle: 2,
        axisLabelVisible: true,
        title: "OB",
      });
      rsiSeries.createPriceLine({
        price: 30,
        color: COLORS.green,
        lineWidth: 1,
        lineStyle: 2,
        axisLabelVisible: true,
        title: "OS",
      });
      rsiSeries.createPriceLine({
        price: 50,
        color: COLORS.pivot,
        lineWidth: 1,
        lineStyle: 1,
        axisLabelVisible: false,
        title: "",
      });
      if (savedRange) rsiC.timeScale().setVisibleLogicalRange(savedRange);
    }

    // ── MACD sub-panel ──────────────────────────────────────────────────────────────
    let macdC: LCChart | null = null;
    if (ind.has("macd") && macdRef_.current) {
      macdC = LightweightCharts.createChart(macdRef_.current, {
        ...makeChartOptions(),
        timeScale: { visible: false },
        rightPriceScale: {
          borderColor: COLORS.gridline,
          scaleMargins: { top: 0.2, bottom: 0.2 },
        },
      });
      macdChart.current = macdC;
      const { macdLine, signalLine, histogram } = calcMACD(closes);

      const macdLS = macdC.addLineSeries({
        color: COLORS.maBlue,
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
        title: "MACD",
      });
      const sigLS = macdC.addLineSeries({
        color: COLORS.red,
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
        title: "Signal",
      });
      const histS = macdC.addHistogramSeries({
        priceScaleId: "",
        priceFormat: { type: "price", precision: 2, minMove: 0.01 },
      });
      histS
        .priceScale()
        .applyOptions({ scaleMargins: { top: 0.2, bottom: 0.2 } });

      macdLS.setData(filterNonNull(times, macdLine));
      sigLS.setData(filterNonNull(times, signalLine));

      const histData: HistoPoint[] = [];
      for (let i = 0; i < times.length; i++) {
        const v = histogram[i];
        if (v !== null)
          histData.push({
            time: times[i],
            value: v,
            color: v >= 0 ? COLORS.greenDim : COLORS.redDim,
          });
      }
      histS.setData(histData);
      if (savedRange) macdC.timeScale().setVisibleLogicalRange(savedRange);
    }

    // ── ATR sub-panel ──────────────────────────────────────────────────────────────
    let atrC: LCChart | null = null;
    if (ind.has("atr") && atrRef.current) {
      atrC = LightweightCharts.createChart(atrRef.current, {
        ...makeChartOptions(),
        timeScale: { visible: false },
        rightPriceScale: { borderColor: COLORS.gridline },
      });
      atrChart.current = atrC;
      const atrSeries = atrC.addLineSeries({
        color: COLORS.maOrange,
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: true,
        title: "ATR",
      });
      atrSeries.setData(filterNonNull(times, calcATR(highs, lows, closes)));
      if (savedRange) atrC.timeScale().setVisibleLogicalRange(savedRange);
    }

    setupSync([mc, vc, rsiC, macdC, atrC]);

    return () => destroyCharts();
  }, [candles, activeIndicators, lcReady, destroyCharts, setupSync]);

  // ── ResizeObserver ───────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!chartAreaRef.current) return;
    const domRefs = [mainRef, volRef, rsiRef_, macdRef_, atrRef];
    const chartRefs = [mainChart, volChart, rsiChart, macdChart, atrChart];

    const ro = new ResizeObserver(() => {
      for (let i = 0; i < domRefs.length; i++) {
        const chart = chartRefs[i].current;
        const el = domRefs[i].current;
        if (chart && el) chart.resize(el.clientWidth, el.clientHeight);
      }
    });
    ro.observe(chartAreaRef.current);
    return () => ro.disconnect();
  }, []);

  // ── Indicator toggle ──────────────────────────────────────────────────────────────
  const toggleIndicator = (key: string) => {
    setActiveIndicators((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const showVol = activeIndicators.has("vol");
  const showRSI = activeIndicators.has("rsi");
  const showMACD = activeIndicators.has("macd");
  const showATR = activeIndicators.has("atr");

  const fmtPrice = (p: number) =>
    p > 0
      ? p.toLocaleString("en-US", {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })
      : "—";
  const fmtPct = (p: number) => `${p >= 0 ? "+" : ""}${p.toFixed(2)}%`;
  const fmtVol = (v: number) => {
    if (v > 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
    if (v > 1_000) return `${(v / 1_000).toFixed(2)}K`;
    return v.toFixed(2);
  };

  return (
    <div
      className="flex flex-col h-screen overflow-hidden"
      style={{ background: COLORS.bg }}
    >
      {/* ─── Header ──────────────────────────────────────────────────────────────────── */}
      <header
        data-ocid="header.panel"
        className="flex items-center gap-4 px-4 border-b shrink-0"
        style={{
          height: 56,
          borderColor: COLORS.gridline,
          background: COLORS.panel,
        }}
      >
        <div className="flex items-center gap-2">
          <div
            className="flex items-center justify-center w-7 h-7 rounded-sm font-bold text-xs"
            style={{ background: COLORS.yellow, color: COLORS.bg }}
          >
            ₿
          </div>
          <div>
            <div
              className="font-semibold text-sm"
              style={{ color: COLORS.text }}
            >
              BTC/USDT PERP
            </div>
            <div className="text-xs" style={{ color: COLORS.textMuted }}>
              Binance Futures
            </div>
          </div>
        </div>

        <div className="w-px h-8" style={{ background: COLORS.gridline }} />

        <div>
          <div
            className="font-bold text-xl tabular-nums"
            style={{
              color: priceInfo.changePct >= 0 ? COLORS.green : COLORS.red,
            }}
          >
            {fmtPrice(priceInfo.price)}
          </div>
          <div
            className="text-xs tabular-nums"
            style={{
              color: priceInfo.changePct >= 0 ? COLORS.green : COLORS.red,
            }}
          >
            {fmtPrice(Math.abs(priceInfo.change))} {fmtPct(priceInfo.changePct)}
          </div>
        </div>

        <div className="w-px h-8" style={{ background: COLORS.gridline }} />

        <div className="hidden sm:flex gap-6">
          {[
            { label: "24h High", value: fmtPrice(priceInfo.high24h) },
            { label: "24h Low", value: fmtPrice(priceInfo.low24h) },
            { label: "Volume", value: fmtVol(priceInfo.volume24h) },
          ].map(({ label, value }) => (
            <div key={label}>
              <div className="text-xs" style={{ color: COLORS.textMuted }}>
                {label}
              </div>
              <div
                className="text-xs font-medium tabular-nums"
                style={{ color: COLORS.text }}
              >
                {value}
              </div>
            </div>
          ))}
        </div>

        <div className="flex-1" />

        <div className="flex items-center gap-1.5">
          <div
            className="w-2 h-2 rounded-full"
            style={{
              background:
                wsStatus === "connected"
                  ? COLORS.green
                  : wsStatus === "connecting"
                    ? COLORS.yellow
                    : COLORS.red,
              boxShadow:
                wsStatus === "connected" ? `0 0 6px ${COLORS.green}` : "none",
            }}
          />
          <span className="text-xs" style={{ color: COLORS.textMuted }}>
            {wsStatus === "connected"
              ? "Live"
              : wsStatus === "connecting"
                ? "Connecting…"
                : "Offline"}
          </span>
          {wsStatus === "connected" && latency > 0 && (
            <span className="text-xs" style={{ color: COLORS.textMuted }}>
              {latency}ms
            </span>
          )}
        </div>
      </header>

      {/* ─── Toolbar ────────────────────────────────────────────────────────────────── */}
      <div
        data-ocid="toolbar.panel"
        className="flex items-center gap-2 px-3 border-b shrink-0 overflow-x-auto"
        style={{
          height: 40,
          borderColor: COLORS.gridline,
          background: COLORS.panel,
        }}
      >
        <div className="flex items-center gap-1">
          {TIMEFRAMES.map((tf) => (
            <button
              key={tf.value}
              type="button"
              data-ocid={`toolbar.${tf.value}.tab`}
              onClick={() => setTimeframe(tf.value)}
              className="px-2.5 py-0.5 rounded text-xs font-medium transition-colors"
              style={{
                background:
                  timeframe === tf.value ? `${COLORS.yellow}22` : "transparent",
                color:
                  timeframe === tf.value ? COLORS.yellow : COLORS.textMuted,
                border: `1px solid ${
                  timeframe === tf.value ? COLORS.yellow : "transparent"
                }`,
              }}
            >
              {tf.label}
            </button>
          ))}
        </div>

        <div className="w-px h-5" style={{ background: COLORS.gridline }} />

        <div className="flex items-center gap-1">
          {INDICATOR_CHIPS.map(({ key, label }) => (
            <button
              key={key}
              type="button"
              data-ocid={`toolbar.${key}.toggle`}
              onClick={() => toggleIndicator(key)}
              className="px-2.5 py-0.5 rounded text-xs font-medium transition-colors"
              style={{
                background: activeIndicators.has(key)
                  ? `${COLORS.maBlue}33`
                  : "transparent",
                color: activeIndicators.has(key)
                  ? COLORS.text
                  : COLORS.textMuted,
                border: `1px solid ${
                  activeIndicators.has(key) ? COLORS.maBlue : COLORS.gridline
                }`,
              }}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="w-px h-5" style={{ background: COLORS.gridline }} />

        {/* Signals toggle */}
        <button
          type="button"
          data-ocid="toolbar.signals.toggle"
          onClick={() => setShowSignals((v) => !v)}
          className="px-2.5 py-0.5 rounded text-xs font-medium transition-colors"
          style={{
            background: showSignals ? `${COLORS.yellow}22` : "transparent",
            color: showSignals ? COLORS.yellow : COLORS.textMuted,
            border: `1px solid ${
              showSignals ? COLORS.yellow : COLORS.gridline
            }`,
          }}
        >
          ⚡ Signals
        </button>
      </div>

      {/* ─── Chart area + signals panel ─────────────────────────────────────────────── */}
      <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
        {/* Top: charts */}
        <div
          ref={chartAreaRef}
          className="flex-1 flex flex-col min-h-0 overflow-hidden relative min-w-0"
        >
          {isLoading && (
            <div
              data-ocid="chart.loading_state"
              className="absolute inset-0 z-10 flex items-center justify-center"
              style={{ background: `${COLORS.bg}CC` }}
            >
              <div className="flex flex-col items-center gap-3">
                <div
                  className="w-8 h-8 rounded-full border-2 animate-spin"
                  style={{
                    borderColor: `${COLORS.yellow} transparent transparent transparent`,
                  }}
                />
                <span className="text-xs" style={{ color: COLORS.textMuted }}>
                  Loading chart data…
                </span>
              </div>
            </div>
          )}

          <div
            ref={mainRef}
            data-ocid="chart.canvas_target"
            className="flex-1 min-h-0 w-full"
          />

          {showVol && (
            <div
              className="w-full shrink-0 relative"
              style={{ height: 80, borderTop: `1px solid ${COLORS.gridline}` }}
            >
              <span
                className="absolute top-1 left-2 text-xs z-10"
                style={{ color: COLORS.textMuted }}
              >
                Volume
              </span>
              <div ref={volRef} className="w-full h-full" />
            </div>
          )}

          {showRSI && (
            <div
              className="w-full shrink-0 relative"
              style={{ height: 100, borderTop: `1px solid ${COLORS.gridline}` }}
            >
              <span
                className="absolute top-1 left-2 text-xs z-10"
                style={{ color: COLORS.textMuted }}
              >
                RSI (14)
              </span>
              <div ref={rsiRef_} className="w-full h-full" />
            </div>
          )}

          {showMACD && (
            <div
              className="w-full shrink-0 relative"
              style={{ height: 100, borderTop: `1px solid ${COLORS.gridline}` }}
            >
              <span
                className="absolute top-1 left-2 text-xs z-10"
                style={{ color: COLORS.textMuted }}
              >
                MACD (12,26,9)
              </span>
              <div ref={macdRef_} className="w-full h-full" />
            </div>
          )}

          {showATR && (
            <div
              className="w-full shrink-0 relative"
              style={{ height: 80, borderTop: `1px solid ${COLORS.gridline}` }}
            >
              <span
                className="absolute top-1 left-2 text-xs z-10"
                style={{ color: COLORS.textMuted }}
              >
                ATR (14)
              </span>
              <div ref={atrRef} className="w-full h-full" />
            </div>
          )}
        </div>

        {/* Bottom: scalping panel */}
        {showSignals && <ScalpingPanel signals={signals} />}
      </div>

      {/* ─── Footer ──────────────────────────────────────────────────────────────────── */}
      <footer
        data-ocid="footer.panel"
        className="flex items-center justify-between px-4 shrink-0 border-t"
        style={{
          height: 28,
          borderColor: COLORS.gridline,
          background: COLORS.panel,
        }}
      >
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1.5">
            <div
              className="w-1.5 h-1.5 rounded-full"
              style={{
                background:
                  wsStatus === "connected"
                    ? COLORS.green
                    : wsStatus === "connecting"
                      ? COLORS.yellow
                      : COLORS.red,
              }}
            />
            <span className="text-xs" style={{ color: COLORS.textMuted }}>
              {wsStatus === "connected"
                ? `Connected · ${latency}ms`
                : wsStatus === "connecting"
                  ? "Connecting to Binance…"
                  : "Disconnected"}
            </span>
          </div>
          <span className="text-xs" style={{ color: COLORS.gridline }}>
            |
          </span>
          <span className="text-xs" style={{ color: COLORS.textMuted }}>
            BTC/USDT · Binance Futures
          </span>
        </div>
        <a
          href={`https://caffeine.ai?utm_source=caffeine-footer&utm_medium=referral&utm_content=${encodeURIComponent(window.location.hostname)}`}
          target="_blank"
          rel="noopener noreferrer"
          className="text-xs hover:opacity-80 transition-opacity"
          style={{ color: COLORS.textMuted }}
        >
          Built with ♥ using caffeine.ai
        </a>
      </footer>
    </div>
  );
}
