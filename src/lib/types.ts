export type StrategyType =
  | "covered_call"
  | "cash_secured_put"
  | "wheel"
  | "collar"
  | "degen_lotto"
  | "risk_reversal"
  | "strangle";

export type PricingMode = "hybrid" | "derive_real" | "calibrated_iv";
export type StrikeSelectionMode = "delta" | "otm_pct";
export type MarginMode = "borrow_usdc" | "direct_margin";

export interface DailySpotCandle {
  date: string; // YYYY-MM-DD (UTC)
  timestamp: number; // unix seconds (00:00 UTC or candle close)
  open: number;
  high: number;
  low: number;
  close: number;
  source: "derive" | "yahoo";
}

export interface DailyIvPoint {
  date: string;
  iv: number; // decimal e.g. 0.65 for 65%
  source: "deribit_dvol" | "derive_trades" | "realized_calibrated";
}

export interface DailyRatePoint {
  date: string;
  supplyApy: number; // decimal e.g. 0.047 for 4.7%
  borrowApy: number; // decimal e.g. 0.005 for 0.5%
  tvlUsd?: number;
}

export interface DeriveSettlement {
  expiryDate: string; // YYYYMMDD
  date: string; // YYYY-MM-DD
  utcExpirySec: number;
  price: number;
}

export interface DeriveHistoricalTrade {
  instrumentName: string;
  currency: string;
  expiryDate: string; // YYYYMMDD
  strike: number;
  optionType: "C" | "P";
  timestampMs: number;
  date: string; // YYYY-MM-DD
  tradePrice: number;
  markPrice: number;
  indexPrice: number;
  tradeAmount: number;
}

export interface LiveMarketSnapshot {
  currency: string;
  riskUniverseId: number;
  riskUniverseName: string;
  spotPrice: number;
  spotPrice24h: number;
  liveOptionCount: number;
  totalOptionOpenInterestUsd: number;
  avgSpreadHaircutPct: number; // (mark - bid)/mark across liquid OTM options
  atmIv: number; // decimal e.g. 0.55
  takerFeeRate: number; // e.g. 0.0003
  makerFeeRate: number;
  markPriceFeeCap: number; // e.g. 0.125
  strikeStep: number; // inferred strike increment e.g. 1000 for BTC, 5 for NVDA
  usdcPoolAvailableUsd: number;
  usdcPoolBorrowApy: number;
  usdcPoolSupplyApy: number;
  usdcPoolTotalSupplyUsd: number;
  settlementCount: number;
  earliestSettlementDate: string | null;
  earliestIndexDate: string | null;
}

export interface DefiLlamaPoolMeta {
  pool: string;
  project: string;
  chain: string;
  symbol: string;
  apy: number; // percentage e.g. 5.07
  apyBase: number;
  tvlUsd: number;
  label: string;
}

export interface MarketHistoryBundle {
  currency: string;
  fetchedAt: number;
  live: LiveMarketSnapshot;
  spotCandles: DailySpotCandle[];
  ivSeries: DailyIvPoint[];
  deriveBorrowRates: DailyRatePoint[]; // USDC borrow/supply in asset's Risk Universe
  settlements: DeriveSettlement[];
  deriveTrades: DeriveHistoricalTrade[];
  deriveTradeWindow: {
    startDate: string | null;
    endDate: string | null;
    totalTrades: number;
  };
}

export interface BacktestConfig {
  currency: string;
  strategy: StrategyType;
  pricingMode: PricingMode;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  initialCapitalUsd: number;

  // Option knobs
  tenorDays: number; // 1, 3, 7, 14, 30
  strikeMode: StrikeSelectionMode;
  targetDelta: number; // 0.05..0.45 (absolute value)
  otmPct: number; // 0..30 (percentage)
  roundStrikes: boolean;
  autoCompound: boolean;

  // Collar protective put (only used when strategy === 'collar')
  collarPutOtmPct: number; // e.g. 15%

  // Convex / High-Risk Strategies
  lottoBudgetPct: number; // % of capital spent per cycle on long options (0 = yield-only Shield Mode)
  riskRevCallDelta: number; // upside call delta bought using short put proceeds (e.g. 0.15)

  // Collateral & Leverage (primarily Cash-Secured Put & Wheel USDC legs, optional on Covered Call)
  collateralPoolId: string; // "none" | "custom" | DefiLlama UUID
  customCollateralAprPct: number; // e.g. 4.7
  marginMode: MarginMode;
  targetLtvPct: number; // 10..70
  liquidationThresholdPct: number; // default 80
  optionAllocationPct: number; // 25..100

  // Active Regime Filters
  enableMinIvFilter: boolean;
  minIvPct: number; // e.g. 45
  enableMomentumFilter: boolean;
  momentumMaDays: number; // e.g. 20
  momentumThresholdPct: number; // e.g. 5
  enableVolAdaptiveStrike: boolean;
  volAdaptiveMultiplier: number; // e.g. 1.25 (push OTM further when 7d RV > 1.25 * 30d RV)
  enableTakeProfitStopLoss: boolean;
  takeProfitPct: number; // e.g. 75 (% of max profit)
  stopLossMultiple: number; // e.g. 2.5 (close if option reaches 2.5x entry)

