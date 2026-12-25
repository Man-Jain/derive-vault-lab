import { NextResponse } from "next/server";
import {
  fetchDeriveBorrowHistory,
  fetchDeriveIndexCandles,
  fetchDeriveOptionTrades,
  fetchDeriveSettlements,
  fetchLiveMarketSnapshot,
} from "@/lib/data/derive";
import {
  buildDailyIvSeries,
  fetchDeribitDvol,
  fetchYahooSpotCandles,
  mergeSpotCandles,
} from "@/lib/data/vol-spot";
import type { MarketHistoryBundle } from "@/lib/types";

export const maxDuration = 60;

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const currency = (searchParams.get("currency") || "BTC").toUpperCase();
    const refresh = searchParams.get("refresh") === "1";

    // Fetch live snapshot + index candles + settlements + trades + multi-year vol/spot in parallel
    const [live, deriveSpot, settlements, deriveTrades, dvol, yahooSpot] = await Promise.all([
      fetchLiveMarketSnapshot(currency, refresh),
      fetchDeriveIndexCandles(currency, 730, refresh),
      fetchDeriveSettlements(currency, refresh),
      fetchDeriveOptionTrades(currency, 85, refresh),
      currency === "BTC" || currency === "ETH"
        ? fetchDeribitDvol(currency, 730, refresh).catch(() => [])
        : Promise.resolve([]),
      fetchYahooSpotCandles(currency, 730, refresh).catch(() => []),
    ]);

    const deriveBorrowRates = await fetchDeriveBorrowHistory(
      live.riskUniverseId,
      365,
      refresh
    ).catch(() => []);

    const spotCandles = mergeSpotCandles(deriveSpot, yahooSpot);
    live.earliestIndexDate = spotCandles[0]?.date ?? null;

    const ivSeries = buildDailyIvSeries(spotCandles, dvol, deriveTrades, live.atmIv);

    const bundle: MarketHistoryBundle = {
      currency,
      fetchedAt: Date.now(),
      live,
      spotCandles,
      ivSeries,
      deriveBorrowRates,
      settlements,
      deriveTrades,
      deriveTradeWindow: {
        startDate: deriveTrades[0]?.date ?? null,
        endDate: deriveTrades[deriveTrades.length - 1]?.date ?? null,
        totalTrades: deriveTrades.length,
      },
    };

    return NextResponse.json(bundle);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to load market history";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
