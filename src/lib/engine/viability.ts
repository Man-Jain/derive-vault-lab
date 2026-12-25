import type {
  BacktestConfig,
  BacktestResult,
  LiveMarketSnapshot,
  ViabilityFlag,
} from "../types";

export function scoreViability(
  config: BacktestConfig,
  m: BacktestResult["metrics"],
  live: LiveMarketSnapshot
): BacktestResult["viability"] {
  const flags: ViabilityFlag[] = [];
  let score = 60;

  // 1. Depositor Benchmark Alpha check
  const isCoinStrategy = config.strategy === "covered_call" || config.strategy === "collar";
  if (isCoinStrategy) {
    if (m.alphaVsHodlPct >= 2) {
      score += 18;
      flags.push({
        id: "alpha",
        severity: "pass",
        title: `Beat Buy & Hold by +${m.alphaVsHodlPct.toFixed(1)}%`,
        detail: `Net return (${m.netReturnPct.toFixed(1)}%) outperformed plain ${config.currency} HODL (${m.hodlReturnPct.toFixed(1)}%), growing coin balance by ${m.coinReturnPct >= 0 ? "+" : ""}${m.coinReturnPct.toFixed(1)}%.`,
      });
    } else if (m.alphaVsHodlPct >= -3) {
      score += 4;
      flags.push({
        id: "alpha",
        severity: "warn",
        title: `Roughly flat vs HODL (${m.alphaVsHodlPct >= 0 ? "+" : ""}${m.alphaVsHodlPct.toFixed(1)}%)`,
        detail: `Users took options complexity and smart-contract risk for marginal alpha over just holding ${config.currency}. Try enabling the Momentum Guard or lowering delta.`,
      });
    } else {
      score -= 22;
      flags.push({
        id: "alpha",
        severity: "fail",
        title: `Underperformed HODL by ${m.alphaVsHodlPct.toFixed(1)}% ("Yield Illusion")`,
        detail: `Collected $${Math.round(m.grossOptionPremiumsUsd).toLocaleString()} in premiums, but upside caps erased $${Math.round(Math.abs(m.assignmentLossesUsd)).toLocaleString()} — users lost ${Math.abs(m.coinReturnPct).toFixed(1)}% of their ${config.currency} stack.`,
      });
    }
  } else {
    // Cash-Secured Put / Wheel benchmarked against safe DefiLlama stable yield
    if (m.alphaVsStablePct >= 2.5 && m.netReturnPct > 0) {
      score += 18;
      flags.push({
        id: "alpha",
        severity: "pass",
        title: `Beat Safe Stable Yield by +${m.alphaVsStablePct.toFixed(1)}%`,
        detail: `Delivered ${m.annualizedApyPct.toFixed(1)}% annualized net APY vs ${m.stableReturnPct.toFixed(1)}% period return from passive stable staking.`,
      });
    } else if (m.netReturnPct > 0) {
      score += 2;
      flags.push({
        id: "alpha",
        severity: "warn",
        title: `Thin spread over risk-free yield (${m.alphaVsStablePct >= 0 ? "+" : ""}${m.alphaVsStablePct.toFixed(1)}%)`,
        detail: `After slippage, fees, and assignment hits, net yield barely beat passive sUSDe/stable staking.`,
      });
    } else {
      score -= 25;
      flags.push({
        id: "alpha",
        severity: "fail",
        title: `Negative Net Return (${m.netReturnPct.toFixed(1)}%)`,
        detail: `Crash assignment losses ($${Math.round(Math.abs(m.assignmentLossesUsd)).toLocaleString()}) wiped out all option premiums and base stable interest.`,
      });
    }
  }

  // 2. Tail-Risk / "Pennies in Front of a Steamroller" Check
  const assignmentToPremiumRatio =
    m.grossOptionPremiumsUsd > 0
      ? Math.abs(m.assignmentLossesUsd) / m.grossOptionPremiumsUsd
      : 0;
  if (assignmentToPremiumRatio > 0.85 || m.worstCyclePct < -12) {
    score -= 15;
    flags.push({
      id: "tail",
      severity: "fail",
      title: `Severe Tail-Risk Bleed (Worst cycle: ${m.worstCyclePct.toFixed(1)}%)`,
      detail: `Assignment/cap losses ate ${(assignmentToPremiumRatio * 100).toFixed(0)}% of all collected premiums. A single volatile week can wipe out months of yield.`,
    });
  } else if (assignmentToPremiumRatio > 0.45 || m.worstCyclePct < -6) {
    score -= 5;
    flags.push({
      id: "tail",
      severity: "warn",
      title: `Moderate Assignment Drag (${(assignmentToPremiumRatio * 100).toFixed(0)}% of premiums)`,
      detail: `Worst single cycle was ${m.worstCyclePct.toFixed(1)}%. Consider further OTM strikes (10-15Δ) or Vol-Adaptive shifting.`,
    });
  } else {
    score += 10;
    flags.push({
      id: "tail",
      severity: "pass",
      title: `Controlled Tail Risk (${m.winRatePct.toFixed(0)}% OTM win rate)`,
      detail: `Assignment drag was only ${(assignmentToPremiumRatio * 100).toFixed(0)}% of premiums; worst cycle ${m.worstCyclePct.toFixed(1)}%.`,
    });
  }

  // 3. Carry & Margin Liquidation Check (Borrow Mode)
  if (!isCoinStrategy && config.marginMode === "borrow_usdc") {
    if (m.liquidationCount > 0) {
      score -= 25;
      flags.push({
        id: "margin",
        severity: "fail",
        title: `Liquidation Threshold Breached (${m.liquidationCount}x, Peak LTV ${m.peakLtvPct.toFixed(1)}%)`,
        detail: `During a crash, effective LTV crossed Derive's ${config.liquidationThresholdPct}% liquidation limit. Lower Target LTV below 45% or move strike further OTM.`,
      });
    } else if (m.negativeCarryDaysPct > 20 || m.peakLtvPct > config.liquidationThresholdPct - 8) {
      score -= 8;
      flags.push({
        id: "margin",
        severity: "warn",
        title: `Tight Margin / Carry Stress (Peak LTV ${m.peakLtvPct.toFixed(1)}%)`,
        detail: `Derive borrow APY exceeded collateral APY on ${m.negativeCarryDaysPct.toFixed(0)}% of days.`,
      });
    } else {
      score += 8;
      flags.push({
        id: "margin",
        severity: "pass",
        title: `Healthy Positive Carry & LTV Buffer (Peak ${m.peakLtvPct.toFixed(1)}%)`,
        detail: `Stayed safely below the ${config.liquidationThresholdPct}% liquidation threshold with zero liquidations and positive net collateral carry.`,
      });
    }
  }

  // 4. Platform Revenue & Business Viability
  if (m.projectedAnnualPlatformRevUsd >= 250_000) {
    score += 10;
    flags.push({
      id: "revenue",
      severity: "pass",
      title: `Strong Platform Revenue (~$${Math.round(m.projectedAnnualPlatformRevUsd).toLocaleString()}/yr)`,
      detail: `At $${(config.targetVaultTvlUsd / 1e6).toFixed(1)}M TVL, effective platform take is ${m.platformYieldOnCapitalAnnualPct.toFixed(2)}%/yr (~$${(m.tvlFor1mArrUsd / 1e6).toFixed(1)}M TVL needed for $1M ARR).`,
    });
  } else if (m.projectedAnnualPlatformRevUsd >= 75_000) {
    score += 2;
    flags.push({
      id: "revenue",
      severity: "warn",
      title: `Modest Platform Revenue (~$${Math.round(m.projectedAnnualPlatformRevUsd).toLocaleString()}/yr)`,
      detail: `Effective take is ${m.platformYieldOnCapitalAnnualPct.toFixed(2)}%/yr — requires ~$${Number.isFinite(m.tvlFor500kArrUsd) ? (m.tvlFor500kArrUsd / 1e6).toFixed(1) : "∞"}M TVL to reach $500K ARR.`,
    });
  } else {
    score -= 10;
    flags.push({
      id: "revenue",
      severity: "fail",
      title: `Sub-Scale Revenue (~$${Math.round(m.projectedAnnualPlatformRevUsd).toLocaleString()}/yr)`,
      detail: `At $${(config.targetVaultTvlUsd / 1e6).toFixed(1)}M TVL, fee revenue likely won't cover audits, licensing, and ops.`,
    });
  }

  // 5. Derive Live Liquidity Capacity Reality Check
  if (m.liquidityUtilizationRatioPct > 80) {
    score -= 15;
    flags.push({
      id: "liquidity",
      severity: "fail",
      title: `Exceeds Live Derive Liquidity (${m.liquidityUtilizationRatioPct.toFixed(0)}% of capacity)`,
      detail: `Target $${(config.targetVaultTvlUsd / 1e6).toFixed(1)}M TVL vs ~$${(live.totalOptionOpenInterestUsd / 1e6).toFixed(2)}M live ${config.currency} option OI and $${(live.usdcPoolAvailableUsd / 1e6).toFixed(2)}M ${live.riskUniverseName} USDC pool. You will need direct RFQ market makers or Deribit routing at this scale.`,
    });
  } else if (m.liquidityUtilizationRatioPct > 30) {
    score -= 4;
    flags.push({
      id: "liquidity",
      severity: "warn",
      title: `Pilot-Sized Liquidity Fit (${m.liquidityUtilizationRatioPct.toFixed(0)}% of live capacity)`,
      detail: `Works for an initial pilot on Derive (${live.riskUniverseName} USDC pool: $${(live.usdcPoolAvailableUsd / 1e6).toFixed(2)}M), but scaling past $${(config.targetVaultTvlUsd / 1e6).toFixed(1)}M will widen RFQ spreads.`,
    });
  } else {
    score += 6;
    flags.push({
      id: "liquidity",
      severity: "pass",
      title: `Comfortable Derive Liquidity Fit (${m.liquidityUtilizationRatioPct.toFixed(0)}% of capacity)`,
      detail: `Target $${(config.targetVaultTvlUsd / 1e6).toFixed(1)}M TVL fits cleanly within live ${config.currency} OI ($${(live.totalOptionOpenInterestUsd / 1e6).toFixed(2)}M) and ${live.riskUniverseName} USDC pool ($${(live.usdcPoolAvailableUsd / 1e6).toFixed(2)}M).`,
    });
  }

  const clampedScore = Math.max(0, Math.min(100, Math.round(score)));
  const hasCriticalFail = flags.some((f) => f.severity === "fail" && (f.id === "alpha" || f.id === "margin"));

  let verdict: "VIABLE" | "NEEDS_TUNING" | "NOT_VIABLE";
  let headline: string;
  if (clampedScore >= 72 && !hasCriticalFail) {
    verdict = "VIABLE";
    headline = "Economically viable configuration — positive depositor edge and sustainable fee unit economics.";
  } else if (clampedScore >= 45) {
    verdict = "NEEDS_TUNING";
    headline = "Mixed viability — promising base economics, but specific risk or liquidity traps need tuning before launch.";
  } else {
    verdict = "NOT_VIABLE";
    headline = "Not viable as configured — depositors bleed against benchmark or face unacceptable tail/liquidation risk.";
  }

  return { verdict, score: clampedScore, headline, flags };
}