  // Friction & Platform Economics
  slippageHaircutPct: number; // % haircut off mark price (e.g. 10%)
  useDeriveFees: boolean;
  managementFeeAnnualPct: number; // e.g. 1.0%
  performanceFeePct: number; // % of positive option yield (e.g. 15%)
  hiddenSpreadMarkupPct: number; // % of gross option premium kept by platform (e.g. 0% or 15% for Dual Investment)
  targetVaultTvlUsd: number; // e.g. 5_000_000
}

export interface CycleRecord {
  cycleIndex: number;
  openDate: string;
  expiryDate: string;
  actualDays: number;
  dataSource: "DERIVE_REAL" | "CALIBRATED_IV";
  leg: "CALL" | "PUT" | "COLLAR" | "LOTTO_CALL" | "RISK_REV" | "STRANGLE" | "SKIPPED";
  skipReason?: string;
  instrumentName: string;
  spotOpen: number;
  spotClose: number;
  strike: number;
  callStrike?: number;
  protectivePutStrike?: number;
  entryIv: number; // decimal
  entryDelta: number;
  contracts: number;
  notionalUsd: number;

  // Cashflows (all in USD for this cycle)
  grossPremiumUsd: number;
  protectivePutCostUsd: number;
  slippageUsd: number;
  exchangeFeeUsd: number;
  platformHiddenSpreadUsd: number;
  netOptionPremiumUsd: number; // after slippage, exchange fee, hidden spread, protective put
  collateralYieldUsd: number;
  borrowInterestUsd: number;
  assignmentOrCapLossUsd: number; // <= 0 when ITM hurts, 0 when OTM
  managementFeeUsd: number;
  performanceFeeUsd: number;
  totalPlatformRevenueUsd: number;
  netCyclePnlUsd: number;
  cycleReturnPct: number;

  // State tracking
  wasAssigned: boolean;
  wasEarlyClosed: boolean;
  earlyCloseReason?: string;
  peakLtvPct: number;
  liquidationBreached: boolean;
  startEquityUsd: number;
  endEquityUsd: number;
  endCoins: number;
  hodlEquityUsd: number;
  stableEquityUsd: number;
  plainEnglishSummary: string;
}

export interface DailyEquityPoint {
  date: string;
  strategyUsd: number;
  strategyCoins: number;
  hodlUsd: number;
  stableUsd: number;
  drawdownPct: number;
  hodlDrawdownPct: number;
  spot: number;
  ivPct: number;
  collateralApyPct: number;
  borrowApyPct: number;
  event?: "assigned" | "skipped" | "liquidation";
}

export interface ViabilityFlag {
  id: string;
  severity: "pass" | "warn" | "fail";
  title: string;
  detail: string;
}

export interface BacktestResult {
  config: BacktestConfig;
  cycles: CycleRecord[];
  dailySeries: DailyEquityPoint[];
  metrics: {
    startDate: string;
    endDate: string;
    totalDays: number;
    totalCycles: number;
    activeCycles: number;
    skippedCycles: number;
    deriveRealCycles: number;
    calibratedIvCycles: number;

    // User returns
    startCapitalUsd: number;
    endEquityUsd: number;
    netReturnUsd: number;
    netReturnPct: number;
    annualizedApyPct: number;

    // Benchmarks
    hodlEndUsd: number;
    hodlReturnPct: number;
    hodlAnnualizedPct: number;
    alphaVsHodlPct: number;

    stableEndUsd: number;
    stableReturnPct: number;
    alphaVsStablePct: number;

    // Coin-denominated (important for Covered Calls)
    startCoins: number;
    endCoins: number;
    coinReturnPct: number;

    // Risk
    winRatePct: number;
    assignmentRatePct: number;
    maxDrawdownPct: number;
    hodlMaxDrawdownPct: number;
    sharpeRatio: number;
    sortinoRatio: number;
    worstCyclePct: number;
    bestCyclePct: number;
    peakLtvPct: number;
    liquidationCount: number;
    negativeCarryDaysPct: number;

    // Attribution ($)
    grossOptionPremiumsUsd: number;
    protectivePutCostUsd: number;
    collateralYieldUsd: number;
    assignmentLossesUsd: number;
    borrowInterestUsd: number;
    slippageAndExchangeFeesUsd: number;
    platformFeesTotalUsd: number;

    // Platform Business Economics (scaled to targetVaultTvlUsd)
    platformYieldOnCapitalAnnualPct: number;
    projectedAnnualPlatformRevUsd: number;
    tvlFor500kArrUsd: number;
    tvlFor1mArrUsd: number;
    liquidityUtilizationRatioPct: number; // target TVL / live liquidity
  };
  viability: {
    verdict: "VIABLE" | "NEEDS_TUNING" | "NOT_VIABLE";
    score: number; // 0..100
    headline: string;
    flags: ViabilityFlag[];
  };
}

export interface SweepCell {
  tenorDays: number;
  targetDelta: number;
  netReturnPct: number;
  annualizedApyPct: number;
  alphaVsHodlPct: number;
  winRatePct: number;
  maxDrawdownPct: number;
  sharpeRatio: number;
  verdict: "VIABLE" | "NEEDS_TUNING" | "NOT_VIABLE";
}
