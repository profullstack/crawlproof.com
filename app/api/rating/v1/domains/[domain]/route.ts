// GET    /api/rating/v1/domains/:domain   one tracked domain, a year of history, link evidence (advanced)
// PATCH  /api/rating/v1/domains/:domain   { tier?: basic|advanced, goal?: 1-100|null, notify?, listed? }
// DELETE /api/rating/v1/domains/:domain   stop tracking

import type { NextRequest } from "next/server";
import { getTrack, removeTrack, updateTrack, type TrackPatch } from "@/lib/rating/store";
import { readJson, withOwner } from "@/lib/rating/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ domain: string }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  const { domain } = await ctx.params;
  return withOwner(req, async (owner) => ({ domain: await getTrack(owner, decodeURIComponent(domain)) }));
}

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const { domain } = await ctx.params;
  return withOwner(req, async (owner) => ({
    ok: true,
    domain: await updateTrack(owner, decodeURIComponent(domain), (await readJson(req)) as TrackPatch),
  }));
}

export async function DELETE(req: NextRequest, ctx: Ctx) {
  const { domain } = await ctx.params;
  return withOwner(req, async (owner) => {
    await removeTrack(owner, decodeURIComponent(domain));
    return { ok: true };
  });
}
