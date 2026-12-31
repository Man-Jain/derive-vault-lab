import type {
  BacktestConfig,
  BacktestResult,
  CycleRecord,
  DailyEquityPoint,
  DailyRatePoint,
  LiveMarketSnapshot,
  MarketHistoryBundle,
} from "../types";
import {
  blackScholes,
  roundStrike,
  strikeFromTargetDelta,
} from "./black-scholes";
import { findDeriveReplayMatch } from "./replay";
import { scoreViability } from "./viability";

function dateDiffDays(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}

function buildRateLookup(series: DailyRatePoint[], fallbackSupply: number, fallbackBorrow: number) {
  const map = new Map<string, DailyRatePoint>();
  for (const r of series) map.set(r.date, r);
  const sortedDates = series.map((r) => r.date);

  return (date: string): { supplyApy: number; borrowApy: number } => {
    const exact = map.get(date);
    if (exact) return { supplyApy: exact.supplyApy, borrowApy: exact.borrowApy };
    if (sortedDates.length === 0) {
      return { supplyApy: fallbackSupply, borrowApy: fallbackBorrow };
    }
    // Nearest prior date (or earliest if date predates series)
    let lo = 0;
    let hi = sortedDates.length - 1;
    let ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (sortedDates[mid] <= date) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    const found = map.get(sortedDates[ans])!;
    return { supplyApy: found.supplyApy, borrowApy: found.borrowApy };
  };
}

function computeRollingSma(closes: number[], idx: number, window: number): number {
  const start = Math.max(0, idx - window + 1);
  let sum = 0;
  let count = 0;
  for (let i = start; i <= idx; i++) {
    sum += closes[i];
    count++;
  }
  return count > 0 ? sum / count : closes[idx];
}

function computeRealizedVol(closes: number[], idx: number, window: number): number {
  const start = Math.max(1, idx - window + 1);
  const rets: number[] = [];
  for (let i = start; i <= idx; i++) {
    if (closes[i - 1] > 0 && closes[i] > 0) {
      rets.push(Math.log(closes[i] / closes[i - 1]));
    }
  }
  if (rets.length < 3) return 0.5;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, rets.length - 1);
  return Math.sqrt(variance * 365);
}

function formatMoney(n: number): string {
  const sign = n < 0 ? "-" : "";
  return `${sign}$${Math.abs(n).toLocaleString("en-US", {
    maximumFractionDigits: 2,
    minimumFractionDigits: 0,
  })}`;
}

