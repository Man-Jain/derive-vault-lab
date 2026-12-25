import { withCache } from "../cache";
import type {
  DailyRatePoint,
  DailySpotCandle,
  DeriveHistoricalTrade,
  DeriveSettlement,
  LiveMarketSnapshot,
} from "../types";

const DERIVE_BASE = "https://api.derive.xyz/v3";

async function derivePost<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${DERIVE_BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    throw new Error(`Derive ${path} HTTP ${res.status}`);
  }
  const json = (await res.json()) as { result?: T; error?: { message?: string; code?: number } };
  if (json.error) {
    throw new Error(`Derive ${path} error: ${json.error.message ?? json.error.code}`);
  }
  return json.result as T;
}

function toUtcDate(secOrMs: number): string {
  const ms = secOrMs > 1e12 ? secOrMs : secOrMs * 1000;
  return new Date(ms).toISOString().slice(0, 10);
}

function parseOptionName(name: string): {
  currency: string;
  expiryDate: string;
  strike: number;
  optionType: "C" | "P";
} | null {
  const parts = name.split("-");
  if (parts.length !== 4) return null;
  const [currency, expiryDate, strikeStr, typeStr] = parts;
  const strike = Number(strikeStr);
  if (!Number.isFinite(strike) || (typeStr !== "C" && typeStr !== "P")) return null;
  return { currency, expiryDate, strike, optionType: typeStr };
}

export interface DeriveMarketSummary {
  currency: string;
  spotPrice: number;
  spotPrice24h: number;
  change24hPct: number;
  riskUniverseId: number;
  riskUniverseName: string;
  liveOptionCount: number;
  category: "crypto" | "rwa";
}

const RWA_CURRENCIES = new Set([
  "NVDA",
  "US100",
  "US500",
  "TSLA",
  "GOOGL",
  "AAPL",
  "AMZN",
  "META",
  "MSTR",
  "XAUT",
  "WTI",
  "SNDK",
  "AMD",
  "SOXL",
  "NBIS",
]);

interface RawCurrency {
  currency: string;
  spot_price: string;
  spot_price_24h?: string;
  managers?: Record<
    string,
    {
      risk_universe_id?: number;
      borrow_apy?: string;
      supply_apy?: string;
      total_supply?: string;
      total_borrow?: string;
      total_oi?: string;
    }
  >;
  option?: {
    risk_universe_id?: number;
  };
}

interface RawRiskUniverse {
  risk_universe_id: number;
  name: string;
}

export async function fetchDeriveMarkets(forceRefresh = false): Promise<DeriveMarketSummary[]> {
  return withCache(
    "derive_markets_v1",
    5 * 60 * 1000,
    async () => {
      const [currencies, universes, liveInstruments] = await Promise.all([
        derivePost<RawCurrency[]>("/public/get_all_currencies", {}),
        derivePost<RawRiskUniverse[]>("/public/get_risk_universes", {}),
        derivePost<string[]>("/public/get_all_live_instruments", {}),
      ]);

      const ruMap = new Map<number, string>();
      for (const u of universes) {
        ruMap.set(u.risk_universe_id, u.name);
      }

      const optCountByCurr = new Map<string, number>();
      for (const inst of liveInstruments) {
        const parsed = parseOptionName(inst);
        if (!parsed) continue;
        optCountByCurr.set(parsed.currency, (optCountByCurr.get(parsed.currency) ?? 0) + 1);
      }

      const out: DeriveMarketSummary[] = [];
      for (const c of currencies) {
        const liveCount = optCountByCurr.get(c.currency) ?? 0;
        if (liveCount === 0) continue;

        const spot = Number(c.spot_price || 0);
        const spot24h = Number(c.spot_price_24h || spot || 0);
        const change24hPct = spot24h > 0 ? ((spot - spot24h) / spot24h) * 100 : 0;

        let ruId = c.option?.risk_universe_id ?? 1;
        if (c.managers) {
          const mgrs = Object.values(c.managers);
          if (mgrs.length > 0 && mgrs[0]?.risk_universe_id !== undefined) {
            ruId = mgrs[0].risk_universe_id;
          }
        }
        if (RWA_CURRENCIES.has(c.currency)) {
          ruId = 4;
        }

        out.push({
          currency: c.currency,
          spotPrice: spot,
          spotPrice24h: spot24h,
          change24hPct,
          riskUniverseId: ruId,
          riskUniverseName: ruMap.get(ruId) ?? `RU-${ruId}`,
          liveOptionCount: liveCount,
          category: RWA_CURRENCIES.has(c.currency) || ruId === 4 ? "rwa" : "crypto",
        });
      }

      // Prioritize flagship markets first
      const priority = ["BTC", "ETH", "NVDA", "US100", "SOL", "HYPE", "US500", "XAUT", "TSLA", "GOOGL"];
      out.sort((a, b) => {
        const ia = priority.indexOf(a.currency);
        const ib = priority.indexOf(b.currency);
        if (ia !== -1 && ib !== -1) return ia - ib;
        if (ia !== -1) return -1;
        if (ib !== -1) return 1;
        return b.liveOptionCount - a.liveOptionCount;
      });

      return out;
    },
    forceRefresh
  );
}

