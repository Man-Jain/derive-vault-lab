import type {
  BacktestConfig,
  DailyRatePoint,
  MarketHistoryBundle,
  SweepCell,
} from "../types";
import { runBacktest, runBasketBacktest } from "./simulator";

export const SWEEP_TENORS = [1, 3, 7, 14, 30];
export const SWEEP_DELTAS = [0.05, 0.1, 0.15, 0.2, 0.3];

export function runParameterSweep(
  bundle: MarketHistoryBundle,
  collateralRates: DailyRatePoint[],
  baseConfig: BacktestConfig
): SweepCell[] {
  return runBasketParameterSweep([bundle], collateralRates, baseConfig);
}

export function runBasketParameterSweep(
  bundles: MarketHistoryBundle[],
  collateralRates: DailyRatePoint[],
  baseConfig: BacktestConfig
): SweepCell[] {
  const cells: SweepCell[] = [];
  for (const tenorDays of SWEEP_TENORS) {
    for (const targetDelta of SWEEP_DELTAS) {
      const cfg: BacktestConfig = {
        ...baseConfig,
        tenorDays,
        strikeMode: "delta",
        targetDelta,
      };
      try {
        const res =
          bundles.length > 1
            ? runBasketBacktest(bundles, collateralRates, cfg)
            : runBacktest(bundles[0], collateralRates, cfg);
        cells.push({
          tenorDays,
          targetDelta,
          netReturnPct: Number(res.metrics.netReturnPct.toFixed(2)),
          annualizedApyPct: Number(res.metrics.annualizedApyPct.toFixed(2)),
          alphaVsHodlPct: Number(res.metrics.alphaVsHodlPct.toFixed(2)),
          winRatePct: Number(res.metrics.winRatePct.toFixed(1)),
          maxDrawdownPct: Number(res.metrics.maxDrawdownPct.toFixed(2)),
          sharpeRatio: Number(res.metrics.sharpeRatio.toFixed(2)),
          verdict: res.viability.verdict,
        });
      } catch {
        cells.push({
          tenorDays,
          targetDelta,
          netReturnPct: 0,
          annualizedApyPct: 0,
          alphaVsHodlPct: 0,
          winRatePct: 0,
          maxDrawdownPct: 0,
          sharpeRatio: 0,
          verdict: "NOT_VIABLE",
        });
      }
    }
  }
  return cells;
}
