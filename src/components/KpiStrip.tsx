"use client";

import React from "react";
import type { BacktestResult, LiveMarketSnapshot } from "@/lib/types";

interface Props {
  result: BacktestResult;
  baseline?: BacktestResult | null;
  live: LiveMarketSnapshot;
}

function fmtPct(v: number, signed = true): string {
  const s = signed && v > 0 ? "+" : "";
  return `${s}${v.toFixed(2)}%`;
}

function fmtUsd(v: number): string {
  const abs = Math.abs(v);
  const sign = v < 0 ? "-" : "";
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `${sign}$${Math.round(abs).toLocaleString("en-US")}`;
  return `${sign}$${abs.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

export function KpiStrip({ result, baseline, live }: Props) {
  const m = result.metrics;
  const b = baseline?.metrics;
  const isCoin =
    result.config.strategy === "covered_call" || result.config.strategy === "collar";
  const isConvex =
    result.config.strategy === "degen_lotto" ||
    result.config.strategy === "risk_reversal" ||
    result.config.strategy === "strangle";

  const cards = [
    {
      label: "User Net Return",
      main: fmtPct(m.netReturnPct),
      mainColor: m.netReturnPct >= 0 ? "text-emerald-400" : "text-rose-400",
      sub1: `${fmtUsd(m.endEquityUsd)} (${fmtPct(m.annualizedApyPct)} APY)`,
      sub2: b
        ? `vs A: ${fmtPct(m.netReturnPct - b.netReturnPct)}`
        : `${m.totalDays}d · ${m.activeCycles} active / ${m.skippedCycles} skipped`,
    },
    {
      label: isCoin ? "Alpha vs HODL" : "Alpha vs Stable Yield",
      main: fmtPct(isCoin ? m.alphaVsHodlPct : m.alphaVsStablePct),
      mainColor:
        (isCoin ? m.alphaVsHodlPct : m.alphaVsStablePct) >= 0
          ? "text-emerald-400"
          : "text-rose-400",
      sub1: isCoin
        ? `HODL: ${fmtPct(m.hodlReturnPct)} · Coin Stack: ${fmtPct(m.coinReturnPct)}`
        : `Passive Stable: ${fmtPct(m.stableReturnPct)} · HODL: ${fmtPct(m.hodlReturnPct)}`,
      sub2: isConvex
        ? `Option Payoffs: ${fmtUsd(m.assignmentLossesUsd)}`
        : `Gross Premiums: ${fmtUsd(m.grossOptionPremiumsUsd)}`,
    },
    {
      label: isConvex ? "Hit Rate & Best Cycle" : "Win Rate & Tail Risk",
      main: isConvex
        ? `${m.winRatePct.toFixed(1)}% Win`
        : `${m.winRatePct.toFixed(1)}% OTM`,
      mainColor: isConvex
        ? m.bestCyclePct >= 15
          ? "text-emerald-400"
          : "text-amber-400"
        : m.winRatePct >= 75
        ? "text-emerald-400"
        : "text-amber-400",
      sub1: `Max DD: ${m.maxDrawdownPct.toFixed(1)}% (HODL: ${m.hodlMaxDrawdownPct.toFixed(1)}%)`,
      sub2: isConvex
        ? `Best: +${m.bestCyclePct.toFixed(1)}% · Worst: ${m.worstCyclePct.toFixed(1)}%`
        : m.peakLtvPct > 0
        ? `Worst Cycle: ${m.worstCyclePct.toFixed(1)}% · Peak LTV ${m.peakLtvPct.toFixed(0)}%`
        : `Worst Cycle: ${m.worstCyclePct.toFixed(1)}% · Assigned ${m.assignmentRatePct.toFixed(0)}%`,
    },
    {
      label: "Risk-Adjusted Score",
      main: `${m.sharpeRatio.toFixed(2)} Sharpe`,
      mainColor:
        m.sharpeRatio >= 1
          ? "text-emerald-400"
          : m.sharpeRatio >= 0.3
          ? "text-sky-400"
          : "text-rose-400",
      sub1: `Sortino: ${m.sortinoRatio.toFixed(2)}`,
      sub2: isConvex
        ? `Option Spend: ${fmtUsd(-Math.abs(m.grossOptionPremiumsUsd))}`
        : `Assignment Drag: ${fmtUsd(m.assignmentLossesUsd)}`,
    },
    {
      label: `Platform ARR @ ${fmtUsd(result.config.targetVaultTvlUsd)}`,
      main: `${fmtUsd(m.projectedAnnualPlatformRevUsd)}/yr`,
      mainColor:
        m.projectedAnnualPlatformRevUsd >= 250_000
          ? "text-emerald-400"
          : m.projectedAnnualPlatformRevUsd >= 75_000
          ? "text-amber-400"
          : "text-rose-400",
      sub1: `Effective Take: ${m.platformYieldOnCapitalAnnualPct.toFixed(2)}%/yr`,
      sub2: Number.isFinite(m.tvlFor1mArrUsd)
        ? `Needs ${fmtUsd(m.tvlFor1mArrUsd)} TVL for $1M ARR`
        : "Raise platform fee to earn ARR",
    },
    {
      label: `Derive ${live.riskUniverseName} Liquidity Fit`,
      main: `${m.liquidityUtilizationRatioPct.toFixed(0)}% Cap`,
      mainColor:
        m.liquidityUtilizationRatioPct <= 35
          ? "text-emerald-400"
          : m.liquidityUtilizationRatioPct <= 80
          ? "text-amber-400"
          : "text-rose-400",
      sub1: `Live ${live.currency} OI: ${fmtUsd(live.totalOptionOpenInterestUsd)}`,
      sub2: `USDC Pool Avail: ${fmtUsd(live.usdcPoolAvailableUsd)} (${(live.usdcPoolBorrowApy * 100).toFixed(2)}% bor)`,
    },
  ];

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
      {cards.map((c) => (
        <div
          key={c.label}
          className="rounded-xl border border-[#1e2536] bg-[#11151e] px-3.5 py-3"
        >
          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
            {c.label}
          </div>
          <div className={`mt-1 text-xl font-bold tabular-nums ${c.mainColor}`}>
            {c.main}
          </div>
          <div className="mt-1 text-xs text-slate-300 tabular-nums">{c.sub1}</div>
          <div className="mt-0.5 text-[11px] text-slate-500 tabular-nums">{c.sub2}</div>
        </div>
      ))}
    </div>
  );
}