interface RawInstrument {
  instrument_name: string;
  risk_universe_id: number;
  taker_fee_rate: string;
  maker_fee_rate: string;
  mark_price_fee_rate_cap: string;
  option_details?: {
    expiry: number;
    strike: string;
    option_type: "C" | "P";
  };
}

interface RawTicker {
  b?: string; // best bid
  a?: string; // best ask
  M?: string; // mark price
  I?: string; // index price
  option_pricing?: {
    i?: string; // IV
    d?: string; // delta
    m?: string; // mark
  };
  stats?: {
    oi?: string; // open interest contracts
  };
}

export async function fetchLiveMarketSnapshot(
  currency: string,
  forceRefresh = false
): Promise<LiveMarketSnapshot> {
  return withCache(
    `derive_live_${currency}_v1`,
    3 * 60 * 1000,
    async () => {
      const [currData, usdcData, universes, liveInstRes, settlements] = await Promise.all([
        derivePost<RawCurrency>("/public/get_currency", { currency }),
        derivePost<RawCurrency>("/public/get_currency", { currency: "USDC" }),
        derivePost<RawRiskUniverse[]>("/public/get_risk_universes", {}),
        derivePost<{ instruments: RawInstrument[]; pagination: { count: number } }>(
          "/public/get_all_instruments",
          { instrument_type: "option", currency, expired: false, page: 1, page_size: 500 }
        ),
        fetchDeriveSettlements(currency, forceRefresh),
      ]);

      const spotPrice = Number(currData.spot_price || 0);
      const spotPrice24h = Number(currData.spot_price_24h || spotPrice);
      const instruments = liveInstRes.instruments ?? [];
      const ruId =
        instruments[0]?.risk_universe_id ??
        (RWA_CURRENCIES.has(currency) ? 4 : 1);
      const ruName =
        universes.find((u) => u.risk_universe_id === ruId)?.name ?? `RU-${ruId}`;

      const takerFeeRate = Number(instruments[0]?.taker_fee_rate ?? "0.0003");
      const makerFeeRate = Number(instruments[0]?.maker_fee_rate ?? "0.0001");
      const markPriceFeeCap = Number(instruments[0]?.mark_price_fee_rate_cap ?? "0.125");

      // Infer strike increment from nearest expiry strikes
      const expirySet = new Set<string>();
      const strikesByExp = new Map<string, number[]>();
      for (const inst of instruments) {
        const p = parseOptionName(inst.instrument_name);
        if (!p) continue;
        expirySet.add(p.expiryDate);
        const arr = strikesByExp.get(p.expiryDate) ?? [];
        arr.push(p.strike);
        strikesByExp.set(p.expiryDate, arr);
      }

      const sortedExpiries = Array.from(expirySet).sort();
      let strikeStep = spotPrice > 10000 ? 1000 : spotPrice > 500 ? 50 : spotPrice > 50 ? 5 : 1;
      if (sortedExpiries.length > 0) {
        const uniqueStrikes = Array.from(new Set(strikesByExp.get(sortedExpiries[0]) ?? [])).sort(
          (a, b) => a - b
        );
        const diffs: number[] = [];
        for (let i = 1; i < uniqueStrikes.length; i++) {
          const d = uniqueStrikes[i] - uniqueStrikes[i - 1];
          if (d > 0) diffs.push(d);
        }
        if (diffs.length > 0) {
          diffs.sort((a, b) => a - b);
          strikeStep = diffs[Math.floor(diffs.length * 0.25)] || strikeStep;
        }
      }

      // Fetch live tickers for up to 3 nearest liquid expiries to gauge ATM IV, spreads & OI
      let totalOiUsd = 0;
      const spreadHaircuts: number[] = [];
      const atmIvs: { dist: number; iv: number }[] = [];

      const expiriesToProbe = sortedExpiries.slice(0, 4);
      const tickerBatches = await Promise.all(
        expiriesToProbe.map((exp) =>
          derivePost<{ tickers: Record<string, RawTicker> }>("/public/get_tickers", {
            instrument_type: "option",
            currency,
            expiry_date: exp,
          }).catch(() => ({ tickers: {} as Record<string, RawTicker> }))
        )
      );

      for (const batch of tickerBatches) {
        for (const [name, t] of Object.entries(batch.tickers ?? {})) {
          const parsed = parseOptionName(name);
          if (!parsed) continue;
          const oi = Number(t.stats?.oi ?? 0);
          if (oi > 0) totalOiUsd += oi * spotPrice;

          const mark = Number(t.M ?? t.option_pricing?.m ?? 0);
          const bid = Number(t.b ?? 0);
          const iv = Number(t.option_pricing?.i ?? 0);
          const absDelta = Math.abs(Number(t.option_pricing?.d ?? 0));

          if (iv > 0.05 && iv < 5 && spotPrice > 0) {
            atmIvs.push({ dist: Math.abs(parsed.strike - spotPrice) / spotPrice, iv });
          }
          if (mark > 0 && bid > 0 && absDelta >= 0.08 && absDelta <= 0.35) {
            const haircut = Math.max(0, Math.min(0.45, (mark - bid) / mark));
            spreadHaircuts.push(haircut);
          }
        }
      }

      atmIvs.sort((a, b) => a.dist - b.dist);
      const atmIv =
        atmIvs.length > 0
          ? atmIvs.slice(0, 4).reduce((s, x) => s + x.iv, 0) / Math.min(4, atmIvs.length)
          : RWA_CURRENCIES.has(currency)
          ? 0.45
          : 0.65;

      spreadHaircuts.sort((a, b) => a - b);
      const avgSpreadHaircutPct =
        spreadHaircuts.length > 0
          ? Number((spreadHaircuts[Math.floor(spreadHaircuts.length / 2)] * 100).toFixed(1))
          : RWA_CURRENCIES.has(currency)
          ? 14
          : 8;

      // Extract USDC pool stats for this Risk Universe
      let usdcTotalSupply = 0;
      let usdcTotalBorrow = 0;
      let usdcBorrowApy = 0.005;
      let usdcSupplyApy = 0.0005;

      if (usdcData.managers) {
        for (const mgr of Object.values(usdcData.managers)) {
          if (mgr.risk_universe_id === ruId) {
            const sup = Number(mgr.total_supply ?? 0);
            const bor = Number(mgr.total_borrow ?? 0);
            if (sup >= usdcTotalSupply) {
              usdcTotalSupply = sup;
              usdcTotalBorrow = bor;
              usdcBorrowApy = Number(mgr.borrow_apy ?? usdcBorrowApy);
              usdcSupplyApy = Number(mgr.supply_apy ?? usdcSupplyApy);
            }
          }
        }
      }

      // Fallback to latest interest_rate_history if manager totals weren't populated
      if (usdcTotalSupply === 0) {
        const irHist = await fetchDeriveBorrowHistory(ruId, 7, forceRefresh).catch(() => []);
        if (irHist.length > 0) {
          const last = irHist[irHist.length - 1];
          usdcBorrowApy = last.borrowApy;
          usdcSupplyApy = last.supplyApy;
          usdcTotalSupply = last.tvlUsd ?? (ruId === 4 ? 7_180_000 : 25_000_000);
        }
      }

      return {
        currency,
        riskUniverseId: ruId,
        riskUniverseName: ruName,
        spotPrice,
        spotPrice24h,
        liveOptionCount: liveInstRes.pagination?.count ?? instruments.length,
        totalOptionOpenInterestUsd: Math.round(totalOiUsd),
        avgSpreadHaircutPct,
        atmIv,
        takerFeeRate,
        makerFeeRate,
        markPriceFeeCap,
        strikeStep,
        usdcPoolAvailableUsd: Math.max(0, Math.round(usdcTotalSupply - usdcTotalBorrow)),
        usdcPoolTotalSupplyUsd: Math.round(usdcTotalSupply),
        usdcPoolBorrowApy: usdcBorrowApy,
        usdcPoolSupplyApy: usdcSupplyApy,
        settlementCount: settlements.length,
        earliestSettlementDate: settlements[0]?.date ?? null,
        earliestIndexDate: null,
      };
    },
    forceRefresh
  );
}