export function runBacktest(
  bundle: MarketHistoryBundle,
  collateralRates: DailyRatePoint[],
  config: BacktestConfig
): BacktestResult {
  const allCandles = bundle.spotCandles;
  if (allCandles.length < 2) {
    throw new Error(`Not enough spot price history for ${bundle.currency}`);
  }

  // Clamp requested date range to available spot candles
  const firstAvail = allCandles[0].date;
  const lastAvail = allCandles[allCandles.length - 1].date;
  const startDate = config.startDate < firstAvail ? firstAvail : config.startDate;
  const endDate = config.endDate > lastAvail ? lastAvail : config.endDate;

  const startIdx = allCandles.findIndex((c) => c.date >= startDate);
  let endIdx = allCandles.length - 1;
  for (let i = allCandles.length - 1; i >= 0; i--) {
    if (allCandles[i].date <= endDate) {
      endIdx = i;
      break;
    }
  }
  if (startIdx === -1 || endIdx <= startIdx) {
    throw new Error(`Selected date range (${startDate} to ${endDate}) has fewer than 2 trading days.`);
  }

  const closes = allCandles.map((c) => c.close);
  const ivMap = new Map(bundle.ivSeries.map((p) => [p.date, p.iv]));
  const settlementsByDate = new Map(bundle.settlements.map((s) => [s.date, s]));

  // Rate lookups
  const defaultCollateralApy =
    config.collateralPoolId === "none"
      ? 0
      : config.collateralPoolId === "custom"
      ? config.customCollateralAprPct / 100
      : collateralRates.length > 0
      ? collateralRates[collateralRates.length - 1].supplyApy
      : config.customCollateralAprPct / 100;

  const getCollateralRate =
    config.collateralPoolId === "none"
      ? () => ({ supplyApy: 0, borrowApy: 0 })
      : config.collateralPoolId === "custom"
      ? () => ({ supplyApy: config.customCollateralAprPct / 100, borrowApy: 0 })
      : buildRateLookup(collateralRates, defaultCollateralApy, 0);

  const getDeriveBorrowRate = buildRateLookup(
    bundle.deriveBorrowRates,
    bundle.live.usdcPoolSupplyApy,
    bundle.live.usdcPoolBorrowApy
  );

  // Portfolio state
  const startSpot = allCandles[startIdx].close;
  const startCapital = Math.max(100, config.initialCapitalUsd);
  const startCoins = startCapital / startSpot;

  let workingEquityUsd = startCapital;
  let distributedCashUsd = 0;
  let workingCoins = startCoins;
  let wheelHolding: "USDC" | "COIN" = "USDC";

  // Benchmarks
  let stableBenchmarkUsd = startCapital;
  const hodlCoins = startCoins;

  const cycles: CycleRecord[] = [];
  const dailySeries: DailyEquityPoint[] = [];

  let peakStrategyUsd = startCapital;
  let peakHodlUsd = startCapital;
  let maxDrawdownPct = 0;
  let hodlMaxDrawdownPct = 0;
  let globalPeakLtvPct = 0;
  let liquidationCount = 0;
  let negativeCarryDays = 0;
  let totalSimulatedDays = 0;

  // Attribution accumulators
  let grossOptionPremiumsUsd = 0;
  let protectivePutCostUsdTotal = 0;
  let collateralYieldUsdTotal = 0;
  let assignmentLossesUsdTotal = 0;
  let borrowInterestUsdTotal = 0;
  let slippageAndExchangeFeesUsdTotal = 0;
  let platformFeesTotalUsd = 0;

  let curIdx = startIdx;
  let cycleNum = 0;

  // Push Day 0 point
  dailySeries.push({
    date: allCandles[startIdx].date,
    strategyUsd: startCapital,
    strategyCoins: startCoins,
    hodlUsd: startCapital,
    stableUsd: startCapital,
    drawdownPct: 0,
    hodlDrawdownPct: 0,
    spot: startSpot,
    ivPct: Number(((ivMap.get(allCandles[startIdx].date) ?? bundle.live.atmIv) * 100).toFixed(2)),
    collateralApyPct: Number((getCollateralRate(allCandles[startIdx].date).supplyApy * 100).toFixed(2)),
    borrowApyPct: Number((getDeriveBorrowRate(allCandles[startIdx].date).borrowApy * 100).toFixed(2)),
  });

  while (curIdx < endIdx) {
    const openCandle = allCandles[curIdx];
    const openDate = openCandle.date;
    const spotOpen = openCandle.close;
    const baseIv = ivMap.get(openDate) ?? bundle.live.atmIv;

    // Determine target expiry index
    let targetExpIdx = Math.min(endIdx, curIdx + Math.max(1, config.tenorDays));
    const targetTenorDays = Math.max(1, dateDiffDays(openDate, allCandles[targetExpIdx].date));

    // Decide which option leg this cycle trades
    const isLongOnlyStrategy =
      config.strategy === "degen_lotto" || config.strategy === "strangle";
    const isRiskReversal = config.strategy === "risk_reversal";
    const isConvexStrategy = isLongOnlyStrategy || isRiskReversal;
    const isCoinHolding =
      config.strategy === "covered_call" ||
      config.strategy === "collar" ||
      (config.strategy === "wheel" && wheelHolding === "COIN");
    const optionType: "C" | "P" =
      isCoinHolding || config.strategy === "degen_lotto" ? "C" : "P";

    // Evaluate Active Regime Filters (strictly causal: uses data <= curIdx)
    let skipReason: string | undefined;
    if (config.enableMinIvFilter && baseIv * 100 < config.minIvPct) {
      skipReason = `IV ${(baseIv * 100).toFixed(1)}% below min floor ${config.minIvPct}%`;
    }

    if (!skipReason && config.enableMomentumFilter && curIdx >= 5) {
      const sma = computeRollingSma(closes, curIdx, config.momentumMaDays);
      const devPct = ((spotOpen - sma) / sma) * 100;
      if (optionType === "C" && devPct > config.momentumThresholdPct) {
        skipReason = `Bull breakout guard: spot +${devPct.toFixed(1)}% above ${config.momentumMaDays}D MA`;
      } else if (optionType === "P" && devPct < -config.momentumThresholdPct) {
        skipReason = `Crash guard: spot ${devPct.toFixed(1)}% below ${config.momentumMaDays}D MA`;
      }
    }

    // Vol-adaptive strike shift
    let effDelta = config.targetDelta;
    let effOtmPct = config.otmPct;
    if (config.enableVolAdaptiveStrike && curIdx >= 10) {
      const rv7 = computeRealizedVol(closes, curIdx, 7);
      const rv30 = computeRealizedVol(closes, curIdx, 30);
      if (rv30 > 0 && rv7 / rv30 > config.volAdaptiveMultiplier) {
        effDelta = Math.max(0.05, effDelta - 0.05);
        effOtmPct = effOtmPct + 4;
      }
    }

    // Compute target strike
    const tauTarget = targetTenorDays / 365;
    let targetStrike =
      config.strikeMode === "delta"
        ? strikeFromTargetDelta(spotOpen, tauTarget, 0, baseIv, effDelta, optionType)
        : optionType === "C"
        ? spotOpen * (1 + effOtmPct / 100)
        : spotOpen * (1 - effOtmPct / 100);

    if (config.roundStrikes) {
      targetStrike = roundStrike(targetStrike, bundle.live.strikeStep);
    }

    // Attempt Derive REAL Replay match if mode allows it
    let replayMatch =
      !skipReason && config.pricingMode !== "calibrated_iv"
        ? findDeriveReplayMatch({
            openDate,
            targetTenorDays,
            targetStrike,
            spotOpen,
            optionType,
            trades: bundle.deriveTrades,
            settlementsByDate,
          })
        : null;

    // If user selected strictly `derive_real` and no match exists on this date, skip cycle
    if (!skipReason && config.pricingMode === "derive_real" && !replayMatch) {
      skipReason = "No real Derive trade + settlement matched this roll date/strike";
    }

    // Align expiry index with real Derive settlement expiry when replaying real trades
    if (replayMatch) {
      const matchedIdx = allCandles.findIndex((c) => c.date >= replayMatch!.expiryDate);
      if (matchedIdx > curIdx && matchedIdx <= endIdx) {
        targetExpIdx = matchedIdx;
      } else {
        // Real expiry falls beyond requested endDate -> use calibrated for final partial cycle
        replayMatch = null;
      }
    }

    const expCandle = allCandles[targetExpIdx];
    const expiryDate = expCandle.date;
    const actualDays = Math.max(1, dateDiffDays(openDate, expiryDate));
    const tauYears = actualDays / 365;
    const spotClose = replayMatch ? replayMatch.settlementPrice : expCandle.close;

    cycleNum++;
    const startTotalEquityUsd = workingEquityUsd + distributedCashUsd;
    const activeBaseCapital = workingEquityUsd;

    // Determine collateral & borrow accrual over the exact days of this cycle
    const earnsCollateralYield =
      !isCoinHolding && config.collateralPoolId !== "none";
    const usesBorrowMargin =
      !isCoinHolding &&
      !isLongOnlyStrategy &&
      config.marginMode === "borrow_usdc" &&
      !skipReason;

    const borrowedUsd = usesBorrowMargin
      ? activeBaseCapital * (config.targetLtvPct / 100)
      : 0;

    let collateralYieldUsd = 0;
    let borrowInterestUsd = 0;

    for (let d = curIdx + 1; d <= targetExpIdx; d++) {
      const dayStr = allCandles[d].date;
      const colRate = getCollateralRate(dayStr).supplyApy;
      const borRate = getDeriveBorrowRate(dayStr).borrowApy;

      totalSimulatedDays++;
      if (usesBorrowMargin && borRate > colRate) {
        negativeCarryDays++;
      }

      if (earnsCollateralYield) {
        collateralYieldUsd += activeBaseCapital * (colRate / 365);
      }
      if (usesBorrowMargin) {
        borrowInterestUsd += borrowedUsd * (borRate / 365);
      }
    }

    // Option pricing & sizing
    let dataSource: "DERIVE_REAL" | "CALIBRATED_IV" = replayMatch
      ? "DERIVE_REAL"
      : "CALIBRATED_IV";
    let strike = replayMatch ? replayMatch.strike : targetStrike;
    let entryIv = replayMatch ? replayMatch.impliedIv : baseIv;
    let instrumentName = replayMatch
      ? replayMatch.instrumentName
      : `${config.currency}-${expiryDate.replace(/-/g, "")}-${Math.round(strike)}-${optionType}`;

    let entryMarkPerContract = 0;
    let entryDelta = 0;
    let contracts = 0;
    let callContracts = 0;
    let putContracts = 0;
    let callStrike: number | undefined;
    let notionalUsd = 0;
    let grossPremiumUsd = 0;
    let protectivePutStrike: number | undefined;
    let protectivePutCostUsd = 0;
    let slippageUsd = 0;
    let exchangeFeeUsd = 0;
    let platformHiddenSpreadUsd = 0;
    let netOptionPremiumUsd = 0;
    let assignmentOrCapLossUsd = 0;
    let wasAssigned = false;
    let wasEarlyClosed = false;
    let earlyCloseReason: string | undefined;
    let peakLtvPct = usesBorrowMargin ? config.targetLtvPct : 0;
    let liquidationBreached = false;

    if (!skipReason) {
      if (replayMatch) {
        entryMarkPerContract = replayMatch.markPriceUsd;
        const bsCheck = blackScholes(spotOpen, strike, tauYears, 0, entryIv, optionType);
        entryDelta = bsCheck.delta;
      } else {
        // Apply realistic equity/crypto skew (+6% relative IV for OTM puts, -3% for OTM calls)
        const skewAdj = optionType === "P" ? 1.06 : 0.97;
        const skewedIv = Math.max(0.1, entryIv * skewAdj);
        const bs = blackScholes(spotOpen, strike, tauYears, 0, skewedIv, optionType);
        entryMarkPerContract = bs.price;
        entryDelta = bs.delta;
        entryIv = skewedIv;
      }

      const cycleMgmtFeeUsd =
        activeBaseCapital * (config.managementFeeAnnualPct / 100) * tauYears;

      if (config.strategy === "degen_lotto") {
        // Buy far-OTM Calls using net yield-only (budgetPct=0) or fixed % of vault capital per cycle
        const budgetPct = config.lottoBudgetPct ?? 3;
        const budgetUsd =
          budgetPct <= 0
            ? Math.max(0, collateralYieldUsd - cycleMgmtFeeUsd)
            : activeBaseCapital * (budgetPct / 100);
        const slipPer = entryMarkPerContract * (config.slippageHaircutPct / 100);
        const feePer = config.useDeriveFees
          ? Math.min(
              bundle.live.takerFeeRate * spotOpen,
              bundle.live.markPriceFeeCap * entryMarkPerContract
            )
          : 0;
        const hiddenPer = entryMarkPerContract * (config.hiddenSpreadMarkupPct / 100);
        const askPer = entryMarkPerContract + slipPer + feePer + hiddenPer;
        contracts = askPer > 0 && budgetUsd > 0 ? budgetUsd / askPer : 0;
        callContracts = contracts;
        callStrike = strike;
        notionalUsd = contracts * spotOpen;

        grossPremiumUsd = -contracts * entryMarkPerContract;
        slippageUsd = contracts * slipPer;
        exchangeFeeUsd = contracts * feePer;
        platformHiddenSpreadUsd = contracts * hiddenPer;
        netOptionPremiumUsd =
          grossPremiumUsd - slippageUsd - exchangeFeeUsd - platformHiddenSpreadUsd;

        if (spotClose > strike && contracts > 0) {
          wasAssigned = true;
          assignmentOrCapLossUsd = contracts * (spotClose - strike);
        }
      } else if (config.strategy === "strangle") {
        // Buy OTM Call + OTM Put strangle (50/50 USD split of ticket budget)
        let cStrike =
          config.strikeMode === "delta"
            ? strikeFromTargetDelta(spotOpen, tauYears, 0, baseIv, effDelta, "C")
            : spotOpen * (1 + effOtmPct / 100);
        let pStrike =
          config.strikeMode === "delta"
            ? strikeFromTargetDelta(spotOpen, tauYears, 0, baseIv, effDelta, "P")
            : spotOpen * (1 - effOtmPct / 100);
        if (config.roundStrikes) {
          cStrike = roundStrike(cStrike, bundle.live.strikeStep);
          pStrike = roundStrike(pStrike, bundle.live.strikeStep);
        }
        strike = cStrike;
        callStrike = cStrike;
        protectivePutStrike = pStrike;
        instrumentName = `${config.currency}-${expiryDate.replace(/-/g, "")}-${Math.round(
          pStrike
        )}P/${Math.round(cStrike)}C`;

        const cBs = blackScholes(spotOpen, cStrike, tauYears, 0, Math.max(0.1, baseIv * 0.97), "C");
        const pBs = blackScholes(spotOpen, pStrike, tauYears, 0, Math.max(0.1, baseIv * 1.06), "P");
        entryDelta = Math.abs(cBs.delta) + Math.abs(pBs.delta);

        const cSlip = cBs.price * (config.slippageHaircutPct / 100);
        const pSlip = pBs.price * (config.slippageHaircutPct / 100);
        const cFee = config.useDeriveFees
          ? Math.min(bundle.live.takerFeeRate * spotOpen, bundle.live.markPriceFeeCap * cBs.price)
          : 0;
        const pFee = config.useDeriveFees
          ? Math.min(bundle.live.takerFeeRate * spotOpen, bundle.live.markPriceFeeCap * pBs.price)
          : 0;
        const cHidden = cBs.price * (config.hiddenSpreadMarkupPct / 100);
        const pHidden = pBs.price * (config.hiddenSpreadMarkupPct / 100);

        const budgetPct = config.lottoBudgetPct ?? 4;
        const budgetUsd =
          budgetPct <= 0
            ? Math.max(0, collateralYieldUsd - cycleMgmtFeeUsd)
            : activeBaseCapital * (budgetPct / 100);
        const halfBudget = Math.max(0, budgetUsd * 0.5);
        const cAsk = cBs.price + cSlip + cFee + cHidden;
        const pAsk = pBs.price + pSlip + pFee + pHidden;

        callContracts = cAsk > 0 ? halfBudget / cAsk : 0;
        putContracts = pAsk > 0 ? halfBudget / pAsk : 0;
        contracts = callContracts + putContracts;
        notionalUsd = contracts * spotOpen;

        grossPremiumUsd = -(callContracts * cBs.price + putContracts * pBs.price);
        slippageUsd = callContracts * cSlip + putContracts * pSlip;
        exchangeFeeUsd = callContracts * cFee + putContracts * pFee;
        platformHiddenSpreadUsd = callContracts * cHidden + putContracts * pHidden;
        netOptionPremiumUsd =
          grossPremiumUsd - slippageUsd - exchangeFeeUsd - platformHiddenSpreadUsd;

        const callPayoff = callContracts * Math.max(0, spotClose - cStrike);
        const putPayoff = putContracts * Math.max(0, pStrike - spotClose);
        assignmentOrCapLossUsd = callPayoff + putPayoff;
        wasAssigned = assignmentOrCapLossUsd > 0;
      } else if (config.strategy === "risk_reversal") {
        // Sell OTM Put -> spend 100% of net put proceeds buying leveraged OTM Calls
        const allocFrac = config.optionAllocationPct / 100;
        const marginBackingUsd = usesBorrowMargin ? borrowedUsd : activeBaseCapital;
        notionalUsd = marginBackingUsd * allocFrac;
        putContracts = strike > 0 ? notionalUsd / strike : 0;
        contracts = putContracts;

        const putGross = putContracts * entryMarkPerContract;
        const putSlip = putGross * (config.slippageHaircutPct / 100);
        const putFee = config.useDeriveFees
          ? putContracts *
            Math.min(
              bundle.live.takerFeeRate * spotOpen,
              bundle.live.markPriceFeeCap * entryMarkPerContract
            )
          : 0;
        const putHidden = putGross * (config.hiddenSpreadMarkupPct / 100);
        const netPutProceeds = Math.max(0, putGross - putSlip - putFee - putHidden);

        const cDelta = Math.max(0.05, Math.min(0.4, config.riskRevCallDelta ?? 0.15));
        let cStrike =
          config.strikeMode === "delta"
            ? strikeFromTargetDelta(spotOpen, tauYears, 0, baseIv, cDelta, "C")
            : spotOpen * (1 + effOtmPct / 100);
        if (config.roundStrikes) {
          cStrike = roundStrike(cStrike, bundle.live.strikeStep);
        }
        callStrike = cStrike;
        protectivePutStrike = strike;
        instrumentName = `${config.currency}-${expiryDate.replace(/-/g, "")}-${Math.round(
          strike
        )}P→${Math.round(cStrike)}C`;

        const cBs = blackScholes(spotOpen, cStrike, tauYears, 0, Math.max(0.1, baseIv * 0.97), "C");
        const cSlipPer = cBs.price * (config.slippageHaircutPct / 100);
        const cFeePer = config.useDeriveFees
          ? Math.min(bundle.live.takerFeeRate * spotOpen, bundle.live.markPriceFeeCap * cBs.price)
          : 0;
        const cAskPer = cBs.price + cSlipPer + cFeePer;
        callContracts = cAskPer > 0 ? netPutProceeds / cAskPer : 0;

        grossPremiumUsd = putGross;
        protectivePutCostUsd = callContracts * cBs.price;
        slippageUsd = putSlip + callContracts * cSlipPer;
        exchangeFeeUsd = putFee + callContracts * cFeePer;
        platformHiddenSpreadUsd = putHidden;
        netOptionPremiumUsd =
          grossPremiumUsd -
          slippageUsd -
          exchangeFeeUsd -
          platformHiddenSpreadUsd -
          protectivePutCostUsd;

        // Intra-cycle monitoring on short put leg (LTV + Stop-Loss)
        for (let d = curIdx + 1; d < targetExpIdx; d++) {
          const dayCandle = allCandles[d];
          const remDays = Math.max(0.25, dateDiffDays(dayCandle.date, expiryDate));
          const remTau = remDays / 365;
          const dayIv = ivMap.get(dayCandle.date) ?? entryIv;

          if (usesBorrowMargin) {
            const worstPutLoss = putContracts * Math.max(0, strike - dayCandle.low);
            const effLtv =
              activeBaseCapital > 0
                ? ((borrowedUsd + worstPutLoss) / activeBaseCapital) * 100
                : 100;
            if (effLtv > peakLtvPct) peakLtvPct = effLtv;
            if (effLtv >= config.liquidationThresholdPct) {
              liquidationBreached = true;
            }
          }

          if (config.enableTakeProfitStopLoss && !wasEarlyClosed && entryMarkPerContract > 0) {
            const curPutMark = blackScholes(
              dayCandle.close,
              strike,
              remTau,
              0,
              dayIv,
              "P"
            ).price;
            const slTarget = entryMarkPerContract * config.stopLossMultiple;
            if (curPutMark >= slTarget) {
              wasEarlyClosed = true;
              earlyCloseReason = `Short-put stop-loss on ${dayCandle.date} (${config.stopLossMultiple}x entry)`;
              assignmentOrCapLossUsd =
                -putContracts * curPutMark * (1 + config.slippageHaircutPct / 200);
            }
          }
        }

        // Expiry settlement: bought calls always settle at expiry; short put settles if not stopped out
        const callPayoff = callContracts * Math.max(0, spotClose - cStrike);
        let putLoss = 0;
        if (!wasEarlyClosed && spotClose < strike) {
          wasAssigned = true;
          putLoss = -putContracts * (strike - spotClose);
          if (usesBorrowMargin) {
            const expLtv =
              activeBaseCapital > 0
                ? ((borrowedUsd + putContracts * (strike - spotClose)) / activeBaseCapital) * 100
                : 100;
            if (expLtv > peakLtvPct) peakLtvPct = expLtv;
            if (expLtv >= config.liquidationThresholdPct) liquidationBreached = true;
          }
        } else if (callPayoff > 0) {
          wasAssigned = true;
        }
        assignmentOrCapLossUsd += callPayoff + putLoss;
      } else {
        // Existing Short-Option / Collar / Wheel Strategies
        // Contract sizing
        const allocFrac = config.optionAllocationPct / 100;
        if (isCoinHolding) {
          contracts = workingCoins * allocFrac;
          notionalUsd = contracts * spotOpen;
        } else {
          const marginBackingUsd = usesBorrowMargin ? borrowedUsd : activeBaseCapital;
          notionalUsd = marginBackingUsd * allocFrac;
          contracts = strike > 0 ? notionalUsd / strike : 0;
        }

        grossPremiumUsd = contracts * entryMarkPerContract;
        slippageUsd = grossPremiumUsd * (config.slippageHaircutPct / 100);
        if (config.useDeriveFees) {
          const feePerContract = Math.min(
            bundle.live.takerFeeRate * spotOpen,
            bundle.live.markPriceFeeCap * entryMarkPerContract
          );
          exchangeFeeUsd = contracts * feePerContract;
        }
        platformHiddenSpreadUsd = grossPremiumUsd * (config.hiddenSpreadMarkupPct / 100);

        // Collar protective put leg
        if (config.strategy === "collar" && optionType === "C") {
          let pStrike = spotOpen * (1 - config.collarPutOtmPct / 100);
          if (config.roundStrikes) {
            pStrike = roundStrike(pStrike, bundle.live.strikeStep);
          }
          protectivePutStrike = pStrike;
          const putBs = blackScholes(spotOpen, pStrike, tauYears, 0, entryIv * 1.08, "P");
          protectivePutCostUsd =
            contracts * putBs.price * (1 + config.slippageHaircutPct / 100);
        }

        netOptionPremiumUsd =
          grossPremiumUsd -
          slippageUsd -
          exchangeFeeUsd -
          platformHiddenSpreadUsd -
          protectivePutCostUsd;

        // Intra-cycle monitoring: LTV stress + optional early Take-Profit / Stop-Loss
        for (let d = curIdx + 1; d < targetExpIdx; d++) {
          const dayCandle = allCandles[d];
          const remDays = Math.max(0.25, dateDiffDays(dayCandle.date, expiryDate));
          const remTau = remDays / 365;
          const dayIv = ivMap.get(dayCandle.date) ?? entryIv;

          if (usesBorrowMargin) {
            const worstPutLoss = contracts * Math.max(0, strike - dayCandle.low);
            const effLtv =
              activeBaseCapital > 0
                ? ((borrowedUsd + worstPutLoss) / activeBaseCapital) * 100
                : 100;
            if (effLtv > peakLtvPct) peakLtvPct = effLtv;
            if (effLtv >= config.liquidationThresholdPct) {
              liquidationBreached = true;
            }
          }

          if (config.enableTakeProfitStopLoss && !wasEarlyClosed && entryMarkPerContract > 0) {
            const curMark = blackScholes(
              dayCandle.close,
              strike,
              remTau,
              0,
              dayIv,
              optionType
            ).price;

            const tpTarget = entryMarkPerContract * (1 - config.takeProfitPct / 100);
            const slTarget = entryMarkPerContract * config.stopLossMultiple;

            if (curMark <= tpTarget) {
              wasEarlyClosed = true;
              earlyCloseReason = `Take-profit on ${dayCandle.date} (${config.takeProfitPct}% captured)`;
              assignmentOrCapLossUsd =
                -contracts * curMark * (1 + config.slippageHaircutPct / 200);
            } else if (curMark >= slTarget) {
              wasEarlyClosed = true;
              earlyCloseReason = `Stop-loss on ${dayCandle.date} (${config.stopLossMultiple}x entry)`;
              assignmentOrCapLossUsd =
                -contracts * curMark * (1 + config.slippageHaircutPct / 200);
            }
          }
        }

        // Expiry settlement (if not closed early)
        if (!wasEarlyClosed) {
          if (optionType === "C") {
            if (spotClose > strike) {
              wasAssigned = true;
              assignmentOrCapLossUsd = -contracts * (spotClose - strike);
            }
            // Collar protective put payoff if market crashed
            if (protectivePutStrike && spotClose < protectivePutStrike) {
              assignmentOrCapLossUsd += contracts * (protectivePutStrike - spotClose);
            }
          } else {
            if (spotClose < strike) {
              wasAssigned = true;
              assignmentOrCapLossUsd = -contracts * (strike - spotClose);
              if (usesBorrowMargin) {
                const expLtv =
                  activeBaseCapital > 0
                    ? ((borrowedUsd + contracts * (strike - spotClose)) / activeBaseCapital) * 100
                    : 100;
                if (expLtv > peakLtvPct) peakLtvPct = expLtv;
                if (expLtv >= config.liquidationThresholdPct) liquidationBreached = true;
              }
            }
          }
        }
      }
    }

    if (liquidationBreached) liquidationCount++;

    // Underlying spot move if holding coins (Covered Call, Collar, or Wheel COIN leg)
    const underlyingMoveUsd = isCoinHolding ? workingCoins * (spotClose - spotOpen) : 0;

    // Platform management & performance fees
    const managementFeeUsd =
      activeBaseCapital * (config.managementFeeAnnualPct / 100) * tauYears;
    const positiveOptionYield = isConvexStrategy
      ? Math.max(0, netOptionPremiumUsd + assignmentOrCapLossUsd)
      : Math.max(0, netOptionPremiumUsd);
    const performanceFeeUsd = positiveOptionYield * (config.performanceFeePct / 100);
    const totalPlatformRevenueUsd =
      managementFeeUsd + performanceFeeUsd + platformHiddenSpreadUsd;

    // Cycle Net PnL
    const netCyclePnlUsd =
      underlyingMoveUsd +
      netOptionPremiumUsd +
      collateralYieldUsd -
      borrowInterestUsd +
      assignmentOrCapLossUsd -
      managementFeeUsd -
      performanceFeeUsd;

    const cycleReturnPct =
      startTotalEquityUsd > 0 ? (netCyclePnlUsd / startTotalEquityUsd) * 100 : 0;

    // Update working capital / coin balances & Wheel state
    if (config.autoCompound) {
      workingEquityUsd = Math.max(0, activeBaseCapital + netCyclePnlUsd);
    } else {
      // Distribute positive net cash yield (premium + collateral - borrow - fees); keep principal & assignment impact in vault
      const cashYield =
        netOptionPremiumUsd +
        collateralYieldUsd -
        borrowInterestUsd -
        managementFeeUsd -
        performanceFeeUsd;
      if (cashYield > 0) {
        distributedCashUsd += cashYield;
        workingEquityUsd = Math.max(
          0,
          activeBaseCapital + underlyingMoveUsd + assignmentOrCapLossUsd
        );
      } else {
        workingEquityUsd = Math.max(0, activeBaseCapital + netCyclePnlUsd);
      }
    }

    // Update Wheel state transitions
    if (config.strategy === "wheel" && wasAssigned && !wasEarlyClosed) {
      if (wheelHolding === "USDC" && optionType === "P") {
        wheelHolding = "COIN";
        workingCoins = spotClose > 0 ? workingEquityUsd / spotClose : 0;
      } else if (wheelHolding === "COIN" && optionType === "C") {
        wheelHolding = "USDC";
        workingCoins = spotClose > 0 ? workingEquityUsd / spotClose : 0;
      }
    } else {
      workingCoins = spotClose > 0 ? workingEquityUsd / spotClose : 0;
    }

    const endTotalEquityUsd = workingEquityUsd + distributedCashUsd;
    const endTotalCoins = spotClose > 0 ? endTotalEquityUsd / spotClose : 0;

    // Update daily equity series across this cycle
    for (let d = curIdx + 1; d <= targetExpIdx; d++) {
      const dayCandle = allCandles[d];
      const frac = (d - curIdx) / Math.max(1, targetExpIdx - curIdx);
      const dayColRate = getCollateralRate(dayCandle.date).supplyApy;
      const dayBorRate = getDeriveBorrowRate(dayCandle.date).borrowApy;

      // Stable benchmark compounds daily using the selected DefiLlama pool (or 4.4% T-bill fallback if "none")
      const benchStableApy =
        config.collateralPoolId === "none" ? 0.044 : dayColRate;
      stableBenchmarkUsd *= 1 + benchStableApy / 365;

      const hodlUsd = hodlCoins * dayCandle.close;

      // Mark-to-market daily strategy equity smoothly across the cycle
      let dayStrategyUsd: number;
      if (d === targetExpIdx) {
        dayStrategyUsd = endTotalEquityUsd;
      } else if (isConvexStrategy && !skipReason) {
        const remDays = Math.max(0.25, dateDiffDays(dayCandle.date, expiryDate));
        const remTau = remDays / 365;
        const dayIv = ivMap.get(dayCandle.date) ?? entryIv;
        let bsOptionMarkUsd = 0;

        if (config.strategy === "degen_lotto" && callStrike) {
          bsOptionMarkUsd =
            callContracts *
            blackScholes(dayCandle.close, callStrike, remTau, 0, Math.max(0.1, dayIv * 0.97), "C").price;
        } else if (config.strategy === "strangle" && callStrike && protectivePutStrike) {
          bsOptionMarkUsd =
            callContracts *
              blackScholes(dayCandle.close, callStrike, remTau, 0, Math.max(0.1, dayIv * 0.97), "C").price +
            putContracts *
              blackScholes(dayCandle.close, protectivePutStrike, remTau, 0, Math.max(0.1, dayIv * 1.06), "P").price;
        } else if (config.strategy === "risk_reversal" && callStrike) {
          const longCallMark =
            callContracts *
            blackScholes(dayCandle.close, callStrike, remTau, 0, Math.max(0.1, dayIv * 0.97), "C").price;
          const shortPutMark = wasEarlyClosed
            ? assignmentOrCapLossUsd
            : -putContracts *
              blackScholes(dayCandle.close, strike, remTau, 0, Math.max(0.1, dayIv * 1.06), "P").price;
          bsOptionMarkUsd = longCallMark + shortPutMark;
        }

        const interimCarry =
          (collateralYieldUsd - borrowInterestUsd - managementFeeUsd - performanceFeeUsd) * frac;
        dayStrategyUsd = Math.max(
          0,
          startTotalEquityUsd + netOptionPremiumUsd + bsOptionMarkUsd + interimCarry
        );
      } else {
        const interimSpotMove = isCoinHolding
          ? workingCoins * (dayCandle.close - spotOpen)
          : 0;
        const interimIntrinsic =
          !skipReason && !wasEarlyClosed
            ? optionType === "C"
              ? -contracts * Math.max(0, dayCandle.close - strike)
              : -contracts * Math.max(0, strike - dayCandle.close)
            : 0;
        const interimCarry =
          (netOptionPremiumUsd +
            collateralYieldUsd -
            borrowInterestUsd -
            managementFeeUsd -
            performanceFeeUsd) *
          frac;
        dayStrategyUsd = Math.max(
          0,
          startTotalEquityUsd + interimSpotMove + interimIntrinsic + interimCarry
        );
      }

      if (dayStrategyUsd > peakStrategyUsd) peakStrategyUsd = dayStrategyUsd;
      if (hodlUsd > peakHodlUsd) peakHodlUsd = hodlUsd;
      const dd =
        peakStrategyUsd > 0 ? ((dayStrategyUsd - peakStrategyUsd) / peakStrategyUsd) * 100 : 0;
      const hodlDd = peakHodlUsd > 0 ? ((hodlUsd - peakHodlUsd) / peakHodlUsd) * 100 : 0;
      if (dd < maxDrawdownPct) maxDrawdownPct = dd;
      if (hodlDd < hodlMaxDrawdownPct) hodlMaxDrawdownPct = hodlDd;

      let event: DailyEquityPoint["event"];
      if (d === targetExpIdx) {
        if (liquidationBreached) event = "liquidation";
        else if (skipReason) event = "skipped";
        else if (wasAssigned) event = "assigned";
      }

      dailySeries.push({
        date: dayCandle.date,
        strategyUsd: Number(dayStrategyUsd.toFixed(2)),
        strategyCoins: Number((dayCandle.close > 0 ? dayStrategyUsd / dayCandle.close : 0).toFixed(6)),
        hodlUsd: Number(hodlUsd.toFixed(2)),
        stableUsd: Number(stableBenchmarkUsd.toFixed(2)),
        drawdownPct: Number(dd.toFixed(2)),
        hodlDrawdownPct: Number(hodlDd.toFixed(2)),
        spot: dayCandle.close,
        ivPct: Number(((ivMap.get(dayCandle.date) ?? entryIv) * 100).toFixed(2)),
        collateralApyPct: Number((dayColRate * 100).toFixed(2)),
        borrowApyPct: Number((dayBorRate * 100).toFixed(2)),
        event,
      });
    }

    if (peakLtvPct > globalPeakLtvPct) globalPeakLtvPct = peakLtvPct;

    // Accumulate attribution
    grossOptionPremiumsUsd += grossPremiumUsd;
    protectivePutCostUsdTotal += protectivePutCostUsd;
    collateralYieldUsdTotal += collateralYieldUsd;
    assignmentLossesUsdTotal += assignmentOrCapLossUsd;
    borrowInterestUsdTotal += borrowInterestUsd;
    slippageAndExchangeFeesUsdTotal += slippageUsd + exchangeFeeUsd;
    platformFeesTotalUsd += totalPlatformRevenueUsd;

    // Plain-English receipt for non-quant inspection
    let plainEnglishSummary = "";
    if (skipReason) {
      plainEnglishSummary = `Skipped options (${skipReason}). Held ${
        isCoinHolding ? `${config.currency} spot` : "collateral earning base yield"
      }; net cycle PnL ${formatMoney(netCyclePnlUsd)}.`;
    } else if (config.strategy === "degen_lotto") {
      plainEnglishSummary = wasAssigned
        ? `MOONSHOT HIT! Bought ${callContracts.toFixed(3)} ${instrumentName} calls for ${formatMoney(
            Math.abs(netOptionPremiumUsd)
          )}; spot surged ${formatMoney(spotOpen)} → ${formatMoney(spotClose)} past ${formatMoney(
            strike
          )}, paying ${formatMoney(assignmentOrCapLossUsd)} (Net: ${formatMoney(netCyclePnlUsd)}).`
        : `Bought ${callContracts.toFixed(3)} ${instrumentName} calls for ${formatMoney(
            Math.abs(netOptionPremiumUsd)
          )}; spot settled ${formatMoney(spotClose)} below ${formatMoney(
            strike
          )} strike. Collateral yield +${formatMoney(collateralYieldUsd)}; Net: ${formatMoney(
            netCyclePnlUsd
          )}.`;
    } else if (config.strategy === "strangle") {
      plainEnglishSummary = wasAssigned
        ? `VOL BOMB HIT! Spent ${formatMoney(
            Math.abs(netOptionPremiumUsd)
          )} on ${putContracts.toFixed(2)}P/${callContracts.toFixed(2)}C (${formatMoney(
            protectivePutStrike ?? 0
          )}P / ${formatMoney(callStrike ?? strike)}C); spot moved ${formatMoney(
            spotOpen
          )} → ${formatMoney(spotClose)}, paying ${formatMoney(
            assignmentOrCapLossUsd
          )} (Net: ${formatMoney(netCyclePnlUsd)}).`
        : `Quiet cycle: spent ${formatMoney(Math.abs(netOptionPremiumUsd))} on strangle (${formatMoney(
            protectivePutStrike ?? 0
          )}P / ${formatMoney(callStrike ?? strike)}C); spot stayed at ${formatMoney(
            spotClose
          )}. Net: ${formatMoney(netCyclePnlUsd)}.`;
    } else if (config.strategy === "risk_reversal") {
      plainEnglishSummary = `Sold ${putContracts.toFixed(3)} ${formatMoney(
        strike
      )}P (${formatMoney(grossPremiumUsd)} gross) to buy ${callContracts.toFixed(
        3
      )} upside ${formatMoney(callStrike ?? 0)}C (${formatMoney(
        protectivePutCostUsd
      )} gross). Spot ${formatMoney(spotOpen)} → ${formatMoney(spotClose)}${
        wasEarlyClosed ? `; ${earlyCloseReason}` : ""
      }. Option payoff: ${formatMoney(assignmentOrCapLossUsd)}; Net PnL: ${formatMoney(
        netCyclePnlUsd
      )}.`;
    } else if (wasEarlyClosed) {
      plainEnglishSummary = `Sold ${contracts.toFixed(3)} ${instrumentName} for ${formatMoney(
        grossPremiumUsd
      )} gross; ${earlyCloseReason}. Net PnL: ${formatMoney(netCyclePnlUsd)}.`;
    } else if (wasAssigned) {
      plainEnglishSummary =
        optionType === "C"
          ? `Spot rallied from ${formatMoney(spotOpen)} to ${formatMoney(
              spotClose
            )} — above your ${formatMoney(strike)} call strike. Upside capped (settlement cost ${formatMoney(
              assignmentOrCapLossUsd
            )}), partially offset by ${formatMoney(netOptionPremiumUsd)} net premium.`
          : `Spot dropped from ${formatMoney(spotOpen)} to ${formatMoney(
              spotClose
            )} — below your ${formatMoney(strike)} put strike. Assigned with ${formatMoney(
              assignmentOrCapLossUsd
            )} settlement hit vs ${formatMoney(netOptionPremiumUsd)} premium + ${formatMoney(
              collateralYieldUsd
            )} collateral yield.`;
    } else {
      plainEnglishSummary = `Expired safely OTM (${formatMoney(spotOpen)} → ${formatMoney(
        spotClose
      )}, strike ${formatMoney(strike)}). Kept 100% of ${formatMoney(
        netOptionPremiumUsd
      )} net option premium${
        collateralYieldUsd > 0 ? ` + ${formatMoney(collateralYieldUsd)} collateral yield` : ""
      }.`;
    }

    cycles.push({
      cycleIndex: cycleNum,
      openDate,
      expiryDate,
      actualDays,
      dataSource,
      leg: skipReason
        ? "SKIPPED"
        : config.strategy === "collar"
        ? "COLLAR"
        : config.strategy === "degen_lotto"
        ? "LOTTO_CALL"
        : config.strategy === "risk_reversal"
        ? "RISK_REV"
        : config.strategy === "strangle"
        ? "STRANGLE"
        : optionType === "C"
        ? "CALL"
        : "PUT",
      skipReason,
      instrumentName: skipReason ? "SKIPPED" : instrumentName,
      spotOpen,
      spotClose,
      strike: skipReason ? 0 : strike,
      callStrike,
      protectivePutStrike,
      entryIv,
      entryDelta,
      contracts,
      notionalUsd,
      grossPremiumUsd,
      protectivePutCostUsd,
      slippageUsd,
      exchangeFeeUsd,
      platformHiddenSpreadUsd,
      netOptionPremiumUsd,
      collateralYieldUsd,
      borrowInterestUsd,
      assignmentOrCapLossUsd,
      managementFeeUsd,
      performanceFeeUsd,
      totalPlatformRevenueUsd,
      netCyclePnlUsd,
      cycleReturnPct,
      wasAssigned,
      wasEarlyClosed,
      earlyCloseReason,
      peakLtvPct,
      liquidationBreached,
      startEquityUsd: startTotalEquityUsd,
      endEquityUsd: endTotalEquityUsd,
      endCoins: endTotalCoins,
      hodlEquityUsd: hodlCoins * spotClose,
      stableEquityUsd: stableBenchmarkUsd,
      plainEnglishSummary,
    });

    curIdx = targetExpIdx;
  }

  // Final aggregate metrics
  const finalDay = dailySeries[dailySeries.length - 1];
  const totalDays = Math.max(1, dateDiffDays(allCandles[startIdx].date, allCandles[endIdx].date));
  const years = totalDays / 365;

  const endEquityUsd = finalDay.strategyUsd;
  const netReturnUsd = endEquityUsd - startCapital;
  const netReturnPct = (netReturnUsd / startCapital) * 100;
  const annualizedApyPct =
    endEquityUsd > 0 && years > 0
      ? (Math.pow(endEquityUsd / startCapital, 1 / years) - 1) * 100
      : -100;

  const hodlEndUsd = finalDay.hodlUsd;
  const hodlReturnPct = ((hodlEndUsd - startCapital) / startCapital) * 100;
  const hodlAnnualizedPct =
    hodlEndUsd > 0 && years > 0
      ? (Math.pow(hodlEndUsd / startCapital, 1 / years) - 1) * 100
      : -100;

  const stableEndUsd = finalDay.stableUsd;
  const stableReturnPct = ((stableEndUsd - startCapital) / startCapital) * 100;

  const endCoins = finalDay.strategyCoins;
  const coinReturnPct = ((endCoins - startCoins) / startCoins) * 100;

  // Daily return stats for Sharpe / Sortino
  const dailyRets: number[] = [];
  for (let i = 1; i < dailySeries.length; i++) {
    const prev = dailySeries[i - 1].strategyUsd;
    const cur = dailySeries[i].strategyUsd;
    if (prev > 0) dailyRets.push((cur - prev) / prev);
  }
  const meanDaily =
    dailyRets.length > 0 ? dailyRets.reduce((a, b) => a + b, 0) / dailyRets.length : 0;
  const rfDaily = 0.042 / 365;
  const stdDaily =
    dailyRets.length > 1
      ? Math.sqrt(
          dailyRets.reduce((a, b) => a + (b - meanDaily) ** 2, 0) / (dailyRets.length - 1)
        )
      : 0;
  const downRets = dailyRets.filter((r) => r < rfDaily);
  const downDev =
    downRets.length > 1
      ? Math.sqrt(
          downRets.reduce((a, b) => a + (b - rfDaily) ** 2, 0) / (downRets.length - 1)
        )
      : 0;

  const sharpeRatio = stdDaily > 1e-8 ? ((meanDaily - rfDaily) / stdDaily) * Math.sqrt(365) : 0;
  const sortinoRatio = downDev > 1e-8 ? ((meanDaily - rfDaily) / downDev) * Math.sqrt(365) : 0;

  const activeCycles = cycles.filter((c) => c.leg !== "SKIPPED");
  const isConvexStrategyGlobal =
    config.strategy === "degen_lotto" ||
    config.strategy === "risk_reversal" ||
    config.strategy === "strangle";
  const otmWins = activeCycles.filter((c) => !c.wasAssigned && c.netCyclePnlUsd >= 0).length;
  const assignedCount = activeCycles.filter((c) => c.wasAssigned).length;
  const positiveCyclesCount = activeCycles.filter((c) => c.netCyclePnlUsd > 0).length;
  const winRatePct =
    activeCycles.length > 0
      ? isConvexStrategyGlobal
        ? (positiveCyclesCount / activeCycles.length) * 100
        : ((activeCycles.length - assignedCount) / activeCycles.length) * 100
      : 0;
  const assignmentRatePct =
    activeCycles.length > 0 ? (assignedCount / activeCycles.length) * 100 : 0;
  void otmWins;

  const cycleReturns = cycles.map((c) => c.cycleReturnPct);
  const worstCyclePct = cycleReturns.length > 0 ? Math.min(...cycleReturns) : 0;
  const bestCyclePct = cycleReturns.length > 0 ? Math.max(...cycleReturns) : 0;

  // Platform business economics scaled to Target Vault TVL
  const avgCapital = (startCapital + endEquityUsd) / 2 || startCapital;
  const platformYieldOnCapitalAnnualPct =
    years > 0 ? (platformFeesTotalUsd / avgCapital / years) * 100 : 0;
  const projectedAnnualPlatformRevUsd =
    config.targetVaultTvlUsd * (platformYieldOnCapitalAnnualPct / 100);
  const tvlFor500kArrUsd =
    platformYieldOnCapitalAnnualPct > 0.01
      ? 500_000 / (platformYieldOnCapitalAnnualPct / 100)
      : Infinity;
  const tvlFor1mArrUsd =
    platformYieldOnCapitalAnnualPct > 0.01
      ? 1_000_000 / (platformYieldOnCapitalAnnualPct / 100)
      : Infinity;

  // Live liquidity constraint: compare Target TVL vs Derive OI + USDC pool liquidity
  const relevantLiquidityUsd =
    (config.strategy === "cash_secured_put" || config.strategy === "risk_reversal") &&
    config.marginMode === "borrow_usdc"
      ? Math.min(
          Math.max(1, bundle.live.usdcPoolAvailableUsd / Math.max(0.1, config.targetLtvPct / 100)),
          Math.max(500_000, bundle.live.totalOptionOpenInterestUsd * 2)
        )
      : Math.max(500_000, bundle.live.totalOptionOpenInterestUsd);

  const liquidityUtilizationRatioPct =
    relevantLiquidityUsd > 0 ? (config.targetVaultTvlUsd / relevantLiquidityUsd) * 100 : 999;

  const metrics: BacktestResult["metrics"] = {
    startDate: allCandles[startIdx].date,
    endDate: allCandles[endIdx].date,
    totalDays,
    totalCycles: cycles.length,
    activeCycles: activeCycles.length,
    skippedCycles: cycles.length - activeCycles.length,
    deriveRealCycles: cycles.filter((c) => c.dataSource === "DERIVE_REAL" && c.leg !== "SKIPPED")
      .length,
    calibratedIvCycles: cycles.filter(
      (c) => c.dataSource === "CALIBRATED_IV" && c.leg !== "SKIPPED"
    ).length,

    startCapitalUsd: startCapital,
    endEquityUsd,
    netReturnUsd,
    netReturnPct,
    annualizedApyPct: Math.max(-100, Math.min(2000, annualizedApyPct)),

    hodlEndUsd,
    hodlReturnPct,
    hodlAnnualizedPct: Math.max(-100, Math.min(2000, hodlAnnualizedPct)),
    alphaVsHodlPct: netReturnPct - hodlReturnPct,

    stableEndUsd,
    stableReturnPct,
    alphaVsStablePct: netReturnPct - stableReturnPct,

    startCoins,
    endCoins,
    coinReturnPct,

    winRatePct,
    assignmentRatePct,
    maxDrawdownPct,
    hodlMaxDrawdownPct,
    sharpeRatio,
    sortinoRatio,
    worstCyclePct,
    bestCyclePct,
    peakLtvPct: globalPeakLtvPct,
    liquidationCount,
    negativeCarryDaysPct:
      totalSimulatedDays > 0 ? (negativeCarryDays / totalSimulatedDays) * 100 : 0,

    grossOptionPremiumsUsd,
    protectivePutCostUsd: protectivePutCostUsdTotal,
    collateralYieldUsd: collateralYieldUsdTotal,
    assignmentLossesUsd: assignmentLossesUsdTotal,
    borrowInterestUsd: borrowInterestUsdTotal,
    slippageAndExchangeFeesUsd: slippageAndExchangeFeesUsdTotal,
    platformFeesTotalUsd,

    platformYieldOnCapitalAnnualPct,
    projectedAnnualPlatformRevUsd,
    tvlFor500kArrUsd,
    tvlFor1mArrUsd,
    liquidityUtilizationRatioPct,
  };

  const viability = scoreViability(config, metrics, bundle.live);

  return {
    config,
    cycles,
    dailySeries,
    metrics,
    viability,
  };
}

