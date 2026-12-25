import { withCache } from "../cache";
import type { DailyIvPoint, DailySpotCandle, DeriveHistoricalTrade } from "../types";
import { solveImpliedVol } from "../engine/black-scholes";

const YAHOO_SYMBOL_MAP: Record<string, string> = {
  NVDA: "NVDA",
  US100: "^NDX",
  US500: "^GSPC",
  TSLA: "TSLA",
  GOOGL: "GOOGL",
  AAPL: "AAPL",
  AMZN: "AMZN",
  META: "META",
  MSTR: "MSTR",
  AMD: "AMD",
  XAUT: "GC=F",
  WTI: "CL=F",
  SOL: "SOL-USD",
  XRP: "XRP-USD",
  ADA: "ADA-USD",
  ZEC: "ZEC-USD",
};

export async function fetchDeribitDvol(
  currency: "BTC" | "ETH",
  days = 730,
  forceRefresh = false
): Promise<DailyIvPoint[]> {
  return withCache(
    `deribit_dvol_${currency}_${days}d_v1`,
    6 * 60 * 60 * 1000,
    async () => {
      const endMs = Date.now();
      const startMs = endMs - days * 86400 * 1000;
      const url = `https://www.deribit.com/api/v2/public/get_volatility_index_data?currency=${currency}&start_timestamp=${startMs}&end_timestamp=${endMs}&resolution=1D`;
      const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error(`Deribit DVOL HTTP ${res.status}`);
      const json = (await res.json()) as {
        result?: { data?: Array<[number, number, number, number, number]> };
      };
      const rows = json.result?.data ?? [];
      const byDate = new Map<string, DailyIvPoint>();

      for (const [tsMs, , , , closeVol] of rows) {
        if (!(closeVol > 0)) continue;
        const date = new Date(tsMs).toISOString().slice(0, 10);
        byDate.set(date, {
          date,
          iv: closeVol / 100,
          source: "deribit_dvol",
        });
      }

      return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
    },
    forceRefresh
  );
}

