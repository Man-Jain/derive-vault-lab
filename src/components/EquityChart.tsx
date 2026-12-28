"use client";

import React, { useMemo, useState } from "react";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Scatter,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { BacktestResult } from "@/lib/types";

interface Props {
  result: BacktestResult;
  baseline?: BacktestResult | null;
}

type ViewMode = "usd" | "coins" | "drawdown";

export function EquityChart({ result, baseline }: Props) {
  const [view, setView] = useState<ViewMode>("usd");

  const chartData = useMemo(() => {
    const baseMap = new Map(
      (baseline?.dailySeries ?? []).map((p) => [p.date, p])
    );

    return result.dailySeries.map((pt) => {
      const b = baseMap.get(pt.date);
      const valStrategy =
        view === "usd"
          ? pt.strategyUsd
          : view === "coins"
          ? pt.strategyCoins
          : pt.drawdownPct;
      const valHodl =
        view === "usd"
          ? pt.hodlUsd
          : view === "coins"
          ? result.metrics.startCoins
          : pt.hodlDrawdownPct;
      const valStable = view === "usd" ? pt.stableUsd : undefined;
      const valBaseline = b
        ? view === "usd"
          ? b.strategyUsd
          : view === "coins"
          ? b.strategyCoins
          : b.drawdownPct
        : undefined;

      return {
        date: pt.date,
        strategy: valStrategy,
        hodl: valHodl,
        stable: valStable,
        baseline: valBaseline,
        assignedMarker: pt.event === "assigned" ? valStrategy : undefined,
        skippedMarker: pt.event === "skipped" ? valStrategy : undefined,
        liquidationMarker: pt.event === "liquidation" ? valStrategy : undefined,
      };
    });
  }, [result, baseline, view]);

  const formatY = (v: number) => {
    if (view === "drawdown") return `${v.toFixed(0)}%`;
    if (view === "coins") return `${v.toFixed(2)}`;
    if (v >= 1_000_000) return `$${(v / 1_000_000).toFixed(1)}M`;
    if (v >= 1_000) return `$${(v / 1_000).toFixed(0)}k`;
    return `$${v.toFixed(0)}`;
  };

  return (
    <div className="rounded-xl border border-[#1e2536] bg-[#11151e] p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-slate-100">
            Performance Curve vs Benchmarks
          </h2>
          <p className="text-xs text-slate-400">
            Red dots = option assigned / upside capped · Amber dots = skipped by Active Filter
          </p>
        </div>

        <div className="inline-flex rounded-lg border border-[#1e2536] bg-[#0b0e15] p-0.5 text-xs">
          {(
            [
              ["usd", "USD Equity ($)"],
              ["coins", `Coin Stack (${result.config.currency})`],
              ["drawdown", "Underwater Drawdown (%)"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              onClick={() => setView(id)}
              className={`rounded-md px-2.5 py-1 font-medium transition ${
                view === id
                  ? "bg-indigo-500/25 text-indigo-300"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="h-[340px] w-full">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={chartData} margin={{ top: 8, right: 16, left: 4, bottom: 0 }}>
            <defs>
              <linearGradient id="stratGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#10b981" stopOpacity={0.28} />
                <stop offset="95%" stopColor="#10b981" stopOpacity={0.0} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="#1d2434" strokeDasharray="3 3" vertical={false} />
            <XAxis
              dataKey="date"
              stroke="#64748b"
              tick={{ fontSize: 11 }}
              minTickGap={36}
            />
            <YAxis
              stroke="#64748b"
              tick={{ fontSize: 11 }}
              tickFormatter={formatY}
              domain={["auto", "auto"]}
              width={64}
            />
            <Tooltip
              contentStyle={{
                backgroundColor: "#0c1018",
                borderColor: "#263047",
                borderRadius: 10,
                fontSize: 12,
                color: "#e2e8f0",
              }}
              labelStyle={{ color: "#f8fafc", fontWeight: 600 }}
              itemStyle={{ color: "#e2e8f0" }}
              formatter={(value: number, name: string) => {
                if (typeof value !== "number") return [value, name];
                if (view === "drawdown") return [`${value.toFixed(2)}%`, name];
                if (view === "coins")
                  return [`${value.toFixed(4)} ${result.config.currency}`, name];
                return [
                  `$${value.toLocaleString("en-US", { maximumFractionDigits: 2 })}`,
                  name,
                ];
              }}
            />
            <Legend wrapperStyle={{ fontSize: 12, paddingTop: 8 }} />

            <Area
              type="monotone"
              dataKey="strategy"
              name="Strategy Net"
              stroke="#10b981"
              strokeWidth={2.2}
              fill="url(#stratGrad)"
              dot={false}
              isAnimationActive={false}
            />
            <Line
              type="monotone"
              dataKey="hodl"
              name={`Buy & Hold (${result.config.currency})`}
              stroke="#60a5fa"
              strokeWidth={1.7}
              strokeDasharray="4 4"
              dot={false}
              isAnimationActive={false}
            />
            {view === "usd" && (
              <Line
                type="monotone"
                dataKey="stable"
                name="Passive Stable Yield"
                stroke="#94a3b8"
                strokeWidth={1.3}
                strokeDasharray="2 3"
                dot={false}
                isAnimationActive={false}
              />
            )}
            {baseline && (
              <Line
                type="monotone"
                dataKey="baseline"
                name="Pinned Baseline (A)"
                stroke="#c084fc"
                strokeWidth={1.8}
                dot={false}
                isAnimationActive={false}
              />
            )}

            <Scatter
              dataKey="assignedMarker"
              name="Assigned / Capped"
              fill="#f43f5e"
              isAnimationActive={false}
            />
            <Scatter
              dataKey="skippedMarker"
              name="Skipped (Filter)"
              fill="#f59e0b"
              isAnimationActive={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