export function combineBasketLiveSnapshot(
  bundles: MarketHistoryBundle[],
  basketCurrency = "BTC+ETH"
): LiveMarketSnapshot {
  if (bundles.length === 0) {
    throw new Error("At least one market bundle is required");
  }
  if (bundles.length === 1) return bundles[0].live;

  const totalOi = bundles.reduce((s, b) => s + b.live.totalOptionOpenInterestUsd, 0);
  const avgSpread =
    bundles.reduce((s, b) => s + b.live.avgSpreadHaircutPct, 0) / bundles.length;
  const avgIv = bundles.reduce((s, b) => s + b.live.atmIv, 0) / bundles.length;
  const avgSpot = bundles.reduce((s, b) => s + b.live.spotPrice, 0) / bundles.length;
  const avgSpot24h = bundles.reduce((s, b) => s + b.live.spotPrice24h, 0) / bundles.length;

  // Dedupe USDC lending pools by riskUniverseId so shared PRIME pools aren't double-counted
  const seenRu = new Map<number, LiveMarketSnapshot>();
  for (const b of bundles) {
    const existing = seenRu.get(b.live.riskUniverseId);
    if (!existing || b.live.usdcPoolAvailableUsd < existing.usdcPoolAvailableUsd) {
      seenRu.set(b.live.riskUniverseId, b.live);
    }
  }
  let usdcAvail = 0;
  let usdcSupply = 0;
  for (const l of seenRu.values()) {
    usdcAvail += l.usdcPoolAvailableUsd;
    usdcSupply += l.usdcPoolTotalSupplyUsd;
  }

  const ruNames = Array.from(new Set(bundles.map((b) => b.live.riskUniverseName)));
  const earliestIdxDates = bundles
    .map((b) => b.live.earliestIndexDate ?? b.spotCandles[0]?.date ?? null)
    .filter((d): d is string => Boolean(d))
    .sort();
  const earliestSettleDates = bundles
    .map((b) => b.live.earliestSettlementDate)
    .filter((d): d is string => Boolean(d))
    .sort();

  return {
    currency: basketCurrency,
    riskUniverseId: bundles[0].live.riskUniverseId,
    riskUniverseName: ruNames.length === 1 ? ruNames[0] : ruNames.join("+"),
    spotPrice: avgSpot,
    spotPrice24h: avgSpot24h,
    liveOptionCount: bundles.reduce((s, b) => s + b.live.liveOptionCount, 0),
    totalOptionOpenInterestUsd: totalOi,
    avgSpreadHaircutPct: Number(avgSpread.toFixed(1)),
    atmIv: avgIv,
    takerFeeRate: bundles[0].live.takerFeeRate,
    makerFeeRate: bundles[0].live.makerFeeRate,
    markPriceFeeCap: bundles[0].live.markPriceFeeCap,
    strikeStep: bundles[0].live.strikeStep,
    usdcPoolAvailableUsd: usdcAvail,
    usdcPoolBorrowApy:
      bundles.reduce((s, b) => s + b.live.usdcPoolBorrowApy, 0) / bundles.length,
    usdcPoolSupplyApy:
      bundles.reduce((s, b) => s + b.live.usdcPoolSupplyApy, 0) / bundles.length,
    usdcPoolTotalSupplyUsd: usdcSupply,
    settlementCount: bundles.reduce((s, b) => s + b.live.settlementCount, 0),
    earliestSettlementDate: earliestSettleDates[earliestSettleDates.length - 1] ?? null,
    earliestIndexDate: earliestIdxDates[earliestIdxDates.length - 1] ?? null,
  };
}

