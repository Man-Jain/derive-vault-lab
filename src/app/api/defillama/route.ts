import { NextResponse } from "next/server";
import { fetchDefiLlamaPoolChart, fetchStablecoinPools } from "@/lib/data/defillama";

export const maxDuration = 60;

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const poolId = searchParams.get("poolId");
    const refresh = searchParams.get("refresh") === "1";

    if (poolId) {
      const history = await fetchDefiLlamaPoolChart(poolId, refresh);
      return NextResponse.json({ poolId, history });
    }

    const pools = await fetchStablecoinPools(refresh);
    return NextResponse.json({ pools });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to load DefiLlama data";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
