"use client";

import React, { useState } from "react";
import { ChevronDown, ChevronRight, Sparkles, Zap } from "lucide-react";
import type { DeriveMarketSummary } from "@/lib/data/derive";
import { STRATEGY_PRESETS } from "@/lib/presets";
import type { BacktestConfig, DefiLlamaPoolMeta, LiveMarketSnapshot } from "@/lib/types";

interface Props {
  config: BacktestConfig;
  onChange: (patch: Partial<BacktestConfig>) => void;
  markets: DeriveMarketSummary[];
  pools: DefiLlamaPoolMeta[];
  live?: LiveMarketSnapshot | null;
  earliestDate?: string | null;
  latestDate?: string | null;
}

function Section({
  title,
  defaultOpen = true,
  children,
}: {
  title: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="border-b border-[#1b2232] py-3">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between text-left text-[11px] font-semibold uppercase tracking-wider text-slate-300 hover:text-white"
      >
        <span>{title}</span>
        {open ? <ChevronDown className="h-3.5 w-3.5 text-slate-500" /> : <ChevronRight className="h-3.5 w-3.5 text-slate-500" />}
      </button>
      {open && <div className="mt-3 space-y-3">{children}</div>}
    </div>
  );
}

export function ControlPanel({
  config,
  onChange,
  markets,
  pools,
  live,
  earliestDate,
  latestDate,
}: Props) {
  function setQuickRange(days: number) {
    const end = latestDate || new Date().toISOString().slice(0, 10);
    const endMs = Date.parse(`${end}T00:00:00Z`);
    const startStr = new Date(endMs - days * 86400 * 1000).toISOString().slice(0, 10);
    const clamped = earliestDate && startStr < earliestDate ? earliestDate : startStr;
    onChange({ startDate: clamped, endDate: end });
  }

  return (
    <aside className="w-full shrink-0 rounded-xl border border-[#1e2536] bg-[#11151e] p-4 lg:w-[340px] xl:w-[360px]">
      {/* Quick Presets */}
      <div className="border-b border-[#1b2232] pb-3">
        <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-indigo-300">
          <Sparkles className="h-3.5 w-3.5" />
          1-Click Strategy Presets
        </div>
        <div className="grid grid-cols-1 gap-1.5">
          {STRATEGY_PRESETS.map((p) => (
            <button
              key={p.id}
              onClick={() => onChange(p.config)}
              className="group flex items-start justify-between rounded-lg border border-[#1f273a] bg-[#0c1018] px-2.5 py-2 text-left transition hover:border-indigo-500/50 hover:bg-[#131a29]"
            >
              <div>
                <div className="text-xs font-semibold text-slate-100 group-hover:text-indigo-200">
                  {p.name}
                </div>
                <div className="text-[10px] text-slate-500">{p.subtitle}</div>
              </div>
              <span className="ml-2 shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[9px] font-bold tracking-wider text-slate-300">
                {p.badge}
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* 1. Market & Custom Time Window */}
      <Section title="1. Market & Custom Time Period" defaultOpen>
        <div>
          <label className="mb-1 block text-[11px] text-slate-400">
            Derive Options Market
          </label>
          <select
            value={config.currency}
            onChange={(e) => onChange({ currency: e.target.value })}
            className="w-full rounded-lg border border-[#253048] bg-[#0b0e16] px-2.5 py-2 text-xs font-medium text-slate-100 focus:border-indigo-500 focus:outline-none"
          >
            <option value="BTC+ETH">
              BTC + ETH — 50/50 Split Basket (Diversified Vault)
            </option>
            {markets.length === 0 ? (
              <>
                <option value="BTC">BTC</option>
                <option value="ETH">ETH</option>
                <option value="NVDA">NVDA</option>
                <option value="US100">US100</option>
              </>
            ) : (
              markets.map((m) => (
                <option key={m.currency} value={m.currency}>
                  {m.currency} — ${m.spotPrice.toLocaleString(undefined, { maximumFractionDigits: 2 })} ({m.riskUniverseName} · {m.liveOptionCount} opts)
                </option>
              ))
            )}
          </select>
        </div>

        <div>
          <div className="mb-1 flex items-center justify-between text-[11px] text-slate-400">
            <span>Custom Date Window</span>
            <span className="text-[10px] text-slate-500">
              Data: {earliestDate ?? "..."} → {latestDate ?? "..."}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <input
              type="date"
              value={config.startDate}
              onChange={(e) => onChange({ startDate: e.target.value })}
              className="rounded-lg border border-[#253048] bg-[#0b0e16] px-2 py-1.5 text-xs text-slate-200 tabular-nums"
            />
            <input
              type="date"
              value={config.endDate}
              onChange={(e) => onChange({ endDate: e.target.value })}
              className="rounded-lg border border-[#253048] bg-[#0b0e16] px-2 py-1.5 text-xs text-slate-200 tabular-nums"
            />
          </div>
          <div className="mt-1.5 grid grid-cols-5 gap-1">
            {[
              ["30D", 30],
              ["80D", 80],
              ["6M", 180],
              ["1Y", 365],
              ["2Y", 725],
            ].map(([lbl, d]) => (
              <button
                key={String(lbl)}
                onClick={() => setQuickRange(Number(d))}
                className="rounded border border-[#232c42] bg-[#0d111b] py-1 text-[10px] font-semibold text-slate-300 hover:border-indigo-500/50 hover:text-white"
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label className="mb-1 block text-[11px] text-slate-400">
            Pricing Data Source Mode
          </label>
          <div className="grid grid-cols-3 gap-1 rounded-lg border border-[#232c42] bg-[#0b0e16] p-0.5 text-[10px]">
            {(
              [
                ["hybrid", "Hybrid Auto"],
                ["derive_real", "Derive Real"],
                ["calibrated_iv", "Multi-Yr IV"],
              ] as const
            ).map(([val, lbl]) => (
              <button
                key={val}
                onClick={() => onChange({ pricingMode: val })}
                className={`rounded py-1 font-semibold transition ${
                  config.pricingMode === val
                    ? "bg-indigo-500/30 text-indigo-200"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <div>
          <div className="mb-1 flex justify-between text-[11px]">
            <span className="text-slate-400">Initial Deposit</span>
            <span className="font-mono font-semibold text-slate-200">
              ${config.initialCapitalUsd.toLocaleString()}
            </span>
          </div>
          <input
            type="range"
            min={10000}
            max={1000000}
            step={10000}
            value={config.initialCapitalUsd}
            onChange={(e) => onChange({ initialCapitalUsd: Number(e.target.value) })}
            className="w-full accent-indigo-500"
          />
        </div>
      </Section>

      {/* 2. Option Strategy Knobs */}
      <Section title="2. Option Strategy Knobs" defaultOpen>
        <div>
          <label className="mb-1 block text-[11px] text-slate-400">Vault Strategy Type</label>
          <select
            value={config.strategy}
            onChange={(e) =>
              onChange({ strategy: e.target.value as BacktestConfig["strategy"] })
            }
            className="w-full rounded-lg border border-[#253048] bg-[#0b0e16] px-2.5 py-2 text-xs font-medium text-slate-100"
          >
            <option value="covered_call">Covered Call (Deposit Coin → Sell OTM Calls)</option>
            <option value="cash_secured_put">Cash-Secured Put (Deposit Stable → Sell OTM Puts)</option>
            <option value="wheel">Dual Investment / Wheel (Buy Low ↔ Sell High)</option>
            <option value="collar">Protected Collar (Sell Call + Buy Crash Put)</option>
            <option value="degen_lotto">Degen Lotto (Yield / Budget → Buy OTM Calls)</option>
            <option value="risk_reversal">Turbo Risk-Reversal (Sell Put → Buy Leveraged Calls)</option>
            <option value="strangle">Volatility Bomb (Buy OTM Call + Put Strangle)</option>
          </select>
        </div>

        <div>
          <div className="mb-1 flex justify-between text-[11px]">
            <span className="text-slate-400">Cycle Tenor (Expiry)</span>
            <span className="font-mono font-semibold text-indigo-300">{config.tenorDays} Days</span>
          </div>
          <div className="grid grid-cols-5 gap-1">
            {[1, 3, 7, 14, 30].map((d) => (
              <button
                key={d}
                onClick={() => onChange({ tenorDays: d })}
                className={`rounded border py-1 text-[11px] font-semibold ${
                  config.tenorDays === d
                    ? "border-indigo-500 bg-indigo-500/25 text-indigo-200"
                    : "border-[#232c42] bg-[#0d111b] text-slate-400 hover:text-white"
                }`}
              >
                {d}D
              </button>
            ))}
          </div>
        </div>

        <div>
          <div className="mb-1 flex items-center justify-between text-[11px]">
            <span className="text-slate-400">Strike Selection</span>
            <div className="inline-flex rounded border border-[#232c42] bg-[#0b0e16] text-[10px]">
              <button
                onClick={() => onChange({ strikeMode: "delta" })}
                className={`px-2 py-0.5 ${
                  config.strikeMode === "delta" ? "bg-indigo-500/30 text-indigo-200" : "text-slate-400"
                }`}
              >
                Delta (Δ)
              </button>
              <button
                onClick={() => onChange({ strikeMode: "otm_pct" })}
                className={`px-2 py-0.5 ${
                  config.strikeMode === "otm_pct" ? "bg-indigo-500/30 text-indigo-200" : "text-slate-400"
                }`}
              >
                % OTM
              </button>
            </div>
          </div>

          {config.strikeMode === "delta" ? (
            <div>
              <div className="flex justify-between text-[11px] text-slate-300">
                <span>Target Delta</span>
                <span className="font-mono font-semibold text-emerald-300">
                  {(config.targetDelta * 100).toFixed(0)}Δ (~{(100 - config.targetDelta * 100).toFixed(0)}% OTM prob)
                </span>
              </div>
              <input
                type="range"
                min={0.05}
                max={0.45}
                step={0.01}
                value={config.targetDelta}
                onChange={(e) => onChange({ targetDelta: Number(e.target.value) })}
                className="w-full accent-emerald-500"
              />
            </div>
          ) : (
            <div>
              <div className="flex justify-between text-[11px] text-slate-300">
                <span>Fixed Distance OTM</span>
                <span className="font-mono font-semibold text-emerald-300">
                  {config.otmPct}% OTM
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={30}
                step={1}
                value={config.otmPct}
                onChange={(e) => onChange({ otmPct: Number(e.target.value) })}
                className="w-full accent-emerald-500"
              />
            </div>
          )}
        </div>

        {config.strategy === "collar" && (
          <div>
            <div className="flex justify-between text-[11px]">
              <span className="text-slate-400">Protective Put Floor</span>
              <span className="font-mono text-sky-300">-{config.collarPutOtmPct}% OTM</span>
            </div>
            <input
              type="range"
              min={5}
              max={30}
              step={1}
              value={config.collarPutOtmPct}
              onChange={(e) => onChange({ collarPutOtmPct: Number(e.target.value) })}
              className="w-full accent-sky-500"
            />
          </div>
        )}

        {(config.strategy === "degen_lotto" || config.strategy === "strangle") && (
          <div>
            <div className="flex justify-between text-[11px]">
              <span className="text-slate-400">Option Ticket Budget / Cycle</span>
              <span className="font-mono text-amber-300">
                {config.lottoBudgetPct === 0
                  ? "0% (Yield-Only Shield)"
                  : `${config.lottoBudgetPct}% of Vault`}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={15}
              step={0.5}
              value={config.lottoBudgetPct}
              onChange={(e) => onChange({ lottoBudgetPct: Number(e.target.value) })}
              className="w-full accent-amber-500"
            />
            <p className="mt-1 text-[10px] text-slate-500">
              {config.lottoBudgetPct === 0
                ? "Shield Mode: spends only net collateral yield earned each cycle ($0 principal loss at expiry)."
                : config.strategy === "strangle"
                ? `Splits ${config.lottoBudgetPct}%/cycle 50/50 between OTM Calls & OTM Puts (0% liquidation risk).`
                : `Spends ${config.lottoBudgetPct}%/cycle buying OTM Calls for 10x+ moonshots (0% liquidation risk).`}
            </p>
          </div>
        )}

        {config.strategy === "risk_reversal" && (
          <div>
            <div className="flex justify-between text-[11px]">
              <span className="text-slate-400">Upside Call Delta (Funded by Put)</span>
              <span className="font-mono text-sky-300">
                {(config.riskRevCallDelta * 100).toFixed(0)}Δ Calls
              </span>
            </div>
            <input
              type="range"
              min={0.05}
              max={0.35}
              step={0.01}
              value={config.riskRevCallDelta}
              onChange={(e) => onChange({ riskRevCallDelta: Number(e.target.value) })}
              className="w-full accent-sky-500"
            />
            <p className="mt-1 text-[10px] text-slate-500">
              Sells {(config.targetDelta * 100).toFixed(0)}Δ Puts above, and uses 100% of net put premium to buy {(config.riskRevCallDelta * 100).toFixed(0)}Δ Calls.
            </p>
          </div>
        )}

        <div className="flex items-center justify-between text-xs">
          <label className="flex items-center gap-2 text-slate-300">
            <input
              type="checkbox"
              checked={config.autoCompound}
              onChange={(e) => onChange({ autoCompound: e.target.checked })}
              className="accent-indigo-500"
            />
            Auto-compound premiums
          </label>
          <label className="flex items-center gap-2 text-slate-300">
            <input
              type="checkbox"
              checked={config.roundStrikes}
              onChange={(e) => onChange({ roundStrikes: e.target.checked })}
              className="accent-indigo-500"
            />
            Snap strikes
          </label>
        </div>
      </Section>

      {/* 3. DefiLlama Collateral & Derive Borrow Stack */}
      <Section
        title="3. Stable Collateral (DefiLlama) & LTV"
        defaultOpen={
          config.strategy === "cash_secured_put" ||
          config.strategy === "wheel" ||
          config.strategy === "degen_lotto" ||
          config.strategy === "risk_reversal" ||
          config.strategy === "strangle"
        }
      >
        <div>
          <label className="mb-1 block text-[11px] text-slate-400">
            Base Collateral Yield Pool
          </label>
          <select
            value={config.collateralPoolId}
            onChange={(e) => onChange({ collateralPoolId: e.target.value })}
            className="w-full rounded-lg border border-[#253048] bg-[#0b0e16] px-2.5 py-2 text-xs text-slate-100"
          >
            <option value="none">None (0% Base Yield)</option>
            <option value="custom">Custom Fixed APR %</option>
            {pools.map((p) => (
              <option key={p.pool} value={p.pool}>
                {p.label} — {p.apy.toFixed(2)}% APY (${(p.tvlUsd / 1e6).toFixed(0)}M)
              </option>
            ))}
          </select>
        </div>

        {config.collateralPoolId === "custom" && (
          <div>
            <div className="flex justify-between text-[11px]">
              <span className="text-slate-400">Custom Stable APR</span>
              <span className="font-mono text-emerald-300">{config.customCollateralAprPct}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={20}
              step={0.1}
              value={config.customCollateralAprPct}
              onChange={(e) => onChange({ customCollateralAprPct: Number(e.target.value) })}
              className="w-full accent-emerald-500"
            />
          </div>
        )}

        {config.strategy === "degen_lotto" || config.strategy === "strangle" ? (
          <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-2 text-[11px] text-emerald-200">
            Long Options Only — Direct Margin (0% Borrow, 0% Liquidation Risk)
          </div>
        ) : (
          <>
            <div>
              <label className="mb-1 block text-[11px] text-slate-400">Margin Setup</label>
              <div className="grid grid-cols-2 gap-1 rounded-lg border border-[#232c42] bg-[#0b0e16] p-0.5 text-[10px]">
                <button
                  onClick={() => onChange({ marginMode: "borrow_usdc" })}
                  className={`rounded py-1 font-semibold ${
                    config.marginMode === "borrow_usdc"
                      ? "bg-indigo-500/30 text-indigo-200"
                      : "text-slate-400"
                  }`}
                >
                  Derive Borrow USDC
                </button>
                <button
                  onClick={() => onChange({ marginMode: "direct_margin" })}
                  className={`rounded py-1 font-semibold ${
                    config.marginMode === "direct_margin"
                      ? "bg-indigo-500/30 text-indigo-200"
                      : "text-slate-400"
                  }`}
                >
                  Direct Margin (0%)
                </button>
              </div>
            </div>

            {config.marginMode === "borrow_usdc" && (
              <div>
                <div className="flex justify-between text-[11px]">
                  <span className="text-slate-400">Target Borrow LTV</span>
                  <span
                    className={`font-mono font-semibold ${
                      config.targetLtvPct >= 65 ? "text-amber-400" : "text-emerald-300"
                    }`}
                  >
                    {config.targetLtvPct}% (Liq @ {config.liquidationThresholdPct}%)
                  </span>
                </div>
                <input
                  type="range"
                  min={15}
                  max={70}
                  step={5}
                  value={config.targetLtvPct}
                  onChange={(e) => onChange({ targetLtvPct: Number(e.target.value) })}
                  className="w-full accent-indigo-500"
                />
              </div>
            )}

            <div>
              <div className="flex justify-between text-[11px]">
                <span className="text-slate-400">Option Notional Allocation</span>
                <span className="font-mono text-slate-200">{config.optionAllocationPct}%</span>
              </div>
              <input
                type="range"
                min={25}
                max={100}
                step={5}
                value={config.optionAllocationPct}
                onChange={(e) => onChange({ optionAllocationPct: Number(e.target.value) })}
                className="w-full accent-indigo-500"
              />
            </div>
          </>
        )}
      </Section>

      {/* 4. Active Regime Filters */}
      <Section title="4. Active Regime Filters (Smart Vault)" defaultOpen={false}>
        <label className="flex items-center justify-between text-xs text-slate-200">
          <span>Momentum Breakout Guard</span>
          <input
            type="checkbox"
            checked={config.enableMomentumFilter}
            onChange={(e) => onChange({ enableMomentumFilter: e.target.checked })}
            className="accent-emerald-500"
          />
        </label>
        {config.enableMomentumFilter && (
          <div className="rounded-lg bg-[#0b0f18] p-2.5 space-y-2">
            <div className="flex justify-between text-[11px]">
              <span className="text-slate-400">Pause if Spot &gt; {config.momentumMaDays}D MA by</span>
              <span className="font-mono text-amber-300">±{config.momentumThresholdPct}%</span>
            </div>
            <input
              type="range"
              min={1}
              max={15}
              step={1}
              value={config.momentumThresholdPct}
              onChange={(e) => onChange({ momentumThresholdPct: Number(e.target.value) })}
              className="w-full accent-amber-500"
            />
          </div>
        )}

        <label className="flex items-center justify-between text-xs text-slate-200">
          <span>Minimum IV Floor</span>
          <input
            type="checkbox"
            checked={config.enableMinIvFilter}
            onChange={(e) => onChange({ enableMinIvFilter: e.target.checked })}
            className="accent-emerald-500"
          />
        </label>
        {config.enableMinIvFilter && (
          <div className="rounded-lg bg-[#0b0f18] p-2.5">
            <div className="flex justify-between text-[11px]">
              <span className="text-slate-400">Skip cycle if IV &lt;</span>
              <span className="font-mono text-amber-300">{config.minIvPct}%</span>
            </div>
            <input
              type="range"
              min={15}
              max={90}
              step={5}
              value={config.minIvPct}
              onChange={(e) => onChange({ minIvPct: Number(e.target.value) })}
              className="w-full accent-amber-500"
            />
          </div>
        )}

        <label className="flex items-center justify-between text-xs text-slate-200">
          <span>Vol-Adaptive Strike Widening</span>
          <input
            type="checkbox"
            checked={config.enableVolAdaptiveStrike}
            onChange={(e) => onChange({ enableVolAdaptiveStrike: e.target.checked })}
            className="accent-emerald-500"
          />
        </label>

        <label className="flex items-center justify-between text-xs text-slate-200">
          <span>Take-Profit / Stop-Loss Roll</span>
          <input
            type="checkbox"
            checked={config.enableTakeProfitStopLoss}
            onChange={(e) => onChange({ enableTakeProfitStopLoss: e.target.checked })}
            className="accent-emerald-500"
          />
        </label>
        {config.enableTakeProfitStopLoss && (
          <div className="rounded-lg bg-[#0b0f18] p-2.5 space-y-2 text-[11px]">
            <div className="flex justify-between">
              <span className="text-slate-400">Take-Profit Close</span>
              <span className="font-mono text-emerald-300">{config.takeProfitPct}% captured</span>
            </div>
            <input
              type="range"
              min={40}
              max={90}
              step={5}
              value={config.takeProfitPct}
              onChange={(e) => onChange({ takeProfitPct: Number(e.target.value) })}
              className="w-full accent-emerald-500"
            />
            <div className="flex justify-between">
              <span className="text-slate-400">Stop-Loss Close</span>
              <span className="font-mono text-rose-300">{config.stopLossMultiple}x entry</span>
            </div>
            <input
              type="range"
              min={1.5}
              max={5}
              step={0.5}
              value={config.stopLossMultiple}
              onChange={(e) => onChange({ stopLossMultiple: Number(e.target.value) })}
              className="w-full accent-rose-500"
            />
          </div>
        )}
      </Section>

      {/* 5. Friction & Platform Business Model */}
      <Section title="5. Slippage, Fees & Platform Revenue" defaultOpen>
        <div>
          <div className="mb-1 flex items-center justify-between text-[11px]">
            <span className="text-slate-400">Bid-Ask Slippage Haircut</span>
            <span className="font-mono text-rose-300">{config.slippageHaircutPct}% of prem</span>
          </div>
          <input
            type="range"
            min={0}
            max={30}
            step={1}
            value={config.slippageHaircutPct}
            onChange={(e) => onChange({ slippageHaircutPct: Number(e.target.value) })}
            className="w-full accent-rose-500"
          />
          {live && (
            <button
              onClick={() => onChange({ slippageHaircutPct: Math.round(live.avgSpreadHaircutPct) })}
              className="mt-1 inline-flex items-center gap-1 text-[10px] text-indigo-300 hover:text-indigo-200"
            >
              <Zap className="h-3 w-3" />
              Sync live Derive {live.currency} spread ({live.avgSpreadHaircutPct}%)
            </button>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <div className="flex justify-between text-[11px]">
              <span className="text-slate-400">Mgmt Fee</span>
              <span className="font-mono text-slate-200">{config.managementFeeAnnualPct}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={3}
              step={0.25}
              value={config.managementFeeAnnualPct}
              onChange={(e) => onChange({ managementFeeAnnualPct: Number(e.target.value) })}
              className="w-full accent-indigo-500"
            />
          </div>
          <div>
            <div className="flex justify-between text-[11px]">
              <span className="text-slate-400">Perf Fee</span>
              <span className="font-mono text-slate-200">{config.performanceFeePct}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={30}
              step={1}
              value={config.performanceFeePct}
              onChange={(e) => onChange({ performanceFeePct: Number(e.target.value) })}
              className="w-full accent-indigo-500"
            />
          </div>
        </div>

        <div>
          <div className="flex justify-between text-[11px]">
            <span className="text-slate-400">Hidden Spread Markup (Dual Inv.)</span>
            <span className="font-mono text-amber-300">{config.hiddenSpreadMarkupPct}%</span>
          </div>
          <input
            type="range"
            min={0}
            max={25}
            step={1}
            value={config.hiddenSpreadMarkupPct}
            onChange={(e) => onChange({ hiddenSpreadMarkupPct: Number(e.target.value) })}
            className="w-full accent-amber-500"
          />
        </div>

        <div>
          <div className="flex justify-between text-[11px]">
            <span className="text-slate-400">Target Vault TVL (for ARR & Liq.)</span>
            <span className="font-mono font-semibold text-emerald-300">
              ${(config.targetVaultTvlUsd / 1_000_000).toFixed(1)}M
            </span>
          </div>
          <input
            type="range"
            min={500000}
            max={50000000}
            step={500000}
            value={config.targetVaultTvlUsd}
            onChange={(e) => onChange({ targetVaultTvlUsd: Number(e.target.value) })}
            className="w-full accent-emerald-500"
          />
        </div>
      </Section>
    </aside>
  );
}
