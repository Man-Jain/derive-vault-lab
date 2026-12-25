"use client";

import React, { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ShieldAlert,
} from "lucide-react";
import type { BacktestResult } from "@/lib/types";

interface Props {
  viability: BacktestResult["viability"];
  deriveRealCycles: number;
  calibratedIvCycles: number;
}

export function ViabilityBanner({
  viability,
  deriveRealCycles,
  calibratedIvCycles,
}: Props) {
  const [expanded, setExpanded] = useState(true);

  const styleMap = {
    VIABLE: {
      border: "border-emerald-500/40",
      bg: "bg-emerald-500/8",
      badgeBg: "bg-emerald-500/20 text-emerald-300 border-emerald-500/40",
      scoreText: "text-emerald-400",
      label: "VIABLE PRODUCT",
      Icon: CheckCircle2,
    },
    NEEDS_TUNING: {
      border: "border-amber-500/40",
      bg: "bg-amber-500/8",
      badgeBg: "bg-amber-500/20 text-amber-300 border-amber-500/40",
      scoreText: "text-amber-400",
      label: "NEEDS TUNING",
      Icon: AlertTriangle,
    },
    NOT_VIABLE: {
      border: "border-rose-500/40",
      bg: "bg-rose-500/8",
      badgeBg: "bg-rose-500/20 text-rose-300 border-rose-500/40",
      scoreText: "text-rose-400",
      label: "NOT VIABLE",
      Icon: ShieldAlert,
    },
  };

  const st = styleMap[viability.verdict];
  const Icon = st.Icon;

  return (
    <div className={`rounded-xl border ${st.border} ${st.bg} p-4`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 shrink-0 flex-col items-center justify-center rounded-lg border border-white/10 bg-[#0d111a]">
            <span className={`text-lg font-bold tabular-nums leading-none ${st.scoreText}`}>
              {viability.score}
            </span>
            <span className="text-[9px] uppercase tracking-wider text-slate-500">/100</span>
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-semibold tracking-wide ${st.badgeBg}`}
              >
                <Icon className="h-3.5 w-3.5" />
                {st.label}
              </span>
              <span className="rounded-md border border-slate-700/70 bg-slate-900/80 px-2 py-0.5 text-[11px] text-slate-300 tabular-nums">
                {deriveRealCycles > 0 && (
                  <span className="text-emerald-400 font-medium">
                    {deriveRealCycles} Derive Real
                  </span>
                )}
                {deriveRealCycles > 0 && calibratedIvCycles > 0 && " · "}
                {calibratedIvCycles > 0 && (
                  <span className="text-sky-300">{calibratedIvCycles} Calibrated IV</span>
                )}
                {deriveRealCycles === 0 && calibratedIvCycles === 0 && "0 active cycles"}
              </span>
            </div>
            <p className="mt-1 text-sm text-slate-200">{viability.headline}</p>
          </div>
        </div>

        <button
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#11151e] px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
        >
          {expanded ? "Hide Diagnostics" : `Show ${viability.flags.length} Checks`}
          {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>
      </div>

      {expanded && (
        <div className="mt-3 grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
          {viability.flags.map((f) => {
            const dot =
              f.severity === "pass"
                ? "bg-emerald-400"
                : f.severity === "warn"
                ? "bg-amber-400"
                : "bg-rose-400";
            const border =
              f.severity === "pass"
                ? "border-emerald-500/20"
                : f.severity === "warn"
                ? "border-amber-500/25"
                : "border-rose-500/30";
            return (
              <div
                key={f.id}
                className={`rounded-lg border ${border} bg-[#0c1018]/90 px-3 py-2.5`}
              >
                <div className="flex items-center gap-2">
                  <span className={`h-2 w-2 shrink-0 rounded-full ${dot}`} />
                  <span className="text-xs font-semibold text-slate-100">{f.title}</span>
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-slate-400">{f.detail}</p>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