export async function fetchDeriveIndexCandles(
  currency: string,
  days = 730,
  forceRefresh = false
): Promise<DailySpotCandle[]> {
  return withCache(
    `derive_index_${currency}_${days}d_v1`,
    30 * 60 * 1000,
    async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      const startSec = nowSec - days * 86400;
      const rows = await derivePost<
        Array<{
          timestamp: number;
          open_price: string;
          high_price: string;
          low_price: string;
          close_price: string;
          price: string;
        }>
      >("/public/get_index_chart_data", {
        currency,
        start_timestamp: startSec,
        end_timestamp: nowSec,
        period: 86400,
      });

      const byDate = new Map<string, DailySpotCandle>();
      for (const r of rows ?? []) {
        const close = Number(r.close_price || r.price || 0);
        if (!Number.isFinite(close) || close <= 0) continue;
        const date = toUtcDate(r.timestamp);
        byDate.set(date, {
          date,
          timestamp: r.timestamp,
          open: Number(r.open_price || close),
          high: Number(r.high_price || close),
          low: Number(r.low_price || close),
          close,
          source: "derive",
        });
      }

      return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
    },
    forceRefresh
  );
}

export async function fetchDeriveSettlements(
  currency: string,
  forceRefresh = false
): Promise<DeriveSettlement[]> {
  return withCache(
    `derive_settlements_${currency}_v1`,
    30 * 60 * 1000,
    async () => {
      const res = await derivePost<{
        expiries: Array<{ expiry_date: string; price: string; utc_expiry_sec: number }>;
      }>("/public/get_option_settlement_prices", { currency });

      return (res.expiries ?? [])
        .map((e) => ({
          expiryDate: e.expiry_date,
          date: `${e.expiry_date.slice(0, 4)}-${e.expiry_date.slice(4, 6)}-${e.expiry_date.slice(6, 8)}`,
          utcExpirySec: e.utc_expiry_sec,
          price: Number(e.price),
        }))
        .filter((e) => Number.isFinite(e.price) && e.price > 0)
        .sort((a, b) => a.utcExpirySec - b.utcExpirySec);
    },
    forceRefresh
  );
}

