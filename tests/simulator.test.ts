import { describe, expect, it } from "vitest";
import { runBacktest, runBasketBacktest } from "../src/lib/engine/simulator";
import { runBasketParameterSweep, runParameterSweep } from "../src/lib/engine/sweep";
import { makeDefaultConfig } from "../src/lib/presets";
import type { DailyRatePoint, DailySpotCandle, MarketHistoryBundle } from "../src/lib/types";

function makeSyntheticBundle(prices: number[], currency = "BTC"): MarketHistoryBundle {
  const startMs = Date.UTC(2026, 0, 1);
  const spotCandles: DailySpotCandle[] = prices.map((p, i) => {
    const date = new Date(startMs + i * 86400 * 1000).toISOString().slice(0, 10);
    return {
      date,
      timestamp: Math.floor((startMs + i * 86400 * 1000) / 1000),
      open: p,
      high: p * 1.015,
      low: p * 0.985,
      close: p,
      source: "derive",
    };
  });

  const ivSeries = spotCandles.map((c) => ({
    date: c.date,
    iv: 0.6,
    source: "deribit_dvol" as const,
  }));

  const deriveBorrowRates: DailyRatePoint[] = spotCandles.map((c) => ({
    date: c.date,
    supplyApy: 0.001,
    borrowApy: 0.005,
  }));

  return {
    currency,
    fetchedAt: Date.now(),
    live: {
      currency,
      riskUniverseId: 1,
      riskUniverseName: "PRIME",
      spotPrice: prices[prices.length - 1],
      spotPrice24h: prices[prices.length - 2] ?? prices[0],
      liveOptionCount: 500,
      totalOptionOpenInterestUsd: 50_000_000,
      avgSpreadHaircutPct: 8,
      atmIv: 0.6,
      takerFeeRate: 0.0003,
      makerFeeRate: 0.0001,
      markPriceFeeCap: 0.125,
      strikeStep: 500,
      usdcPoolAvailableUsd: 20_000_000,
      usdcPoolBorrowApy: 0.005,
      usdcPoolSupplyApy: 0.001,
      usdcPoolTotalSupplyUsd: 25_000_000,
      settlementCount: 0,
      earliestSettlementDate: null,
      earliestIndexDate: spotCandles[0].date,
    },
    spotCandles,
    ivSeries,
    deriveBorrowRates,
    settlements: [],
    deriveTrades: [],
    deriveTradeWindow: { startDate: null, endDate: null, totalTrades: 0 },
  };
}

