import { withCache } from "../cache";
import type { DailyRatePoint, DefiLlamaPoolMeta } from "../types";

const LLAMA_BASE = "https://yields.llama.fi";

export const FEATURED_STABLE_POOLS: DefiLlamaPoolMeta[] = [
  {
    pool: "66985a81-9c51-46ca-9977-42b4fe7bc6df",
    project: "ethena-usde",
    chain: "Ethereum",
    symbol: "SUSDE",
    apy: 5.07,
    apyBase: 5.07,
    tvlUsd: 812_000_000,
    label: "Ethena sUSDe (Ethereum)",
  },
  {
    pool: "b663ca59-c7e6-4435-ae4a-28d339ce6a15",
    project: "blackrock-buidl",
    chain: "Ethereum",
    symbol: "BUIDL",
    apy: 4.12,
    apyBase: 4.12,
    tvlUsd: 1_255_000_000,
    label: "[T-Bill] BlackRock BUIDL (Ethereum)",
  },
  {
    pool: "7436db9b-2872-46c8-81a2-da6baff902b7",
    project: "ondo-yield-assets",
    chain: "Ethereum",
    symbol: "OUSG",
    apy: 3.8,
    apyBase: 3.8,
    tvlUsd: 119_000_000,
    label: "[T-Bill] Ondo OUSG (Ethereum)",
  },
  {
    pool: "ac61ee82-2fe4-4f9b-a9cd-7fb33f598859",
    project: "ondo-yield-assets",
    chain: "Ethereum",
    symbol: "USDY",
    apy: 3.83,
    apyBase: 3.83,
    tvlUsd: 1_263_000_000,
    label: "[T-Bill] Ondo USDY (Ethereum)",
  },
  {
    pool: "448a64ff-06fd-4e56-b63c-03662ac39010",
    project: "circle-usyc",
    chain: "Ethereum",
    symbol: "USYC",
    apy: 3.57,
    apyBase: 3.57,
    tvlUsd: 17_700_000,
    label: "[T-Bill] Circle / Hashnote USYC (Ethereum)",
  },
  {
    pool: "e140f3b2-0327-46ea-93f5-88b17b0a0a16",
    project: "openeden-tbill",
    chain: "Ethereum",
    symbol: "TBILL",
    apy: 4.18,
    apyBase: 4.18,
    tvlUsd: 19_000_000,
    label: "[T-Bill] OpenEden TBILL (Ethereum)",
  },
  {
    pool: "ustreasury_tbills",
    project: "us-treasury",
    chain: "US Gov",
    symbol: "T-BILL",
    apy: 4.1,
    apyBase: 4.1,
    tvlUsd: 6_000_000_000,
    label: "[T-Bill] US Treasury Bills (Official US Gov 2Y+)",
  },
  {
    pool: "d8c4eff5-c8a9-46fc-a888-057c4c668e72",
    project: "sky-lending",
    chain: "Ethereum",
    symbol: "SUSDS",
    apy: 3.8,
    apyBase: 3.8,
    tvlUsd: 3_150_000_000,
    label: "Sky sUSDS Savings Rate (Ethereum)",
  },
  {
    pool: "aa70268e-4b52-42bf-a116-608b370f9501",
    project: "aave-v3",
    chain: "Ethereum",
    symbol: "USDC",
    apy: 3.55,
    apyBase: 3.55,
    tvlUsd: 366_000_000,
    label: "Aave V3 USDC (Ethereum)",
  },
];

interface RawLlamaPool {
  pool: string;
  project: string;
  chain: string;
  symbol: string;
  apy?: number | null;
  apyBase?: number | null;
  tvlUsd?: number | null;
  stablecoin?: boolean;
  exposure?: string;
}