export async function fetchYahooSpotCandles(
  currency: string,
  days = 730,
  forceRefresh = false
): Promise<DailySpotCandle[]> {
  const yahooSym = YAHOO_SYMBOL_MAP[currency];
  if (!yahooSym) return [];

  return withCache(
    `yahoo_spot_${currency}_${days}d_v1`,
    6 * 60 * 60 * 1000,
    async () => {
      const range = days > 365 ? "2y" : "1y";
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
        yahooSym
      )}?range=${range}&interval=1d`;
      const res = await fetch(url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
        },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) return [];
      const json = (await res.json()) as {
        chart?: {
          result?: Array<{
            timestamp?: number[];
            indicators?: {
              quote?: Array<{
                open?: Array<number | null>;
                high?: Array<number | null>;
                low?: Array<number | null>;
                close?: Array<number | null>;
              }>;
            };
          }>;
        };
      };

      const item = json.chart?.result?.[0];
      const timestamps = item?.timestamp ?? [];
      const q = item?.indicators?.quote?.[0];
      if (!q || timestamps.length === 0) return [];

      const raw: DailySpotCandle[] = [];
      for (let i = 0; i < timestamps.length; i++) {
        const close = q.close?.[i];
        if (!close || !Number.isFinite(close) || close <= 0) continue;
        const ts = timestamps[i];
        const date = new Date(ts * 1000).toISOString().slice(0, 10);
        raw.push({
          date,
          timestamp: ts,
          open: q.open?.[i] ?? close,
          high: q.high?.[i] ?? close,
          low: q.low?.[i] ?? close,
          close,
          source: "yahoo",
        });
      }

      // Forward-fill weekends/holidays so daily series aligns cleanly with Derive 24/7 calendar
      if (raw.length === 0) return [];
      raw.sort((a, b) => a.date.localeCompare(b.date));
      const filled: DailySpotCandle[] = [];
      const rawMap = new Map(raw.map((c) => [c.date, c]));
      const startDate = new Date(`${raw[0].date}T00:00:00Z`);
      const endDate = new Date(`${raw[raw.length - 1].date}T00:00:00Z`);
      let lastCandle = raw[0];

      for (let d = new Date(startDate); d <= endDate; d.setUTCDate(d.getUTCDate() + 1)) {
        const dateStr = d.toISOString().slice(0, 10);
        const found = rawMap.get(dateStr);
        if (found) {
          lastCandle = found;
          filled.push(found);
        } else {
          filled.push({
            date: dateStr,
            timestamp: Math.floor(d.getTime() / 1000),
            open: lastCandle.close,
            high: lastCandle.close,
            low: lastCandle.close,
            close: lastCandle.close,
            source: "yahoo",
          });
        }
      }

      return filled;
    },
    forceRefresh
  );
}

/**
 * Merges Derive index candles (preferred whenever present) with Yahoo Finance multi-year fallback
 * so RWA markets like NVDA/US100/TSLA can be stress-tested over 1-2 full years.
 */
export function mergeSpotCandles(
  deriveCandles: DailySpotCandle[],
  yahooCandles: DailySpotCandle[]
): DailySpotCandle[] {
  const byDate = new Map<string, DailySpotCandle>();
  for (const c of yahooCandles) {
    byDate.set(c.date, c);
  }
  for (const c of deriveCandles) {
    // Derive spot takes priority wherever available
    byDate.set(c.date, c);
  }
  return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Builds a complete daily IV series across the entire spot candle range:
 * 1. Deribit DVOL if BTC/ETH
 * 2. Real implied volatility inverted from Derive historical option trades where present
 * 3. Rolling 21-day realized volatility scaled by live Derive IV/RV variance risk premium
 */
export function buildDailyIvSeries(
  spotCandles: DailySpotCandle[],
  dvolSeries: DailyIvPoint[],
  deriveTrades: DeriveHistoricalTrade[],
  liveAtmIv: number
): DailyIvPoint[] {
  if (spotCandles.length === 0) return [];

  const dvolMap = new Map(dvolSeries.map((p) => [p.date, p]));

  // Compute daily median IV from Derive historical trades near ATM
  const tradeIvsByDate = new Map<string, number[]>();
  for (const tr of deriveTrades) {
    const expMs = Date.UTC(
      Number(tr.expiryDate.slice(0, 4)),
      Number(tr.expiryDate.slice(4, 6)) - 1,
      Number(tr.expiryDate.slice(6, 8)),
      8,
      0,
      0
    );
    const tauYears = (expMs - tr.timestampMs) / (365 * 86400 * 1000);
    if (tauYears < 1 / 365 || tauYears > 180 / 365) continue;
    const moneyness = Math.abs(tr.strike - tr.indexPrice) / tr.indexPrice;
    if (moneyness > 0.25) continue;

    const iv = solveImpliedVol(
      tr.markPrice,
      tr.indexPrice,
      tr.strike,
      tauYears,
      0,
      tr.optionType
    );
    if (iv && iv > 0.08 && iv < 3.5) {
      const arr = tradeIvsByDate.get(tr.date) ?? [];
      arr.push(iv);
      tradeIvsByDate.set(tr.date, arr);
    }
  }

  // Rolling 21D log-return realized volatility
  const logReturns: number[] = [0];
  for (let i = 1; i < spotCandles.length; i++) {
    const prev = spotCandles[i - 1].close;
    const cur = spotCandles[i].close;
    logReturns.push(prev > 0 && cur > 0 ? Math.log(cur / prev) : 0);
  }

  const rv21: number[] = [];
  for (let i = 0; i < spotCandles.length; i++) {
    const start = Math.max(1, i - 20);
    const slice = logReturns.slice(start, i + 1);
    if (slice.length < 5) {
      rv21.push(liveAtmIv);
      continue;
    }
    const mean = slice.reduce((a, b) => a + b, 0) / slice.length;
    const variance = slice.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, slice.length - 1);
    const annVol = Math.sqrt(variance * 365);
    rv21.push(Math.max(0.12, Math.min(2.5, annVol)));
  }

  // Calibrate IV / RV multiplier against today's real live Derive ATM IV
  const latestRv = rv21[rv21.length - 1] || liveAtmIv;
  const vrpMultiplier =
    latestRv > 0.05 ? Math.max(0.95, Math.min(1.45, liveAtmIv / latestRv)) : 1.15;

  const result: DailyIvPoint[] = [];
  for (let i = 0; i < spotCandles.length; i++) {
    const date = spotCandles[i].date;
    const trIvs = tradeIvsByDate.get(date);
    if (trIvs && trIvs.length >= 2) {
      trIvs.sort((a, b) => a - b);
      result.push({
        date,
        iv: trIvs[Math.floor(trIvs.length / 2)],
        source: "derive_trades",
      });
      continue;
    }
    const dvol = dvolMap.get(date);
    if (dvol) {
      result.push(dvol);
      continue;
    }
    result.push({
      date,
      iv: Math.max(0.12, Math.min(2.5, rv21[i] * vrpMultiplier)),
      source: "realized_calibrated",
    });
  }

  return result;
}
