// GET|POST /api/rating/v1/check?domain=example.com
// The instant check behind /rating. No account needed: 20 fresh lookups per IP
// per day, and a domain measured in the last hour is answered from the shared
// row without counting. A signed-in caller or API token is not IP-limited.

import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { resolveUser } from "@/lib/affiliate/auth";
import { hashIp } from "@/lib/rateLimit";
import { clientIpFromHeaders } from "@/lib/tracker/geo";
import { checkDomain } from "@/lib/rating/store";
import { ratingErrorResponse, readJson } from "@/lib/rating/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handle(req: NextRequest, domain: unknown): Promise<Response> {
  try {
    const hasCredential = Boolean(req.headers.get("authorization")) || req.cookies.getAll().some((c) => c.name.startsWith("sb-"));
    const who = hasCredential ? await resolveUser(req) : null;
    const ownerId = who?.ok ? who.user.id : null;
    const ipHash = ownerId ? null : hashIp(clientIpFromHeaders(req.headers));
    return NextResponse.json(await checkDomain(domain, { ownerId, ipHash }));
  } catch (err) {
    return ratingErrorResponse(err);
  }
}

export async function GET(req: NextRequest) {
  return handle(req, req.nextUrl.searchParams.get("domain"));
}

export async function POST(req: NextRequest) {
  return handle(req, (await readJson(req)).domain);
}
