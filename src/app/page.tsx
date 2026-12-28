"use client";

import React, { useEffect, useMemo, useState } from "react";
import { Activity, Pin, PinOff, RefreshCw } from "lucide-react";
import type { DeriveMarketSummary } from "@/lib/data/derive";
import { runBacktest } from "@/lib/engine/simulator";
import { runParameterSweep } from "@/lib/engine/sweep";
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

  // Load selected currency's full historical bundle (Derive + DVOL + equity spot fallback)
  async function loadCurrencyBundle(currency: string, forceRefresh = false) {
    if (!forceRefresh && bundleCache[currency]) return;
    setLoadingMarket(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/history?currency=${encodeURIComponent(currency)}${forceRefresh ? "&refresh=1" : ""}`
      );
      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data.error || `Failed to load ${currency} history`);
      }
      setBundleCache((prev) => ({ ...prev, [currency]: data as MarketHistoryBundle }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load market data");
    } finally {
      setLoadingMarket(false);
    }
  }

  useEffect(() => {
    loadCurrencyBundle(config.currency, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config.currency]);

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

  const activeBundle = bundleCache[config.currency] ?? null;
  const activeCollateralRates =
    config.collateralPoolId === "none" || config.collateralPoolId === "custom"
      ? []
      : rateCache[config.collateralPoolId] ?? [];

  // Instant client-side backtest execution (<50ms)
  const { result, simError } = useMemo(() => {
    if (!activeBundle) return { result: null, simError: null };
    try {
      const res = runBacktest(activeBundle, activeCollateralRates, config);
      return { result: res, simError: null };
    } catch (e) {
      return {
        result: null,
        simError: e instanceof Error ? e.message : "Simulation error",
      };
    }
  }, [activeBundle, activeCollateralRates, config]);

  // Instant 25-cell Tenor x Delta sensitivity sweep
  const sweepCells = useMemo(() => {
    if (!activeBundle) return [];
    return runParameterSweep(activeBundle, activeCollateralRates, config);
  }, [activeBundle, activeCollateralRates, config]);

  function patchConfig(patch: Partial<BacktestConfig>) {
    setConfig((prev) => ({ ...prev, ...patch }));
  }

  const earliestDate = activeBundle?.spotCandles[0]?.date ?? null;
  const latestDate =
    activeBundle?.spotCandles[activeBundle.spotCandles.length - 1]?.date ?? null;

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
            {activeBundle && (
              <div className="hidden rounded-lg border border-[#1e2536] bg-[#11151e] px-3 py-1.5 text-[11px] text-slate-300 xl:flex xl:items-center xl:gap-3 tabular-nums">
                <span>
                  <strong className="text-white">{activeBundle.currency}</strong> $
                  {activeBundle.live.spotPrice.toLocaleString(undefined, {
                    maximumFractionDigits: 2,
                  })}
                </span>
                <span className="text-slate-600">|</span>
                <span>ATM IV {(activeBundle.live.atmIv * 100).toFixed(1)}%</span>
                <span className="text-slate-600">|</span>
                <span>
                  Derive Real Trades:{" "}
                  <strong className="text-emerald-400">
                    {activeBundle.deriveTradeWindow.totalTrades.toLocaleString()}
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
              onClick={() => loadCurrencyBundle(config.currency, true)}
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
          live={activeBundle?.live}
          earliestDate={earliestDate}
          latestDate={latestDate}
        />

        <section className="min-w-0 flex-1 space-y-4">
          {(error || simError) && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 text-sm text-rose-200">
              {error || simError}
            </div>
          )}

          {loadingMarket && !activeBundle ? (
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
            activeBundle && (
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

                <KpiStrip result={result} baseline={baseline} live={activeBundle.live} />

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