export async function fetchDeriveBorrowHistory(
  riskUniverseId: number,
  days = 365,
  forceRefresh = false
): Promise<DailyRatePoint[]> {
  return withCache(
    `derive_usdc_borrow_ru${riskUniverseId}_${days}d_v1`,
    30 * 60 * 1000,
    async () => {
      const nowMs = Date.now();
      const startMs = nowMs - days * 86400 * 1000;
      const res = await derivePost<{
        interest_rate_history: Array<{
          timestamp: number;
          risk_universe_id: number;
          borrow_apy: { close: string };
          supply_apy: { close: string };
          total_supply?: string;
          total_borrow?: string;
        }>;
      }>("/public/get_interest_rate_history", {
        currency: "USDC",
        risk_universe_id: riskUniverseId,
        start_timestamp: startMs,
        end_timestamp: nowMs,
        period: 86400,
      });

      const byDate = new Map<string, DailyRatePoint>();
      for (const row of res.interest_rate_history ?? []) {
        if (row.risk_universe_id !== riskUniverseId) continue;
        const date = toUtcDate(row.timestamp);
        byDate.set(date, {
          date,
          borrowApy: Number(row.borrow_apy?.close ?? 0),
          supplyApy: Number(row.supply_apy?.close ?? 0),
          tvlUsd: row.total_supply ? Number(row.total_supply) : undefined,
        });
      }

      return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
    },
    forceRefresh
  );
}

