"use client";

import React, { useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { BacktestResult, SweepCell } from "@/lib/types";
import { SWEEP_DELTAS, SWEEP_TENORS } from "@/lib/engine/sweep";

interface Props {
  result: BacktestResult;
  baseline?: BacktestResult | null;
  sweepCells: SweepCell[];
  onSelectSweepCell: (tenorDays: number, targetDelta: number) => void;
}

type TabId = "attribution" | "heatmap" | "rates" | "compare";
type HeatmapMetric = "annualizedApyPct" | "alphaVsHodlPct" | "winRatePct" | "maxDrawdownPct" | "sharpeRatio";

export function AnalyticsTabs({
  result,
  baseline,
  sweepCells,
  onSelectSweepCell,
}: Props) {
  const [tab, setTab] = useState<TabId>("attribution");
  const [heatMetric, setHeatMetric] = useState<HeatmapMetric>("alphaVsHodlPct");

  const attributionData = useMemo(() => {
    const m = result.metrics;
    const underlyingDrift =
      m.netReturnUsd -
      (m.grossOptionPremiumsUsd -
        m.protectivePutCostUsd +
        m.collateralYieldUsd +
        m.assignmentLossesUsd -
        m.borrowInterestUsd -
        m.slippageAndExchangeFeesUsd -
        m.platformFeesTotalUsd);

    const rows = [
      { name: "Option Prem.", value: Math.round(m.grossOptionPremiumsUsd) },
      ...(m.collateralYieldUsd > 0
        ? [{ name: "Stable APR", value: Math.round(m.collateralYieldUsd) }]
        : []),
      ...(Math.abs(underlyingDrift) > 10
        ? [{ name: "Spot Move", value: Math.round(underlyingDrift) }]
        : []),
      ...(m.protectivePutCostUsd > 0
        ? [
            {
              name: result.config.strategy === "risk_reversal" ? "Bought Calls" : "Collar Puts",
              value: -Math.round(m.protectivePutCostUsd),
            },
          ]
        : []),
      {
        name: m.assignmentLossesUsd > 0 ? "Opt. Payoff" : "Assign / Cap",
        value: Math.round(m.assignmentLossesUsd),
      },
      ...(m.borrowInterestUsd > 0
        ? [{ name: "Borrow Cost", value: -Math.round(m.borrowInterestUsd) }]
        : []),
      { name: "Slip & Exch.", value: -Math.round(m.slippageAndExchangeFeesUsd) },
      { name: "Platform Fee", value: -Math.round(m.platformFeesTotalUsd) },
      { name: "Net Profit", value: Math.round(m.netReturnUsd), isTotal: true },
    ];
    return rows;
  }, [result]);

  const cycleBars = useMemo(
    () =>
      result.cycles.map((c) => ({
        name: `#${c.cycleIndex}`,
        date: c.expiryDate,
        ret: Number(c.cycleReturnPct.toFixed(2)),
        leg: c.leg,
        assigned: c.wasAssigned,
      })),
    [result.cycles]
  );

  const sweepLookup = useMemo(() => {
    const m = new Map<string, SweepCell>();
    for (const c of sweepCells) {
      m.set(`${c.tenorDays}_${c.targetDelta}`, c);
    }
    return m;
  }, [sweepCells]);

  function heatColor(metric: HeatmapMetric, v: number): string {
    if (metric === "maxDrawdownPct") {
      if (v > -10) return "bg-emerald-500/25 border-emerald-500/40 text-emerald-200";
      if (v > -25) return "bg-amber-500/20 border-amber-500/35 text-amber-200";
      return "bg-rose-500/25 border-rose-500/40 text-rose-200";
    }
    if (metric === "winRatePct") {
      if (v >= 85) return "bg-emerald-500/25 border-emerald-500/40 text-emerald-200";
      if (v >= 70) return "bg-amber-500/20 border-amber-500/35 text-amber-200";
      return "bg-rose-500/25 border-rose-500/40 text-rose-200";
    }
    if (metric === "sharpeRatio") {
      if (v >= 1.0) return "bg-emerald-500/30 border-emerald-500/50 text-emerald-200";
      if (v >= 0.3) return "bg-sky-500/20 border-sky-500/35 text-sky-200";
      return "bg-rose-500/25 border-rose-500/40 text-rose-200";
    }
    // APY or Alpha vs HODL
    if (v >= 8) return "bg-emerald-500/30 border-emerald-500/50 text-emerald-200";
    if (v > 0) return "bg-emerald-500/15 border-emerald-500/30 text-emerald-300";
    if (v > -5) return "bg-amber-500/20 border-amber-500/35 text-amber-200";
    return "bg-rose-500/25 border-rose-500/40 text-rose-200";
  }

  return (
    <div className="rounded-xl border border-[#1e2536] bg-[#11151e] p-4">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-[#1e2536] pb-3">
        <div className="flex flex-wrap gap-1">
          {(
            [
              ["attribution", "PnL Attribution & Cycle Skew"],
              ["heatmap", "2D Tenor × Delta Heatmap"],
              ["rates", "Historical Rates & IV"],
              ["compare", `A/B Compare${baseline ? " (Active)" : ""}`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                tab === id
                  ? "bg-indigo-500/25 text-indigo-300 ring-1 ring-indigo-500/40"
                  : "text-slate-400 hover:bg-slate-800/70 hover:text-slate-200"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === "heatmap" && (
          <div className="flex items-center gap-1 text-xs">
            <span className="text-slate-500 mr-1">Metric:</span>
            {(
              [
                ["alphaVsHodlPct", "Alpha vs HODL"],
                ["annualizedApyPct", "Net APY"],
                ["winRatePct", "Win Rate"],
                ["maxDrawdownPct", "Max DD"],
                ["sharpeRatio", "Sharpe"],
              ] as const
            ).map(([mId, mLabel]) => (
              <button
                key={mId}
                onClick={() => setHeatMetric(mId)}
                className={`rounded px-2 py-1 text-[11px] font-medium ${
                  heatMetric === mId
                    ? "bg-slate-700 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {mLabel}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* TAB 1: Attribution + Cycle Skew */}
      {tab === "attribution" && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div>
            <h3 className="mb-1 text-xs font-semibold uppercase tracking-wider text-slate-300">
              Dollar PnL Breakdown (Where Yield Came From & Leaked)
            </h3>
            <p className="mb-3 text-[11px] text-slate-500">
              Exposes whether strategy profits come from genuine carry/premium or get eaten by assignment & fees.
            </p>
            <div className="h-[250px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={attributionData} margin={{ top: 8, right: 12, left: 4, bottom: 0 }}>
                  <CartesianGrid stroke="#1d2434" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="name" stroke="#64748b" tick={{ fontSize: 10 }} />
                  <YAxis
                    stroke="#64748b"
                    tick={{ fontSize: 10 }}
                    tickFormatter={(v) =>
                      Math.abs(v) >= 1000 ? `$${(v / 1000).toFixed(0)}k` : `$${v}`
                    }
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "#0c1018",
                      borderColor: "#263047",
                      borderRadius: 8,
                      fontSize: 12,
                      color: "#e2e8f0",
                    }}
                    labelStyle={{ color: "#f8fafc", fontWeight: 600 }}
                    itemStyle={{ color: "#e2e8f0" }}
                    formatter={(v: number) => [
                      `${v < 0 ? "-" : ""}$${Math.abs(v).toLocaleString("en-US")}`,
                      "USD Impact",
                    ]}
                  />
                  <Bar dataKey="value" radius={[4, 4, 0, 0]} isAnimationActive={false}>
                    {attributionData.map((entry, idx) => (
                      <Cell
                        key={idx}
                        fill={
                          entry.isTotal
                            ? entry.value >= 0
                              ? "#6366f1"
                              : "#f43f5e"
                            : entry.value >= 0
                            ? "#10b981"
                            : "#f43f5e"
                        }
                      />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div>
            <h3 className="mb-1 text-xs font-semibold uppercase tracking-wider text-slate-300">
              Cycle-by-Cycle Return % Distribution
            </h3>
            <p className="mb-3 text-[11px] text-slate-500">
              Watch for &ldquo;picking up pennies in front of a steamroller&rdquo; (many small green bars vs giant red cliffs).
            </p>
            <div className="h-[250px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={cycleBars} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                  <CartesianGrid stroke="#1d2434" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="name" stroke="#64748b" tick={{ fontSize: 10 }} minTickGap={16} />
                  <YAxis stroke="#64748b" tick={{ fontSize: 10 }} tickFormatter={(v) => `${v}%`} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "#0c1018",
                      borderColor: "#263047",
                      borderRadius: 8,
                      fontSize: 12,
                      color: "#e2e8f0",
                    }}
                    labelStyle={{ color: "#f8fafc", fontWeight: 600 }}
                    itemStyle={{ color: "#e2e8f0" }}
                    formatter={(v: number) => [`${v >= 0 ? "+" : ""}${v}%`, "Cycle Return"]}
                    labelFormatter={(lbl, payload) => {
                      const p = payload?.[0]?.payload as { date?: string; leg?: string } | undefined;
                      return `${lbl} (${p?.date ?? ""} · ${p?.leg ?? ""})`;
                    }}
                  />
                  <Bar dataKey="ret" radius={[2, 2, 0, 0]} isAnimationActive={false}>
                    {cycleBars.map((c, idx) => (
                      <Cell
                        key={idx}
                        fill={
                          c.leg === "SKIPPED"
                            ? "#f59e0b"
                            : c.ret >= 0
                            ? "#10b981"
                            : "#f43f5e"
                        }
                      />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: 2D Tenor x Delta Sensitivity Heatmap */}
      {tab === "heatmap" && (
        <div>
          <p className="mb-3 text-xs text-slate-400">
            25 real backtests run instantly across Tenor × Target Delta (holding all your other filters, collateral, LTV, and fees constant).{" "}
            <span className="text-indigo-300 font-medium">Click any cell</span> to load that Tenor & Delta into your live workbench.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full border-separate border-spacing-1.5 text-center text-xs">
              <thead>
                <tr className="text-[11px] uppercase tracking-wider text-slate-400">
                  <th className="py-1 text-left pl-2">Tenor \ Delta</th>
                  {SWEEP_DELTAS.map((d) => (
                    <th key={d} className="py-1">
                      {(d * 100).toFixed(0)}Δ ({d <= 0.1 ? "Safe" : d >= 0.25 ? "Aggr." : "Balanced"})
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {SWEEP_TENORS.map((tenor) => (
                  <tr key={tenor}>
                    <td className="whitespace-nowrap rounded-lg bg-[#0c1018] px-3 py-2 text-left font-semibold text-slate-200">
                      {tenor}D {tenor === 1 ? "(Daily)" : tenor === 7 ? "(Weekly)" : tenor === 30 ? "(Monthly)" : ""}
                    </td>
                    {SWEEP_DELTAS.map((delta) => {
                      const cell = sweepLookup.get(`${tenor}_${delta}`);
                      const val = cell ? cell[heatMetric] : 0;
                      const isActive =
                        result.config.tenorDays === tenor &&
                        result.config.strikeMode === "delta" &&
                        Math.abs(result.config.targetDelta - delta) < 0.005;

                      return (
                        <td key={delta}>
                          <button
                            onClick={() => onSelectSweepCell(tenor, delta)}
                            className={`w-full rounded-lg border px-2 py-2.5 transition hover:scale-[1.02] ${heatColor(
                              heatMetric,
                              val
                            )} ${isActive ? "ring-2 ring-white/80" : ""}`}
                          >
                            <div className="text-sm font-bold tabular-nums">
                              {heatMetric === "sharpeRatio"
                                ? val.toFixed(2)
                                : `${val > 0 && heatMetric !== "winRatePct" ? "+" : ""}${val.toFixed(1)}%`}
                            </div>
                            <div className="mt-0.5 text-[10px] opacity-80 tabular-nums">
                              {cell ? `APY ${cell.annualizedApyPct.toFixed(0)}% · WR ${cell.winRatePct.toFixed(0)}%` : "—"}
                            </div>
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: Historical Rates & IV Context */}
      {tab === "rates" && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-300">
              {result.config.currency} Spot Price & Implied Volatility (%)
            </h3>
            <div className="h-[250px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={result.dailySeries}>
                  <CartesianGrid stroke="#1d2434" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="date" stroke="#64748b" tick={{ fontSize: 10 }} minTickGap={30} />
                  <YAxis yAxisId="left" stroke="#60a5fa" tick={{ fontSize: 10 }} width={56} />
                  <YAxis
                    yAxisId="right"
                    orientation="right"
                    stroke="#f59e0b"
                    tick={{ fontSize: 10 }}
                    tickFormatter={(v) => `${v}%`}
                    width={46}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "#0c1018",
                      borderColor: "#263047",
                      borderRadius: 8,
                      fontSize: 12,
                      color: "#e2e8f0",
                    }}
                    labelStyle={{ color: "#f8fafc", fontWeight: 600 }}
                    itemStyle={{ color: "#e2e8f0" }}
                  />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  <Line
                    yAxisId="left"
                    type="monotone"
                    dataKey="spot"
                    name={`${result.config.currency} Spot ($)`}
                    stroke="#60a5fa"
                    strokeWidth={1.8}
                    dot={false}
                    isAnimationActive={false}
                  />
                  <Line
                    yAxisId="right"
                    type="monotone"
                    dataKey="ivPct"
                    name="Implied Vol (%)"
                    stroke="#f59e0b"
                    strokeWidth={1.6}
                    dot={false}
                    isAnimationActive={false}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-300">
              DefiLlama Collateral APY vs Derive USDC Borrow APY (%)
            </h3>
            <div className="h-[250px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={result.dailySeries}>
                  <CartesianGrid stroke="#1d2434" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="date" stroke="#64748b" tick={{ fontSize: 10 }} minTickGap={30} />
                  <YAxis
                    stroke="#64748b"
                    tick={{ fontSize: 10 }}
                    tickFormatter={(v) => `${v}%`}
                    width={46}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "#0c1018",
                      borderColor: "#263047",
                      borderRadius: 8,
                      fontSize: 12,
                      color: "#e2e8f0",
                    }}
                    labelStyle={{ color: "#f8fafc", fontWeight: 600 }}
                    itemStyle={{ color: "#e2e8f0" }}
                    formatter={(v: number, name: string) => [`${v.toFixed(2)}%`, name]}
                  />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  <Line
                    type="monotone"
                    dataKey="collateralApyPct"
                    name="Collateral Supply APY (DefiLlama)"
                    stroke="#10b981"
                    strokeWidth={1.8}
                    dot={false}
                    isAnimationActive={false}
                  />
                  <Line
                    type="monotone"
                    dataKey="borrowApyPct"
                    name="Derive USDC Borrow APY"
                    stroke="#f43f5e"
                    strokeWidth={1.6}
                    dot={false}
                    isAnimationActive={false}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: A/B Scenario Diff */}
      {tab === "compare" && (
        <div>
          {!baseline ? (
            <div className="rounded-lg border border-dashed border-slate-700 bg-[#0b0f17] p-8 text-center text-sm text-slate-400">
              Click <span className="font-semibold text-indigo-300">&ldquo;Pin as Baseline (A)&rdquo;</span> in the top bar, then tweak any parameters (e.g. turn on Active Momentum Filter, lower Delta, or switch asset) to compare Scenario A vs Scenario B side-by-side.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[#1e2536] text-[11px] uppercase tracking-wider text-slate-400">
                    <th className="py-2">Metric</th>
                    <th className="py-2">Baseline (A): {baseline.config.currency} {baseline.config.strategy}</th>
                    <th className="py-2">Current (B): {result.config.currency} {result.config.strategy}</th>
                    <th className="py-2">Difference (B − A)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1a2030] tabular-nums">
                  {[
                    ["Viability Score", `${baseline.viability.score}/100`, `${result.viability.score}/100`, result.viability.score - baseline.viability.score, "pts"],
                    ["Net Return (%)", `${baseline.metrics.netReturnPct.toFixed(2)}%`, `${result.metrics.netReturnPct.toFixed(2)}%`, result.metrics.netReturnPct - baseline.metrics.netReturnPct, "%"],
                    ["Annualized APY", `${baseline.metrics.annualizedApyPct.toFixed(2)}%`, `${result.metrics.annualizedApyPct.toFixed(2)}%`, result.metrics.annualizedApyPct - baseline.metrics.annualizedApyPct, "%"],
                    ["Alpha vs HODL", `${baseline.metrics.alphaVsHodlPct.toFixed(2)}%`, `${result.metrics.alphaVsHodlPct.toFixed(2)}%`, result.metrics.alphaVsHodlPct - baseline.metrics.alphaVsHodlPct, "%"],
                    ["Win Rate (OTM)", `${baseline.metrics.winRatePct.toFixed(1)}%`, `${result.metrics.winRatePct.toFixed(1)}%`, result.metrics.winRatePct - baseline.metrics.winRatePct, "%"],
                    ["Max Drawdown", `${baseline.metrics.maxDrawdownPct.toFixed(2)}%`, `${result.metrics.maxDrawdownPct.toFixed(2)}%`, result.metrics.maxDrawdownPct - baseline.metrics.maxDrawdownPct, "%"],
                    ["Sharpe Ratio", baseline.metrics.sharpeRatio.toFixed(2), result.metrics.sharpeRatio.toFixed(2), result.metrics.sharpeRatio - baseline.metrics.sharpeRatio, ""],
                    ["Platform ARR", `$${Math.round(baseline.metrics.projectedAnnualPlatformRevUsd).toLocaleString()}`, `$${Math.round(result.metrics.projectedAnnualPlatformRevUsd).toLocaleString()}`, result.metrics.projectedAnnualPlatformRevUsd - baseline.metrics.projectedAnnualPlatformRevUsd, "$"],
                  ].map(([label, valA, valB, diff, unit]) => {
                    const numDiff = Number(diff);
                    const formattedDiff =
                      unit === "$"
                        ? `${numDiff >= 0 ? "+" : "-"}$${Math.round(Math.abs(numDiff)).toLocaleString()}`
                        : `${numDiff >= 0 ? "+" : ""}${numDiff.toFixed(2)}${unit}`;
                    return (
                      <tr key={String(label)} className="hover:bg-slate-800/30">
                        <td className="py-2 font-medium text-slate-300">{label}</td>
                        <td className="py-2 text-purple-300">{valA}</td>
                        <td className="py-2 text-emerald-300 font-semibold">{valB}</td>
                        <td
                          className={`py-2 font-semibold ${
                            numDiff >= 0 ? "text-emerald-400" : "text-rose-400"
                          }`}
                        >
                          {formattedDiff}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