export function runBasketBacktest(
  bundles: MarketHistoryBundle[],
  collateralRates: DailyRatePoint[],
  config: BacktestConfig
): BacktestResult {
  if (bundles.length === 0) {
    throw new Error("No market bundles provided for basket backtest");
  }
  if (bundles.length === 1) {
    return runBacktest(bundles[0], collateralRates, config);
  }

  // Clamp to overlapping spot candle range across all legs
  let firstAvail = bundles[0].spotCandles[0]?.date ?? config.startDate;
  let lastAvail = bundles[0].spotCandles[bundles[0].spotCandles.length - 1]?.date ?? config.endDate;
  for (const b of bundles) {
    const f = b.spotCandles[0]?.date;
    const l = b.spotCandles[b.spotCandles.length - 1]?.date;
    if (f && f > firstAvail) firstAvail = f;
    if (l && l < lastAvail) lastAvail = l;
  }
  const effStart = config.startDate < firstAvail ? firstAvail : config.startDate;
  const effEnd = config.endDate > lastAvail ? lastAvail : config.endDate;

  const legCapital = Math.max(100, config.initialCapitalUsd) / bundles.length;
  const legTvl = config.targetVaultTvlUsd / bundles.length;

  const legResults = bundles.map((b) =>
    runBacktest(b, collateralRates, {
      ...config,
      currency: b.currency,
      startDate: effStart,
      endDate: effEnd,
      initialCapitalUsd: legCapital,
      targetVaultTvlUsd: legTvl,
    })
  );

  // Merge daily series by date across all legs
  const legMaps = legResults.map((r) => new Map(r.dailySeries.map((pt) => [pt.date, pt])));
  const commonDates = legResults[0].dailySeries
    .map((pt) => pt.date)
    .filter((d) => legMaps.every((m) => m.has(d)));

  if (commonDates.length < 2) {
    throw new Error(`Overlapping date range (${effStart} to ${effEnd}) has fewer than 2 days.`);
  }

  let peakStrategyUsd = 0;
  let peakHodlUsd = 0;
  let maxDrawdownPct = 0;
  let hodlMaxDrawdownPct = 0;

  const dailySeries: DailyEquityPoint[] = commonDates.map((date) => {
    const pts = legMaps.map((m) => m.get(date)!);
    const strategyUsd = pts.reduce((s, p) => s + p.strategyUsd, 0);
    const strategyCoins = pts.reduce((s, p) => s + p.strategyCoins, 0);
    const hodlUsd = pts.reduce((s, p) => s + p.hodlUsd, 0);
    const stableUsd = pts.reduce((s, p) => s + p.stableUsd, 0);

    if (strategyUsd > peakStrategyUsd) peakStrategyUsd = strategyUsd;
    if (hodlUsd > peakHodlUsd) peakHodlUsd = hodlUsd;
    const drawdownPct =
      peakStrategyUsd > 0 ? ((strategyUsd - peakStrategyUsd) / peakStrategyUsd) * 100 : 0;
    const hodlDrawdownPct =
      peakHodlUsd > 0 ? ((hodlUsd - peakHodlUsd) / peakHodlUsd) * 100 : 0;
    if (drawdownPct < maxDrawdownPct) maxDrawdownPct = drawdownPct;
    if (hodlDrawdownPct < hodlMaxDrawdownPct) hodlMaxDrawdownPct = hodlDrawdownPct;

    let event: DailyEquityPoint["event"];
    if (pts.some((p) => p.event === "liquidation")) event = "liquidation";
    else if (pts.some((p) => p.event === "assigned")) event = "assigned";
    else if (pts.every((p) => p.event === "skipped")) event = "skipped";

    return {
      date,
      strategyUsd: Number(strategyUsd.toFixed(2)),
      strategyCoins: Number(strategyCoins.toFixed(6)),
      hodlUsd: Number(hodlUsd.toFixed(2)),
      stableUsd: Number(stableUsd.toFixed(2)),
      drawdownPct: Number(drawdownPct.toFixed(2)),
      hodlDrawdownPct: Number(hodlDrawdownPct.toFixed(2)),
      spot: pts.reduce((s, p) => s + p.spot, 0) / pts.length,
      ivPct: Number((pts.reduce((s, p) => s + p.ivPct, 0) / pts.length).toFixed(2)),
      collateralApyPct: Number(
        (pts.reduce((s, p) => s + p.collateralApyPct, 0) / pts.length).toFixed(2)
      ),
      borrowApyPct: Number(
        (pts.reduce((s, p) => s + p.borrowApyPct, 0) / pts.length).toFixed(2)
      ),
      event,
    };
  });

  // Merge cycle records (pair 1-to-1 when dates match across legs, otherwise interleave chronologically)
  const sameCycleSchedule = legResults.every(
    (r) =>
      r.cycles.length === legResults[0].cycles.length &&
      r.cycles.every(
        (c, i) =>
          c.openDate === legResults[0].cycles[i].openDate &&
          c.expiryDate === legResults[0].cycles[i].expiryDate
      )
  );

  let cycles: CycleRecord[];
  if (sameCycleSchedule) {
    cycles = legResults[0].cycles.map((c0, idx) => {
      const group = legResults.map((r) => r.cycles[idx]);
      const startEq = group.reduce((s, c) => s + c.startEquityUsd, 0);
      const endEq = group.reduce((s, c) => s + c.endEquityUsd, 0);
      const netPnl = group.reduce((s, c) => s + c.netCyclePnlUsd, 0);
      const activeGroup = group.filter((c) => c.leg !== "SKIPPED");
      const allSkipped = activeGroup.length === 0;
      const netPrem = group.reduce((s, c) => s + c.netOptionPremiumUsd, 0);
      const colYield = group.reduce((s, c) => s + c.collateralYieldUsd, 0);
      const payoffOrAssign = group.reduce((s, c) => s + c.assignmentOrCapLossUsd, 0);

      const legDetails = group
        .map((c, li) => `${bundles[li].currency}: ${formatMoney(c.netCyclePnlUsd)}`)
        .join(" · ");

      return {
        cycleIndex: idx + 1,
        openDate: c0.openDate,
        expiryDate: c0.expiryDate,
        actualDays: c0.actualDays,
        dataSource: group.some((c) => c.dataSource === "DERIVE_REAL")
          ? "DERIVE_REAL"
          : "CALIBRATED_IV",
        leg: allSkipped ? "SKIPPED" : activeGroup[0].leg,
        skipReason: allSkipped ? c0.skipReason : undefined,
        instrumentName: allSkipped
          ? "SKIPPED"
          : group
              .map((c, li) => (c.leg === "SKIPPED" ? `${bundles[li].currency}:SKIP` : c.instrumentName))
              .join(" + "),
        spotOpen: group.reduce((s, c) => s + c.spotOpen, 0) / group.length,
        spotClose: group.reduce((s, c) => s + c.spotClose, 0) / group.length,
        strike: c0.strike,
        callStrike: c0.callStrike,
        protectivePutStrike: c0.protectivePutStrike,
        entryIv:
          activeGroup.length > 0
            ? activeGroup.reduce((s, c) => s + c.entryIv, 0) / activeGroup.length
            : c0.entryIv,
        entryDelta:
          activeGroup.length > 0
            ? activeGroup.reduce((s, c) => s + c.entryDelta, 0) / activeGroup.length
            : 0,
        contracts: group.reduce((s, c) => s + c.contracts, 0),
        notionalUsd: group.reduce((s, c) => s + c.notionalUsd, 0),
        grossPremiumUsd: group.reduce((s, c) => s + c.grossPremiumUsd, 0),
        protectivePutCostUsd: group.reduce((s, c) => s + c.protectivePutCostUsd, 0),
        slippageUsd: group.reduce((s, c) => s + c.slippageUsd, 0),
        exchangeFeeUsd: group.reduce((s, c) => s + c.exchangeFeeUsd, 0),
        platformHiddenSpreadUsd: group.reduce((s, c) => s + c.platformHiddenSpreadUsd, 0),
        netOptionPremiumUsd: netPrem,
        collateralYieldUsd: colYield,
        borrowInterestUsd: group.reduce((s, c) => s + c.borrowInterestUsd, 0),
        assignmentOrCapLossUsd: payoffOrAssign,
        managementFeeUsd: group.reduce((s, c) => s + c.managementFeeUsd, 0),
        performanceFeeUsd: group.reduce((s, c) => s + c.performanceFeeUsd, 0),
        totalPlatformRevenueUsd: group.reduce((s, c) => s + c.totalPlatformRevenueUsd, 0),
        netCyclePnlUsd: netPnl,
        cycleReturnPct: startEq > 0 ? (netPnl / startEq) * 100 : 0,
        wasAssigned: group.some((c) => c.wasAssigned),
        wasEarlyClosed: group.some((c) => c.wasEarlyClosed),
        earlyCloseReason: group.find((c) => c.earlyCloseReason)?.earlyCloseReason,
        peakLtvPct: Math.max(...group.map((c) => c.peakLtvPct)),
        liquidationBreached: group.some((c) => c.liquidationBreached),
        startEquityUsd: startEq,
        endEquityUsd: endEq,
        endCoins: group.reduce((s, c) => s + c.endCoins, 0),
        hodlEquityUsd: group.reduce((s, c) => s + c.hodlEquityUsd, 0),
        stableEquityUsd: group.reduce((s, c) => s + c.stableEquityUsd, 0),
        plainEnglishSummary: allSkipped
          ? `Skipped all basket legs (${c0.skipReason ?? "filter"}). Collateral yield +${formatMoney(colYield)}; Net PnL ${formatMoney(netPnl)} (${legDetails}).`
          : `50/50 Basket (${legDetails}) · Option Net ${formatMoney(netPrem)} · Yield +${formatMoney(colYield)} · Payoff/Assign ${formatMoney(payoffOrAssign)} · Total Net ${formatMoney(netPnl)}.`,
      };
    });
  } else {
    cycles = legResults
      .flatMap((r, li) =>
        r.cycles.map((c) => ({
          ...c,
          instrumentName: `[${bundles[li].currency}] ${c.instrumentName}`,
          plainEnglishSummary: `[${bundles[li].currency}] ${c.plainEnglishSummary}`,
        }))
      )
      .sort((a, b) => a.openDate.localeCompare(b.openDate) || a.expiryDate.localeCompare(b.expiryDate))
      .map((c, idx) => ({ ...c, cycleIndex: idx + 1 }));
  }

  const startCapital = legResults.reduce((s, r) => s + r.metrics.startCapitalUsd, 0);
  const startCoins = legResults.reduce((s, r) => s + r.metrics.startCoins, 0);
  const finalDay = dailySeries[dailySeries.length - 1];
  const totalDays = Math.max(1, dateDiffDays(dailySeries[0].date, finalDay.date));
  const years = totalDays / 365;

  const endEquityUsd = finalDay.strategyUsd;
  const netReturnUsd = endEquityUsd - startCapital;
  const netReturnPct = (netReturnUsd / startCapital) * 100;
  const annualizedApyPct =
    endEquityUsd > 0 && years > 0
      ? (Math.pow(endEquityUsd / startCapital, 1 / years) - 1) * 100
      : -100;

  const hodlEndUsd = finalDay.hodlUsd;
  const hodlReturnPct = ((hodlEndUsd - startCapital) / startCapital) * 100;
  const hodlAnnualizedPct =
    hodlEndUsd > 0 && years > 0
      ? (Math.pow(hodlEndUsd / startCapital, 1 / years) - 1) * 100
      : -100;

  const stableEndUsd = finalDay.stableUsd;
  const stableReturnPct = ((stableEndUsd - startCapital) / startCapital) * 100;
  const endCoins = finalDay.strategyCoins;
  const coinReturnPct = startCoins > 0 ? ((endCoins - startCoins) / startCoins) * 100 : 0;

  const dailyRets: number[] = [];
  for (let i = 1; i < dailySeries.length; i++) {
    const prev = dailySeries[i - 1].strategyUsd;
    const cur = dailySeries[i].strategyUsd;
    if (prev > 0) dailyRets.push((cur - prev) / prev);
  }
  const meanDaily =
    dailyRets.length > 0 ? dailyRets.reduce((a, b) => a + b, 0) / dailyRets.length : 0;
  const rfDaily = 0.042 / 365;
  const stdDaily =
    dailyRets.length > 1
      ? Math.sqrt(
          dailyRets.reduce((a, b) => a + (b - meanDaily) ** 2, 0) / (dailyRets.length - 1)
        )
      : 0;
  const downRets = dailyRets.filter((r) => r < rfDaily);
  const downDev =
    downRets.length > 1
      ? Math.sqrt(
          downRets.reduce((a, b) => a + (b - rfDaily) ** 2, 0) / (downRets.length - 1)
        )
      : 0;

  const sharpeRatio = stdDaily > 1e-8 ? ((meanDaily - rfDaily) / stdDaily) * Math.sqrt(365) : 0;
  const sortinoRatio = downDev > 1e-8 ? ((meanDaily - rfDaily) / downDev) * Math.sqrt(365) : 0;

  const activeCycles = cycles.filter((c) => c.leg !== "SKIPPED");
  const isConvexStrategyGlobal =
    config.strategy === "degen_lotto" ||
    config.strategy === "risk_reversal" ||
    config.strategy === "strangle";
  const assignedCount = activeCycles.filter((c) => c.wasAssigned).length;
  const positiveCyclesCount = activeCycles.filter((c) => c.netCyclePnlUsd > 0).length;
  const winRatePct =
    activeCycles.length > 0
      ? isConvexStrategyGlobal
        ? (positiveCyclesCount / activeCycles.length) * 100
        : ((activeCycles.length - assignedCount) / activeCycles.length) * 100
      : 0;
  const assignmentRatePct =
    activeCycles.length > 0 ? (assignedCount / activeCycles.length) * 100 : 0;

  const cycleReturns = cycles.map((c) => c.cycleReturnPct);
  const worstCyclePct = cycleReturns.length > 0 ? Math.min(...cycleReturns) : 0;
  const bestCyclePct = cycleReturns.length > 0 ? Math.max(...cycleReturns) : 0;

  const grossOptionPremiumsUsd = legResults.reduce(
    (s, r) => s + r.metrics.grossOptionPremiumsUsd,
    0
  );
  const protectivePutCostUsd = legResults.reduce(
    (s, r) => s + r.metrics.protectivePutCostUsd,
    0
  );
  const collateralYieldUsd = legResults.reduce((s, r) => s + r.metrics.collateralYieldUsd, 0);
  const assignmentLossesUsd = legResults.reduce((s, r) => s + r.metrics.assignmentLossesUsd, 0);
  const borrowInterestUsd = legResults.reduce((s, r) => s + r.metrics.borrowInterestUsd, 0);
  const slippageAndExchangeFeesUsd = legResults.reduce(
    (s, r) => s + r.metrics.slippageAndExchangeFeesUsd,
    0
  );
  const platformFeesTotalUsd = legResults.reduce((s, r) => s + r.metrics.platformFeesTotalUsd, 0);

  const avgCapital = (startCapital + endEquityUsd) / 2 || startCapital;
  const platformYieldOnCapitalAnnualPct =
    years > 0 ? (platformFeesTotalUsd / avgCapital / years) * 100 : 0;
  const projectedAnnualPlatformRevUsd =
    config.targetVaultTvlUsd * (platformYieldOnCapitalAnnualPct / 100);
  const tvlFor500kArrUsd =
    platformYieldOnCapitalAnnualPct > 0.01
      ? 500_000 / (platformYieldOnCapitalAnnualPct / 100)
      : Infinity;
  const tvlFor1mArrUsd =
    platformYieldOnCapitalAnnualPct > 0.01
      ? 1_000_000 / (platformYieldOnCapitalAnnualPct / 100)
      : Infinity;

  const combinedLive = combineBasketLiveSnapshot(bundles, config.currency);
  const relevantLiquidityUsd =
    (config.strategy === "cash_secured_put" || config.strategy === "risk_reversal") &&
    config.marginMode === "borrow_usdc"
      ? Math.min(
          Math.max(
            1,
            combinedLive.usdcPoolAvailableUsd / Math.max(0.1, config.targetLtvPct / 100)
          ),
          Math.max(500_000, combinedLive.totalOptionOpenInterestUsd * 2)
        )
      : Math.max(500_000, combinedLive.totalOptionOpenInterestUsd);

  const liquidityUtilizationRatioPct =
    relevantLiquidityUsd > 0 ? (config.targetVaultTvlUsd / relevantLiquidityUsd) * 100 : 999;

  const metrics: BacktestResult["metrics"] = {
    startDate: dailySeries[0].date,
    endDate: finalDay.date,
    totalDays,
    totalCycles: cycles.length,
    activeCycles: activeCycles.length,
    skippedCycles: cycles.length - activeCycles.length,
    deriveRealCycles: cycles.filter((c) => c.dataSource === "DERIVE_REAL" && c.leg !== "SKIPPED")
      .length,
    calibratedIvCycles: cycles.filter(
      (c) => c.dataSource === "CALIBRATED_IV" && c.leg !== "SKIPPED"
    ).length,

    startCapitalUsd: startCapital,
    endEquityUsd,
    netReturnUsd,
    netReturnPct,
    annualizedApyPct: Math.max(-100, Math.min(2000, annualizedApyPct)),

    hodlEndUsd,
    hodlReturnPct,
    hodlAnnualizedPct: Math.max(-100, Math.min(2000, hodlAnnualizedPct)),
    alphaVsHodlPct: netReturnPct - hodlReturnPct,

    stableEndUsd,
    stableReturnPct,
    alphaVsStablePct: netReturnPct - stableReturnPct,

    startCoins,
    endCoins,
    coinReturnPct,

    winRatePct,
    assignmentRatePct,
    maxDrawdownPct,
    hodlMaxDrawdownPct,
    sharpeRatio,
    sortinoRatio,
    worstCyclePct,
    bestCyclePct,
    peakLtvPct: Math.max(...legResults.map((r) => r.metrics.peakLtvPct)),
    liquidationCount: legResults.reduce((s, r) => s + r.metrics.liquidationCount, 0),
    negativeCarryDaysPct:
      legResults.reduce((s, r) => s + r.metrics.negativeCarryDaysPct, 0) / legResults.length,

    grossOptionPremiumsUsd,
    protectivePutCostUsd,
    collateralYieldUsd,
    assignmentLossesUsd,
    borrowInterestUsd,
    slippageAndExchangeFeesUsd,
    platformFeesTotalUsd,

    platformYieldOnCapitalAnnualPct,
    projectedAnnualPlatformRevUsd,
    tvlFor500kArrUsd,
    tvlFor1mArrUsd,
    liquidityUtilizationRatioPct,
  };

  const viability = scoreViability(config, metrics, combinedLive);

  return {
    config,
    cycles,
    dailySeries,
    metrics,
    viability,
  };
}
