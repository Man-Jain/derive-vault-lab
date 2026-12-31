"use client";

import React, { useEffect, useMemo, useState } from "react";
import { Activity, Pin, PinOff, RefreshCw } from "lucide-react";
import type { DeriveMarketSummary } from "@/lib/data/derive";
import {
  combineBasketLiveSnapshot,
  runBacktest,
  runBasketBacktest,
} from "@/lib/engine/simulator";
import { runBasketParameterSweep } from "@/lib/engine/sweep";
import { makeDefaultConfig } from "@/lib/presets";
import type {
  BacktestConfig,
  BacktestResult,
  DailyRatePoint,
  DefiLlamaPoolMeta,
  MarketHistoryBundle,
} from "@/lib/types";
import { AnalyticsTabs } from "@/components/AnalyticsTabs";
import { ControlPanel } from "@/components/ControlPanel";
import { CycleLedger } from "@/components/CycleLedger";
import { EquityChart } from "@/components/EquityChart";
import { KpiStrip } from "@/components/KpiStrip";
import { ViabilityBanner } from "@/components/ViabilityBanner";

export default function HomePage() {
  const [config, setConfig] = useState<BacktestConfig>(() => makeDefaultConfig());
  const [markets, setMarkets] = useState<DeriveMarketSummary[]>([]);
  const [pools, setPools] = useState<DefiLlamaPoolMeta[]>([]);

  // In-memory browser caches so switching currencies/pools back and forth is instant
  const [bundleCache, setBundleCache] = useState<Record<string, MarketHistoryBundle>>({});
  const [rateCache, setRateCache] = useState<Record<string, DailyRatePoint[]>>({});

  const [loadingMarket, setLoadingMarket] = useState(false);
  const [loadingPool, setLoadingPool] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [baseline, setBaseline] = useState<BacktestResult | null>(null);

  // Load Derive market directory + DefiLlama stable pools once on mount
  useEffect(() => {
    fetch("/api/markets")
      .then((r) => r.json())
      .then((d) => {
        if (Array.isArray(d.markets)) setMarkets(d.markets);
      })
      .catch(() => {});

    fetch("/api/defillama")
      .then((r) => r.json())
      .then((d) => {
        if (Array.isArray(d.pools)) setPools(d.pools);
      })
      .catch(() => {});
  }, []);

  const targetCurrencies = useMemo(
    () => (config.currency === "BTC+ETH" ? ["BTC", "ETH"] : [config.currency]),
    [config.currency]
  );

  // Load selected currency's (or basket's) full historical bundle(s)
  async function loadCurrencyBundles(currencies: string[], forceRefresh = false) {
    const missing = forceRefresh ? currencies : currencies.filter((c) => !bundleCache[c]);
    if (missing.length === 0) return;
    setLoadingMarket(true);
    setError(null);
    try {
      const fetched = await Promise.all(
        missing.map(async (curr) => {
          const res = await fetch(
            `/api/history?currency=${encodeURIComponent(curr)}${forceRefresh ? "&refresh=1" : ""}`
          );
          const data = await res.json();
          if (!res.ok || data.error) {
            throw new Error(data.error || `Failed to load ${curr} history`);
          }
          return [curr, data as MarketHistoryBundle] as const;
        })
      );
      setBundleCache((prev) => {
        const next = { ...prev };
        for (const [curr, b] of fetched) next[curr] = b;
        return next;
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load market data");
    } finally {
      setLoadingMarket(false);
    }
  }

  useEffect(() => {
    loadCurrencyBundles(targetCurrencies, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetCurrencies]);

  // Load selected DefiLlama pool historical daily APY
  useEffect(() => {
    const pid = config.collateralPoolId;
    if (!pid || pid === "none" || pid === "custom" || rateCache[pid]) return;
    setLoadingPool(true);
    fetch(`/api/defillama?poolId=${encodeURIComponent(pid)}`)
      .then((r) => r.json())
      .then((d) => {
        if (Array.isArray(d.history)) {
          setRateCache((prev) => ({ ...prev, [pid]: d.history }));
        }
      })
      .catch(() => {})
      .finally(() => setLoadingPool(false));
  }, [config.collateralPoolId, rateCache]);

  const activeBundles = useMemo(() => {
    const list = targetCurrencies.map((c) => bundleCache[c]).filter(Boolean);
    return list.length === targetCurrencies.length ? list : null;
  }, [targetCurrencies, bundleCache]);

  const activeLive = useMemo(
    () => (activeBundles ? combineBasketLiveSnapshot(activeBundles, config.currency) : null),
    [activeBundles, config.currency]
  );

  const activeCollateralRates =
    config.collateralPoolId === "none" || config.collateralPoolId === "custom"
      ? []
      : rateCache[config.collateralPoolId] ?? [];

  // Instant client-side backtest execution (<50ms)
  const { result, simError } = useMemo(() => {
    if (!activeBundles) return { result: null, simError: null };
    try {
      const res =
        activeBundles.length > 1
          ? runBasketBacktest(activeBundles, activeCollateralRates, config)
          : runBacktest(activeBundles[0], activeCollateralRates, config);
      return { result: res, simError: null };
    } catch (e) {
      return {
        result: null,
        simError: e instanceof Error ? e.message : "Simulation error",
      };
    }
  }, [activeBundles, activeCollateralRates, config]);

  // Instant 25-cell Tenor x Delta sensitivity sweep
  const sweepCells = useMemo(() => {
    if (!activeBundles) return [];
    return runBasketParameterSweep(activeBundles, activeCollateralRates, config);
  }, [activeBundles, activeCollateralRates, config]);

  function patchConfig(patch: Partial<BacktestConfig>) {
    setConfig((prev) => ({ ...prev, ...patch }));
  }

  const earliestDate = useMemo(() => {
    if (!activeBundles) return null;
    const dates = activeBundles
      .map((b) => b.spotCandles[0]?.date)
      .filter((d): d is string => Boolean(d))
      .sort();
    return dates[dates.length - 1] ?? null;
  }, [activeBundles]);

  const latestDate = useMemo(() => {
    if (!activeBundles) return null;
    const dates = activeBundles
      .map((b) => b.spotCandles[b.spotCandles.length - 1]?.date)
      .filter((d): d is string => Boolean(d))
      .sort();
    return dates[0] ?? null;
  }, [activeBundles]);

  const totalLiveTrades = activeBundles
    ? activeBundles.reduce((s, b) => s + b.deriveTradeWindow.totalTrades, 0)
    : 0;

  return (
    <div className="min-h-screen bg-[#090b10] text-slate-100">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 border-b border-[#1c2334] bg-[#0b0e15]/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1680px] flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-500/20 text-indigo-300 ring-1 ring-indigo-500/40">
              <Activity className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-sm font-bold tracking-tight text-white sm:text-base">
                Derive Vault Viability Lab
              </h1>
              <p className="text-[11px] text-slate-400">
                Real-data Covered Call, sUSDe Put, Wheel, Collar, Degen Lotto, Risk-Reversal &amp; Vol Bomb Backtester · Derive v3 + DefiLlama Yields
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeBundles && activeLive && (
              <div className="hidden rounded-lg border border-[#1e2536] bg-[#11151e] px-3 py-1.5 text-[11px] text-slate-300 xl:flex xl:items-center xl:gap-3 tabular-nums">
                <span>
                  {activeBundles.length > 1 ? (
                    activeBundles.map((b, i) => (
                      <React.Fragment key={b.currency}>
                        {i > 0 && " · "}
                        <strong className="text-white">{b.currency}</strong> $
                        {b.live.spotPrice.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                      </React.Fragment>
                    ))
                  ) : (
                    <>
                      <strong className="text-white">{activeLive.currency}</strong> $
                      {activeLive.spotPrice.toLocaleString(undefined, {
                        maximumFractionDigits: 2,
                      })}
                    </>
                  )}
                </span>
                <span className="text-slate-600">|</span>
                <span>ATM IV {(activeLive.atmIv * 100).toFixed(1)}%</span>
                <span className="text-slate-600">|</span>
                <span>
                  Derive Real Trades:{" "}
                  <strong className="text-emerald-400">
                    {totalLiveTrades.toLocaleString()}
                  </strong>
                </span>
              </div>
            )}

            {result && (
              <button
                onClick={() => setBaseline(baseline ? null : result)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                  baseline
                    ? "border-purple-500/50 bg-purple-500/20 text-purple-200 hover:bg-purple-500/30"
                    : "border-[#28324a] bg-[#141a26] text-slate-200 hover:bg-slate-800"
                }`}
              >
                {baseline ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
                {baseline ? "Clear Baseline (A)" : "Pin as Baseline (A)"}
              </button>
            )}

            <button
              onClick={() => loadCurrencyBundles(targetCurrencies, true)}
              disabled={loadingMarket}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#28324a] bg-[#141a26] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingMarket ? "animate-spin" : ""}`} />
              Refresh Live Data
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto flex max-w-[1680px] flex-col gap-4 p-4 lg:flex-row lg:items-start">
        <ControlPanel
          config={config}
          onChange={patchConfig}
          markets={markets}
          pools={pools}
          live={activeLive}
          earliestDate={earliestDate}
          latestDate={latestDate}
        />

        <section className="min-w-0 flex-1 space-y-4">
          {(error || simError) && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 text-sm text-rose-200">
              {error || simError}
            </div>
          )}

          {loadingMarket && !activeBundles ? (
            <div className="flex h-[480px] flex-col items-center justify-center rounded-xl border border-[#1e2536] bg-[#11151e] p-8 text-center">
              <RefreshCw className="h-8 w-8 animate-spin text-indigo-400" />
              <p className="mt-3 text-sm font-semibold text-slate-200">
                Fetching real historical data for {config.currency}…
              </p>
              <p className="mt-1 text-xs text-slate-400">
                Pulling Derive v3 trades, settlements, borrow APY, live tickers &amp; DefiLlama rates (cached locally after first load).
              </p>
            </div>
          ) : (
            result &&
            activeLive && (
              <>
                {loadingPool && (
                  <div className="rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-3 py-1.5 text-xs text-indigo-200">
                    Syncing daily historical APY from DefiLlama…
                  </div>
                )}

                <ViabilityBanner
                  viability={result.viability}
                  deriveRealCycles={result.metrics.deriveRealCycles}
                  calibratedIvCycles={result.metrics.calibratedIvCycles}
                />

                <KpiStrip result={result} baseline={baseline} live={activeLive} />

                <EquityChart result={result} baseline={baseline} />

                <AnalyticsTabs
                  result={result}
                  baseline={baseline}
                  sweepCells={sweepCells}
                  onSelectSweepCell={(tenorDays, targetDelta) =>
                    patchConfig({ tenorDays, strikeMode: "delta", targetDelta })
                  }
                />

                <CycleLedger cycles={result.cycles} currency={result.config.currency} />
              </>
            )
          )}
        </section>
      </main>
    </div>
  );
}
