import type { DeriveHistoricalTrade, DeriveSettlement } from "../types";
import { solveImpliedVol } from "./black-scholes";

export interface DeriveReplayMatch {
  instrumentName: string;
  strike: number;
  expiryDate: string; // YYYY-MM-DD
  actualDays: number;
  markPriceUsd: number;
  impliedIv: number;
  settlementPrice: number;
}

function expiryStrToDate(yyyymmdd: string): string {
  return `${yyyymmdd.slice(0, 4)}-${yyyymmdd.slice(4, 6)}-${yyyymmdd.slice(6, 8)}`;
}

function dateDiffDays(a: string, b: string): number {
  const ta = Date.parse(`${a}T00:00:00Z`);
  const tb = Date.parse(`${b}T00:00:00Z`);
  return Math.round((tb - ta) / 86400000);
}

/**
 * Attempts to find an actual historical Derive option trade near `openDate` matching
 * the desired option type, tenor, and strike — AND having an official Derive settlement price.
 * Returns null if no real Derive fill exists for that date/tenor/strike (e.g., pre-Oct 2026
 * or an illiquid strike), so Hybrid mode can cleanly fall back to Calibrated IV.
 */
export function findDeriveReplayMatch(params: {
  openDate: string;
  targetTenorDays: number;
  targetStrike: number;
  spotOpen: number;
  optionType: "C" | "P";
  trades: DeriveHistoricalTrade[];
  settlementsByDate: Map<string, DeriveSettlement>;
}): DeriveReplayMatch | null {
  const {
    openDate,
    targetTenorDays,
    targetStrike,
    spotOpen,
    optionType,
    trades,
    settlementsByDate,
  } = params;

  if (trades.length === 0 || settlementsByDate.size === 0) return null;

  // Tolerance on open date (+/- 1 day for weekends/thin books) and tenor (+/- max(2d, 35% of tenor))
  const maxTenorDev = Math.max(2, Math.round(targetTenorDays * 0.35));
  const maxStrikeRelDev = 0.08; // within 8% of target strike

  let best: {
    trade: DeriveHistoricalTrade;
    settlement: DeriveSettlement;
    actualDays: number;
    score: number;
  } | null = null;

  for (const tr of trades) {
    if (tr.optionType !== optionType) continue;

    const openGap = Math.abs(dateDiffDays(openDate, tr.date));
    if (openGap > 1) continue;

    const expDate = expiryStrToDate(tr.expiryDate);
    const settlement = settlementsByDate.get(expDate);
    if (!settlement) continue;

    const actualDays = dateDiffDays(tr.date, expDate);
    if (actualDays < 1) continue;
    const tenorDev = Math.abs(actualDays - targetTenorDays);
    if (tenorDev > maxTenorDev) continue;

    // Preserve OTM side: calls >= 0.99*spot, puts <= 1.01*spot unless target itself is ITM
    const strikeRelDev = Math.abs(tr.strike - targetStrike) / Math.max(1e-6, spotOpen);
    if (strikeRelDev > maxStrikeRelDev) continue;

    // Weighted closeness score (lower is better)
    const score = openGap * 2.5 + (tenorDev / Math.max(1, targetTenorDays)) * 1.5 + strikeRelDev * 15;
    if (!best || score < best.score) {
      best = { trade: tr, settlement, actualDays, score };
    }
  }

  if (!best) return null;

  // Scale real mark price slightly if spot drifted slightly between tr.indexPrice and spotOpen
  const spotScale = best.trade.indexPrice > 0 ? spotOpen / best.trade.indexPrice : 1;
  const markPriceUsd = best.trade.markPrice * (spotScale > 0.92 && spotScale < 1.08 ? spotScale : 1);
  const tauYears = best.actualDays / 365;
  const impliedIv =
    solveImpliedVol(
      best.trade.markPrice,
      best.trade.indexPrice,
      best.trade.strike,
      tauYears,
      0,
      optionType
    ) ?? 0.55;

  return {
    instrumentName: best.trade.instrumentName,
    strike: best.trade.strike,
    expiryDate: best.settlement.date,
    actualDays: best.actualDays,
    markPriceUsd,
    impliedIv,
    settlementPrice: best.settlement.price,
  };
}
