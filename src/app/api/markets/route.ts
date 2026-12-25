import { NextResponse } from "next/server";
import { fetchDeriveMarkets } from "@/lib/data/derive";

export const maxDuration = 60;

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const refresh = searchParams.get("refresh") === "1";
    const markets = await fetchDeriveMarkets(refresh);
    return NextResponse.json({ markets });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to load Derive markets";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
