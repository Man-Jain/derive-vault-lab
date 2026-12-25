import type { BacktestConfig } from "./types";

export interface StrategyPreset {
  id: string;
  name: string;
  subtitle: string;
  badge: string;
  config: Partial<BacktestConfig>;
}

export const SUSDE_POOL_ID = "66985a81-9c51-46ca-9977-42b4fe7bc6df";
export const SUSDS_POOL_ID = "d8c4eff5-c8a9-46fc-a888-057c4c668e72";

export function makeDefaultConfig(): BacktestConfig {
  const today = new Date().toISOString().slice(0, 10);
  const yearAgo = new Date(Date.now() - 365 * 86400 * 1000).toISOString().slice(0, 10);
  return {
    currency: "BTC",
    strategy: "covered_call",
    pricingMode: "hybrid",
    startDate: yearAgo,
    endDate: today,
    initialCapitalUsd: 100_000,

    tenorDays: 7,
    strikeMode: "delta",
    targetDelta: 0.15,
    otmPct: 10,
    roundStrikes: true,
    autoCompound: true,
    collarPutOtmPct: 15,

    collateralPoolId: SUSDE_POOL_ID,
    customCollateralAprPct: 4.7,
    marginMode: "borrow_usdc",
    targetLtvPct: 50,
    liquidationThresholdPct: 80,
    optionAllocationPct: 100,

    enableMinIvFilter: false,
    minIvPct: 45,
    enableMomentumFilter: false,
    momentumMaDays: 20,
    momentumThresholdPct: 5,
    enableVolAdaptiveStrike: false,
    volAdaptiveMultiplier: 1.25,
    enableTakeProfitStopLoss: false,
    takeProfitPct: 75,
    stopLossMultiple: 2.5,

    slippageHaircutPct: 10,
    useDeriveFees: true,
    managementFeeAnnualPct: 1.0,
    performanceFeePct: 15,
    hiddenSpreadMarkupPct: 0,
    targetVaultTvlUsd: 5_000_000,
  };
}

export const STRATEGY_PRESETS: StrategyPreset[] = [
  {
    id: "btc-cc-unfiltered",
    name: "BTC Weekly Covered Call",
    subtitle: "Classic 7D 15Δ mechanical vault (unfiltered)",
    badge: "CRYPTO CC",
    config: {
      currency: "BTC",
      strategy: "covered_call",
      tenorDays: 7,
      strikeMode: "delta",
      targetDelta: 0.15,
      enableMinIvFilter: false,
      enableMomentumFilter: false,
      enableVolAdaptiveStrike: false,
      slippageHaircutPct: 8,
      targetVaultTvlUsd: 10_000_000,
    },
  },
  {
    id: "btc-cc-active",
    name: "BTC Active Covered Call",
    subtitle: "Skips bull breakouts + low IV (Anchorage playbook)",
    badge: "SMART VAULT",
    config: {
      currency: "BTC",
      strategy: "covered_call",
      tenorDays: 7,
      strikeMode: "delta",
      targetDelta: 0.12,
      enableMinIvFilter: true,
      minIvPct: 45,
      enableMomentumFilter: true,
      momentumMaDays: 20,
      momentumThresholdPct: 4,
      enableVolAdaptiveStrike: true,
      slippageHaircutPct: 8,
      targetVaultTvlUsd: 10_000_000,
    },
  },
  {
    id: "nvda-susde-put",
    name: "NVDA sUSDe + 50% LTV Put",
    subtitle: "Derive RWA yield stack (sUSDe + 0.5% borrow + 30D OTM Put)",
    badge: "RWA STACK",
    config: {
      currency: "NVDA",
      strategy: "cash_secured_put",
      tenorDays: 30,
      strikeMode: "delta",
      targetDelta: 0.15,
      collateralPoolId: SUSDE_POOL_ID,
      marginMode: "borrow_usdc",
      targetLtvPct: 50,
      optionAllocationPct: 100,
      enableMinIvFilter: false,
      enableMomentumFilter: false,
      slippageHaircutPct: 14,
      targetVaultTvlUsd: 3_000_000,
    },
  },
  {
    id: "us100-susde-put",
    name: "US100 sUSDe + 50% LTV Put",
    subtitle: "Nasdaq-100 lower-vol buffer vault on Derive RWA",
    badge: "INDEX RWA",
    config: {
      currency: "US100",
      strategy: "cash_secured_put",
      tenorDays: 30,
      strikeMode: "delta",
      targetDelta: 0.15,
      collateralPoolId: SUSDE_POOL_ID,
      marginMode: "borrow_usdc",
      targetLtvPct: 50,
      optionAllocationPct: 100,
      enableMinIvFilter: false,
      enableMomentumFilter: false,
      slippageHaircutPct: 14,
      targetVaultTvlUsd: 3_000_000,
    },
  },
  {
    id: "eth-dual-wheel",
    name: "ETH 3D Dual Investment Wheel",
    subtitle: "Buy Low ↔ Sell High with 15% hidden spread markup",
    badge: "DUAL INV",
    config: {
      currency: "ETH",
      strategy: "wheel",
      tenorDays: 3,
      strikeMode: "delta",
      targetDelta: 0.25,
      collateralPoolId: SUSDE_POOL_ID,
      marginMode: "direct_margin",
      optionAllocationPct: 100,
      hiddenSpreadMarkupPct: 15,
      managementFeeAnnualPct: 0,
      performanceFeePct: 0,
      slippageHaircutPct: 10,
      targetVaultTvlUsd: 5_000_000,
    },
  },
];
