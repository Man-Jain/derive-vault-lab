"use client";

import React, { useMemo, useState } from "react";
import { Download } from "lucide-react";
import type { CycleRecord } from "@/lib/types";

interface Props {
  cycles: CycleRecord[];
  currency: string;
}

export function CycleLedger({ cycles, currency }: Props) {
  const [filter, setFilter] = useState<"all" | "assigned" | "derive_real" | "skipped">("all");
  const [expandedCycle, setExpandedCycle] = useState<number | null>(null);

  const filtered = useMemo(() => {
    return cycles.filter((c) => {
      if (filter === "assigned") return c.wasAssigned;
      if (filter === "derive_real") return c.dataSource === "DERIVE_REAL" && c.leg !== "SKIPPED";
      if (filter === "skipped") return c.leg === "SKIPPED";
      return true;
    });
  }, [cycles, filter]);

  function exportCsv() {
    const headers = [
      "cycle",
      "open_date",
      "expiry_date",
      "days",
      "source",
      "leg",
      "instrument",
      "spot_open",
      "spot_close",
      "strike",
      "iv_pct",
      "gross_premium_usd",
      "collateral_yield_usd",
      "borrow_interest_usd",
      "assignment_loss_usd",
      "fees_and_slippage_usd",
      "platform_rev_usd",
      "net_pnl_usd",
      "cycle_return_pct",
      "end_equity_usd",
    ];
    const rows = cycles.map((c) =>
      [
        c.cycleIndex,
        c.openDate,
        c.expiryDate,
        c.actualDays,
        c.dataSource,
        c.leg,
        c.instrumentName,
        c.spotOpen.toFixed(2),
        c.spotClose.toFixed(2),
        c.strike.toFixed(2),
        (c.entryIv * 100).toFixed(2),
        c.grossPremiumUsd.toFixed(2),
        c.collateralYieldUsd.toFixed(2),
        c.borrowInterestUsd.toFixed(2),
        c.assignmentOrCapLossUsd.toFixed(2),
        (c.slippageUsd + c.exchangeFeeUsd).toFixed(2),
        c.totalPlatformRevenueUsd.toFixed(2),
        c.netCyclePnlUsd.toFixed(2),
        c.cycleReturnPct.toFixed(2),
        c.endEquityUsd.toFixed(2),
      ].join(",")
    );
    const csv = [headers.join(","), ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `derive-backtest-${currency.toLowerCase()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="rounded-xl border border-[#1e2536] bg-[#11151e] p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-slate-100">
            Auditable Cycle-by-Cycle Trade Ledger ({filtered.length} cycles)
          </h3>
          <p className="text-xs text-slate-400">
            Click any row to inspect the plain-English dollar math for that cycle.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-[#1e2536] bg-[#0b0e15] p-0.5 text-[11px]">
            {(
              [
                ["all", "All"],
                ["derive_real", "Derive Real"],
                ["assigned", "Assigned / Capped"],
                ["skipped", "Skipped"],
              ] as const
            ).map(([id, lbl]) => (
              <button
                key={id}
                onClick={() => setFilter(id)}
                className={`rounded px-2.5 py-1 font-medium ${
                  filter === id
                    ? "bg-indigo-500/25 text-indigo-300"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>

          <button
            onClick={exportCsv}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#28324a] bg-[#151b28] px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
        </div>
      </div>

      <div className="max-h-[420px] overflow-auto rounded-lg border border-[#1c2334]">
        <table className="w-full text-left text-xs">
          <thead className="sticky top-0 z-10 bg-[#0d111a] text-[10px] uppercase tracking-wider text-slate-400">
            <tr>
              <th className="px-3 py-2">#</th>
              <th className="px-3 py-2">Open → Expiry</th>
              <th className="px-3 py-2">Source</th>
              <th className="px-3 py-2">Instrument</th>
              <th className="px-3 py-2 text-right">Spot → Settle</th>
              <th className="px-3 py-2 text-right">IV</th>
              <th className="px-3 py-2 text-right">Prem. Net</th>
              <th className="px-3 py-2 text-right">Carry</th>
              <th className="px-3 py-2 text-right">Assign/Cap</th>
              <th className="px-3 py-2 text-right">Cycle PnL</th>
              <th className="px-3 py-2 text-right">End Equity</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#192030] tabular-nums">
            {filtered.map((c) => {
              const isOpen = expandedCycle === c.cycleIndex;
              const carry = c.collateralYieldUsd - c.borrowInterestUsd;
              return (
                <React.Fragment key={c.cycleIndex}>
                  <tr
                    onClick={() => setExpandedCycle(isOpen ? null : c.cycleIndex)}
                    className="cursor-pointer transition hover:bg-slate-800/40"
                  >
                    <td className="px-3 py-2 text-slate-500">{c.cycleIndex}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-slate-300">
                      {c.openDate} → {c.expiryDate}{" "}
                      <span className="text-slate-500">({c.actualDays}d)</span>
                    </td>
                    <td className="px-3 py-2">
                      {c.leg === "SKIPPED" ? (
                        <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                          SKIPPED
                        </span>
                      ) : c.dataSource === "DERIVE_REAL" ? (
                        <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                          DERIVE REAL
                        </span>
                      ) : (
                        <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                          CALIBRATED IV
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-[11px] text-slate-200">
                      {c.instrumentName}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right text-slate-300">
                      ${c.spotOpen.toLocaleString(undefined, { maximumFractionDigits: 1 })} → $
                      {c.spotClose.toLocaleString(undefined, { maximumFractionDigits: 1 })}
                    </td>
                    <td className="px-3 py-2 text-right text-slate-400">
                      {c.leg === "SKIPPED" ? "—" : `${(c.entryIv * 100).toFixed(0)}%`}
                    </td>
                    <td
                      className={`px-3 py-2 text-right ${
                        c.netOptionPremiumUsd >= 0 ? "text-emerald-400" : "text-amber-300"
                      }`}
                    >
                      {c.netOptionPremiumUsd === 0
                        ? "$0"
                        : `${c.netOptionPremiumUsd >= 0 ? "+" : "-"}$${Math.round(
                            Math.abs(c.netOptionPremiumUsd)
                          ).toLocaleString()}`}
                    </td>
                    <td
                      className={`px-3 py-2 text-right ${
                        carry >= 0 ? "text-emerald-300" : "text-rose-400"
                      }`}
                    >
                      {carry === 0
                        ? "—"
                        : `${carry >= 0 ? "+" : "-"}$${Math.round(Math.abs(carry)).toLocaleString()}`}
                    </td>
                    <td
                      className={`px-3 py-2 text-right ${
                        c.assignmentOrCapLossUsd < 0
                          ? "text-rose-400 font-medium"
                          : c.assignmentOrCapLossUsd > 0
                          ? "text-emerald-400"
                          : "text-slate-500"
                      }`}
                    >
                      {c.assignmentOrCapLossUsd === 0
                        ? "—"
                        : `${c.assignmentOrCapLossUsd < 0 ? "-" : "+"}$${Math.round(
                            Math.abs(c.assignmentOrCapLossUsd)
                          ).toLocaleString()}`}
                    </td>
                    <td
                      className={`px-3 py-2 text-right font-semibold ${
                        c.netCyclePnlUsd >= 0 ? "text-emerald-400" : "text-rose-400"
                      }`}
                    >
                      {c.netCyclePnlUsd >= 0 ? "+" : "-"}$
                      {Math.round(Math.abs(c.netCyclePnlUsd)).toLocaleString()}{" "}
                      <span className="text-[10px] opacity-75">
                        ({c.cycleReturnPct >= 0 ? "+" : ""}
                        {c.cycleReturnPct.toFixed(1)}%)
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right font-medium text-slate-100">
                      ${Math.round(c.endEquityUsd).toLocaleString()}
                    </td>
                  </tr>

                  {isOpen && (
                    <tr className="bg-[#0b0f18]">
                      <td colSpan={11} className="px-4 py-3 text-xs text-slate-300">
                        <p className="font-medium text-slate-100">{c.plainEnglishSummary}</p>
                        <div className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-[11px] text-slate-400">
                          <span>Contracts: {c.contracts.toFixed(4)}</span>
                          <span>Delta: {c.entryDelta.toFixed(2)}</span>
                          <span>Gross Prem: ${c.grossPremiumUsd.toFixed(2)}</span>
                          <span>Slippage: -${c.slippageUsd.toFixed(2)}</span>
                          <span>Derive Fee: -${c.exchangeFeeUsd.toFixed(2)}</span>
                          <span>Platform Rev: ${c.totalPlatformRevenueUsd.toFixed(2)}</span>
                          {c.peakLtvPct > 0 && (
                            <span
                              className={
                                c.liquidationBreached ? "text-rose-400 font-semibold" : ""
                              }
                            >
                              Peak LTV: {c.peakLtvPct.toFixed(1)}%
                              {c.liquidationBreached ? " (LIQUIDATION BREACH)" : ""}
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