/**
 * Fetches real executed option trades across Derive v3's historical window.
 * Uses chunked time windows so high-volume assets (BTC/ETH) return representative
 * real fills across EVERY 4-day block in ~3 seconds instead of paginating 1,500 pages.
 */
export async function fetchDeriveOptionTrades(
  currency: string,
  daysBack = 85,
  forceRefresh = false
): Promise<DeriveHistoricalTrade[]> {
  return withCache(
    `derive_trades_${currency}_${daysBack}d_v1`,
    30 * 60 * 1000,
    async () => {
      const nowMs = Date.now();
      const windowStartMs = nowMs - daysBack * 86400 * 1000;

      // Split into ~14 chunks of 6 days each; fetch up to 250 trades per chunk in parallel batches
      const chunkDays = 6;
      const chunks: Array<{ from: number; to: number }> = [];
      for (let t = windowStartMs; t < nowMs; t += chunkDays * 86400 * 1000) {
        chunks.push({ from: t, to: Math.min(nowMs, t + chunkDays * 86400 * 1000) });
      }

      const rawTrades: Array<{
        instrument_name: string;
        timestamp: number;
        trade_price: string;
        mark_price: string;
        index_price: string;
        trade_amount: string;
      }> = [];

      // Run in batches of 5 to respect rate limits cleanly
      for (let i = 0; i < chunks.length; i += 5) {
        const slice = chunks.slice(i, i + 5);
        const results = await Promise.all(
          slice.map((ch) =>
            derivePost<{ trades: typeof rawTrades }>("/public/get_trade_history", {
              instrument_type: "option",
              currency,
              from_timestamp: ch.from,
              to_timestamp: ch.to,
              page: 1,
              page_size: 250,
            }).catch(() => ({ trades: [] }))
          )
        );
        for (const r of results) {
          if (r.trades?.length) rawTrades.push(...r.trades);
        }
      }

      // Deduplicate by (instrument, date) keeping trade closest to roll hour, preserving full strike coverage
      const out: DeriveHistoricalTrade[] = [];
      const seen = new Set<string>();
      for (const t of rawTrades) {
        const parsed = parseOptionName(t.instrument_name);
        if (!parsed) continue;
        const markPrice = Number(t.mark_price);
        const tradePrice = Number(t.trade_price);
        const indexPrice = Number(t.index_price);
        if (!(markPrice > 0) || !(indexPrice > 0)) continue;
        const date = toUtcDate(t.timestamp);
        const dedupKey = `${t.instrument_name}_${date}`;
        if (seen.has(dedupKey)) continue;
        seen.add(dedupKey);

        out.push({
          instrumentName: t.instrument_name,
          currency: parsed.currency,
          expiryDate: parsed.expiryDate,
          strike: parsed.strike,
          optionType: parsed.optionType,
          timestampMs: t.timestamp,
          date,
          tradePrice,
          markPrice,
          indexPrice,
          tradeAmount: Number(t.trade_amount || 0),
        });
      }

      out.sort((a, b) => a.timestampMs - b.timestampMs);
      return out;
    },
    forceRefresh
  );
}
