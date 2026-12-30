// GET /api/backlinks/v1/market?q=&offer=link|post|written&rel=&max=&min_rating=&sort=rating|price|new&page=
// The public marketplace. No key.
import { type NextRequest } from "next/server";
import { errorResponse } from "@/lib/backlinks/http";
import { searchMarket } from "@/lib/backlinks/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    return Response.json(await searchMarket(Object.fromEntries(req.nextUrl.searchParams)), { headers: { "cache-control": "public, max-age=60" } });
  } catch (err) {
    return errorResponse(err);
  }
}
