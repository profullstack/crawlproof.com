// GET  /api/rating/v1/domains        the domains you track, with rating, changes and history
// POST /api/rating/v1/domains        track one { domain, advanced? }

import type { NextRequest } from "next/server";
import { addTrack, listTracks } from "@/lib/rating/store";
import { readJson, withOwner } from "@/lib/rating/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return withOwner(req, async (owner) => ({ domains: await listTracks(owner) }));
}

export async function POST(req: NextRequest) {
  return withOwner(req, async (owner) => {
    const body = await readJson(req);
    const track = await addTrack(owner, body.domain, { advanced: body.advanced === true || body.tier === "advanced" });
    return Response.json({ ok: true, domain: track }, { status: 201 });
  });
}
