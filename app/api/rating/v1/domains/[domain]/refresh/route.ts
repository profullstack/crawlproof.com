// POST /api/rating/v1/domains/:domain/refresh   update now. Free; a domain is re-measured at most once an hour.

import type { NextRequest } from "next/server";
import { refreshTrack } from "@/lib/rating/store";
import { withOwner } from "@/lib/rating/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, ctx: { params: Promise<{ domain: string }> }) {
  const { domain } = await ctx.params;
  return withOwner(req, async (owner) => {
    const { measured, ...track } = await refreshTrack(owner, decodeURIComponent(domain));
    return { ok: true, measured, domain: track };
  });
}