describe("Covered Call & Structured Vault Simulator", () => {
  it("covered call beats HODL in a flat sideways market", () => {
    const flatPrices = Array.from({ length: 65 }, (_, i) => 50000 + Math.sin(i / 3) * 400);
    const bundle = makeSyntheticBundle(flatPrices);
    const cfg = {
      ...makeDefaultConfig(),
      strategy: "covered_call" as const,
      pricingMode: "calibrated_iv" as const,
      startDate: bundle.spotCandles[0].date,
      endDate: bundle.spotCandles[bundle.spotCandles.length - 1].date,
      tenorDays: 7,
      targetDelta: 0.15,
      slippageHaircutPct: 5,
      managementFeeAnnualPct: 1,
      performanceFeePct: 15,
    };

    const res = runBacktest(bundle, [], cfg);
    expect(res.metrics.activeCycles).toBeGreaterThanOrEqual(8);
    expect(res.metrics.grossOptionPremiumsUsd).toBeGreaterThan(0);
    expect(res.metrics.alphaVsHodlPct).toBeGreaterThan(1);
    expect(res.metrics.coinReturnPct).toBeGreaterThan(0);
  });

  it("covered call caps upside in a violent bull breakout vs momentum-filtered vault", () => {
    // +1.2% daily bull run for 45 days (~+70%)
    const bullPrices = Array.from({ length: 50 }, (_, i) => 40000 * Math.pow(1.012, i));
    const bundle = makeSyntheticBundle(bullPrices);
    const baseCfg = {
      ...makeDefaultConfig(),
      strategy: "covered_call" as const,
      pricingMode: "calibrated_iv" as const,
      startDate: bundle.spotCandles[0].date,
      endDate: bundle.spotCandles[bundle.spotCandles.length - 1].date,
      tenorDays: 7,
      targetDelta: 0.25,
      slippageHaircutPct: 5,
    };

    const unfiltered = runBacktest(bundle, [], { ...baseCfg, enableMomentumFilter: false });
    const filtered = runBacktest(bundle, [], {
      ...baseCfg,
      enableMomentumFilter: true,
      momentumMaDays: 10,
      momentumThresholdPct: 3,
    });

    expect(unfiltered.metrics.alphaVsHodlPct).toBeLessThan(0);
    expect(filtered.metrics.skippedCycles).toBeGreaterThan(0);
    expect(filtered.metrics.netReturnPct).toBeGreaterThan(unfiltered.metrics.netReturnPct);
  });

  it("sUSDe + 50% LTV cash-secured put stacks positive carry + option premium and flags crash LTV", () => {
    // Stable market first, then sharp -35% crash to stress LTV
    const prices = [
      ...Array.from({ length: 30 }, () => 140),
      ...Array.from({ length: 15 }, (_, i) => 140 * (1 - 0.025 * (i + 1))),
    ];
    const bundle = makeSyntheticBundle(prices);
    const colRates: DailyRatePoint[] = bundle.spotCandles.map((c) => ({
      date: c.date,
      supplyApy: 0.05,
      borrowApy: 0,
    }));

    const cfg = {
      ...makeDefaultConfig(),
      strategy: "cash_secured_put" as const,
      pricingMode: "calibrated_iv" as const,
      startDate: bundle.spotCandles[0].date,
      endDate: bundle.spotCandles[bundle.spotCandles.length - 1].date,
      tenorDays: 14,
      targetDelta: 0.2,
      collateralPoolId: "custom",
      customCollateralAprPct: 5.0,
      marginMode: "borrow_usdc" as const,
      targetLtvPct: 60,
      liquidationThresholdPct: 80,
    };

    const res = runBacktest(bundle, colRates, cfg);
    expect(res.metrics.collateralYieldUsd).toBeGreaterThan(0);
    expect(res.metrics.borrowInterestUsd).toBeGreaterThan(0);
    expect(res.metrics.collateralYieldUsd).toBeGreaterThan(res.metrics.borrowInterestUsd);
    expect(res.metrics.peakLtvPct).toBeGreaterThan(60);
  });

  it("wheel switches from PUT to CALL upon downside assignment", () => {
    const prices = [
      ...Array.from({ length: 8 }, (_, i) => 100 - i * 3), // drops from 100 -> 79 (assigns put!)
      ...Array.from({ length: 14 }, () => 80), // stays around 80 while selling calls
    ];
    const bundle = makeSyntheticBundle(prices);
    const cfg = {
      ...makeDefaultConfig(),
      strategy: "wheel" as const,
      pricingMode: "calibrated_iv" as const,
      startDate: bundle.spotCandles[0].date,
      endDate: bundle.spotCandles[bundle.spotCandles.length - 1].date,
      tenorDays: 7,
      targetDelta: 0.35,
      roundStrikes: false,
    };

    const res = runBacktest(bundle, [], cfg);
    expect(res.cycles[0].leg).toBe("PUT");
    expect(res.cycles[0].wasAssigned).toBe(true);
    expect(res.cycles[1].leg).toBe("CALL");
  });

  it("parameter sweep generates 25 cells quickly", () => {
    const prices = Array.from({ length: 40 }, (_, i) => 50000 + Math.sin(i / 4) * 1500);
    const bundle = makeSyntheticBundle(prices);
    const cfg = {
      ...makeDefaultConfig(),
      pricingMode: "calibrated_iv" as const,
      startDate: bundle.spotCandles[0].date,
      endDate: bundle.spotCandles[bundle.spotCandles.length - 1].date,
    };

    const cells = runParameterSweep(bundle, [], cfg);
    expect(cells).toHaveLength(25);
  });

  it("degen_lotto captures moonshot bull rallies with zero liquidation risk", () => {
    // 14 days flat, then violent +55% bull surge
    const prices = [
      ...Array.from({ length: 15 }, () => 100),
      ...Array.from({ length: 15 }, (_, i) => 100 * Math.pow(1.03, i + 1)),
    ];
    const bundle = makeSyntheticBundle(prices);
    const cfg = {
      ...makeDefaultConfig(),
      currency: "SOL",
      strategy: "degen_lotto" as const,
      pricingMode: "calibrated_iv" as const,
      startDate: bundle.spotCandles[0].date,
      endDate: bundle.spotCandles[bundle.spotCandles.length - 1].date,
      tenorDays: 14,
      targetDelta: 0.15,
      lottoBudgetPct: 3,
      collateralPoolId: "custom",
      customCollateralAprPct: 5.0,
      roundStrikes: false,
    };

    const res = runBacktest(bundle, [], cfg);
    expect(res.metrics.liquidationCount).toBe(0);
    expect(res.metrics.netReturnPct).toBeGreaterThan(15);
    expect(res.metrics.bestCyclePct).toBeGreaterThan(15);
    expect(res.cycles.some((c) => c.leg === "LOTTO_CALL")).toBe(true);
  });

  it("risk_reversal funds upside calls using short put proceeds", () => {
    // Strong rally from 50k -> 70k
    const prices = Array.from({ length: 30 }, (_, i) => 50000 * Math.pow(1.012, i));
    const bundle = makeSyntheticBundle(prices);
    const cfg = {
      ...makeDefaultConfig(),
      strategy: "risk_reversal" as const,
      pricingMode: "calibrated_iv" as const,
      startDate: bundle.spotCandles[0].date,
      endDate: bundle.spotCandles[bundle.spotCandles.length - 1].date,
      tenorDays: 14,
      targetDelta: 0.25,
      riskRevCallDelta: 0.15,
      marginMode: "direct_margin" as const,
      roundStrikes: false,
    };

    const res = runBacktest(bundle, [], cfg);
    expect(res.metrics.grossOptionPremiumsUsd).toBeGreaterThan(0);
    expect(res.metrics.protectivePutCostUsd).toBeGreaterThan(0);
    expect(res.metrics.netReturnPct).toBeGreaterThan(10);
    expect(res.cycles[0].leg).toBe("RISK_REV");
  });

  it("strangle volatility bomb wins big on violent crash or rally", () => {
    // Violent -40% crash over 14 days
    const prices = Array.from({ length: 20 }, (_, i) => 2000 * Math.pow(0.965, i));
    const bundle = makeSyntheticBundle(prices);
    const cfg = {
      ...makeDefaultConfig(),
      currency: "ETH",
      strategy: "strangle" as const,
      pricingMode: "calibrated_iv" as const,
      startDate: bundle.spotCandles[0].date,
      endDate: bundle.spotCandles[bundle.spotCandles.length - 1].date,
      tenorDays: 14,
      targetDelta: 0.15,
      lottoBudgetPct: 4,
      roundStrikes: false,
    };

    const res = runBacktest(bundle, [], cfg);
    expect(res.metrics.liquidationCount).toBe(0);
    expect(res.metrics.netReturnPct).toBeGreaterThan(10);
    expect(res.cycles[0].leg).toBe("STRANGLE");
  });

  it("yield-only shield strangle preserves 100% principal at expiry even in flat markets", () => {
    const flatPrices = Array.from({ length: 65 }, () => 50000);
    const bundle = makeSyntheticBundle(flatPrices, "BTC");
    const cfg = {
      ...makeDefaultConfig(),
      currency: "BTC",
      strategy: "strangle" as const,
      pricingMode: "calibrated_iv" as const,
      startDate: bundle.spotCandles[0].date,
      endDate: bundle.spotCandles[bundle.spotCandles.length - 1].date,
      tenorDays: 30,
      strikeMode: "otm_pct" as const,
      otmPct: 16,
      lottoBudgetPct: 0,
      collateralPoolId: "custom",
      customCollateralAprPct: 4.8,
      managementFeeAnnualPct: 1.0,
      performanceFeePct: 15,
      roundStrikes: false,
    };

    const res = runBacktest(bundle, [], cfg);
    expect(res.metrics.endEquityUsd).toBeGreaterThanOrEqual(cfg.initialCapitalUsd - 0.01);
    for (const c of res.cycles) {
      expect(c.endEquityUsd).toBeGreaterThanOrEqual(cfg.initialCapitalUsd - 0.01);
    }
  });

  it("runBasketBacktest runs 50/50 BTC+ETH shield strangle and sweep cleanly", () => {
    const btcFlat = Array.from({ length: 65 }, () => 50000);
    const ethBreakout = [
      ...Array.from({ length: 31 }, () => 2000),
      ...Array.from({ length: 34 }, (_, i) => 2000 * Math.pow(1.015, i + 1)), // big rally in cycle 2
    ];
    const btcBundle = makeSyntheticBundle(btcFlat, "BTC");
    const ethBundle = makeSyntheticBundle(ethBreakout, "ETH");
    const cfg = {
      ...makeDefaultConfig(),
      currency: "BTC+ETH",
      strategy: "strangle" as const,
      pricingMode: "calibrated_iv" as const,
      startDate: btcBundle.spotCandles[0].date,
      endDate: btcBundle.spotCandles[btcBundle.spotCandles.length - 1].date,
      tenorDays: 30,
      strikeMode: "otm_pct" as const,
      otmPct: 16,
      lottoBudgetPct: 0,
      collateralPoolId: "custom",
      customCollateralAprPct: 5.0,
      managementFeeAnnualPct: 0,
      performanceFeePct: 15,
      roundStrikes: false,
    };

    const res = runBasketBacktest([btcBundle, ethBundle], [], cfg);
    expect(res.metrics.liquidationCount).toBe(0);
    expect(res.metrics.netReturnPct).toBeGreaterThan(0.5);
    expect(res.cycles.length).toBeGreaterThanOrEqual(2);
    expect(res.cycles[0].endEquityUsd).toBeGreaterThanOrEqual(cfg.initialCapitalUsd - 0.01);

    const sweep = runBasketParameterSweep([btcBundle, ethBundle], [], cfg);
    expect(sweep).toHaveLength(25);
  });
});