export async function fetchStablecoinPools(forceRefresh = false): Promise<DefiLlamaPoolMeta[]> {
  return withCache(
    "defillama_stable_pools_v2",
    6 * 60 * 60 * 1000,
    async () => {
      const res = await fetch(`${LLAMA_BASE}/pools`, {
        signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) throw new Error(`DefiLlama /pools HTTP ${res.status}`);
      const json = (await res.json()) as { data?: RawLlamaPool[] };
      const all = json.data ?? [];

      const featuredIds = new Set(FEATURED_STABLE_POOLS.map((p) => p.pool));
      const poolMap = new Map<string, DefiLlamaPoolMeta>();

      // Update featured pools with fresh APY & TVL
      for (const f of FEATURED_STABLE_POOLS) {
        poolMap.set(f.pool, { ...f });
      }
      for (const p of all) {
        if (featuredIds.has(p.pool)) {
          const existing = poolMap.get(p.pool)!;
          poolMap.set(p.pool, {
            ...existing,
            apy: Number((p.apy ?? existing.apy).toFixed(2)),
            apyBase: Number((p.apyBase ?? p.apy ?? existing.apyBase).toFixed(2)),
            tvlUsd: Math.round(p.tvlUsd ?? existing.tvlUsd),
          });
        }
      }

      // Sync latest US Treasury T-Bill rate dynamically
      try {
        const ustRes = await fetch(
          "https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od/avg_interest_rates?filter=security_desc:eq:Treasury+Bills&sort=-record_date&page[size]=1",
          { signal: AbortSignal.timeout(6000) }
        );
        if (ustRes.ok) {
          const ustJson = (await ustRes.json()) as {
            data?: Array<{ avg_interest_rate_amt: string }>;
          };
          const rate = Number(ustJson.data?.[0]?.avg_interest_rate_amt ?? 0);
          if (rate > 0 && poolMap.has("ustreasury_tbills")) {
            const existing = poolMap.get("ustreasury_tbills")!;
            poolMap.set("ustreasury_tbills", {
              ...existing,
              apy: Number(rate.toFixed(2)),
              apyBase: Number(rate.toFixed(2)),
            });
          }
        }
      } catch {
        // non-fatal
      }

      // Add top liquid single-asset stablecoin pools (Morpho, Spark, Compound, Fluid, Ondo, etc.)
      const extras = all
        .filter(
          (p) =>
            !featuredIds.has(p.pool) &&
            p.stablecoin === true &&
            p.exposure === "single" &&
            (p.tvlUsd ?? 0) >= 25_000_000 &&
            (p.apy ?? 0) > 0.5 &&
            (p.apy ?? 0) < 35 &&
            ["Ethereum", "Base", "Arbitrum"].includes(p.chain)
        )
        .sort((a, b) => (b.tvlUsd ?? 0) - (a.tvlUsd ?? 0))
        .slice(0, 22);

      for (const p of extras) {
        const projTitle = p.project
          .split("-")
          .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
          .join(" ");
        poolMap.set(p.pool, {
          pool: p.pool,
          project: p.project,
          chain: p.chain,
          symbol: p.symbol,
          apy: Number((p.apy ?? 0).toFixed(2)),
          apyBase: Number((p.apyBase ?? p.apy ?? 0).toFixed(2)),
          tvlUsd: Math.round(p.tvlUsd ?? 0),
          label: `${projTitle} ${p.symbol} (${p.chain})`,
        });
      }

      return Array.from(poolMap.values());
    },
    forceRefresh
  );
}

interface RawLlamaChartPoint {
  timestamp: string;
  tvlUsd?: number | null;
  apy?: number | null;
  apyBase?: number | null;
  apyBaseBorrow?: number | null;
}

export async function fetchDefiLlamaPoolChart(
  poolId: string,
  forceRefresh = false
): Promise<DailyRatePoint[]> {
  if (!poolId || poolId === "none" || poolId === "custom") return [];

  if (poolId === "ustreasury_tbills") {
    return withCache(
      "ustreasury_tbills_v2",
      12 * 60 * 60 * 1000,
      async () => {
        const res = await fetch(
          "https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od/avg_interest_rates?filter=security_desc:eq:Treasury+Bills,record_date:gte:2023-01-01&sort=record_date&page[size]=100",
          { signal: AbortSignal.timeout(15000) }
        );
        if (!res.ok) throw new Error(`US Treasury API HTTP ${res.status}`);
        const json = (await res.json()) as {
          data?: Array<{ record_date: string; avg_interest_rate_amt: string }>;
        };
        return (json.data ?? [])
          .filter((r) => Number(r.avg_interest_rate_amt) > 0)
          .map((r) => ({
            date: r.record_date,
            supplyApy: Number(r.avg_interest_rate_amt) / 100,
            borrowApy: 0,
          }));
      },
      forceRefresh
    );
  }

  return withCache(
    `defillama_chart_${poolId}_v1`,
    6 * 60 * 60 * 1000,
    async () => {
      const res = await fetch(`${LLAMA_BASE}/chart/${poolId}`, {
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) throw new Error(`DefiLlama /chart/${poolId} HTTP ${res.status}`);
      const json = (await res.json()) as { data?: RawLlamaChartPoint[] };
      const byDate = new Map<string, DailyRatePoint>();

      for (const pt of json.data ?? []) {
        const date = pt.timestamp?.slice(0, 10);
        if (!date) continue;
        const apyPct = pt.apy ?? pt.apyBase ?? 0;
        const borrowPct = pt.apyBaseBorrow ?? 0;
        byDate.set(date, {
          date,
          supplyApy: Math.max(0, apyPct / 100),
          borrowApy: Math.max(0, borrowPct / 100),
          tvlUsd: pt.tvlUsd ?? undefined,
        });
      }

      return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
    },
    forceRefresh
  );
}
