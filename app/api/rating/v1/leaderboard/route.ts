// GET /api/rating/v1/leaderboard?limit=20   public: listed domains ranked by 30-day rating growth
// GET /api/rating/v1/leaderboard?all=1      public: every listed domain (the directory)

import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { leaderboard, listedDomains } from "@/lib/rating/store";
import { ratingErrorResponse } from "@/lib/rating/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    const headers = { "cache-control": "public, max-age=300, s-maxage=600" };
    if (sp.get("all")) {
      const domains = (await listedDomains()).sort((a, b) => a.domain.localeCompare(b.domain));
      return NextResponse.json({ domains }, { headers });
    }
    return NextResponse.json({ domains: await leaderboard(Number(sp.get("limit")) || 20) }, { headers });
  } catch (err) {
    return ratingErrorResponse(err);
  }
}
