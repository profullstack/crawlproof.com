// Shared glue for the /api/rating/v1 routes: auth by session cookie or
// `Authorization: Bearer crp_…`, and RatingError → JSON status.

import { NextResponse, type NextRequest } from "next/server";
import { resolveUser } from "@/lib/affiliate/auth";
import { RatingError } from "./store";

export function ratingErrorResponse(err: unknown): Response {
  if (err instanceof RatingError) return NextResponse.json({ error: err.message }, { status: err.status });
  console.error("[rating api]", err);
  return NextResponse.json({ error: "Internal error." }, { status: 500 });
}

export async function withOwner(
  req: NextRequest,
  fn: (ownerId: string) => Promise<Response | Record<string, unknown>>,
): Promise<Response> {
  const who = await resolveUser(req);
  if (!who.ok) return NextResponse.json({ error: who.error }, { status: who.status });
  try {
    const out = await fn(who.user.id);
    return out instanceof Response ? out : NextResponse.json(out);
  } catch (err) {
    return ratingErrorResponse(err);
  }
}

/** A path segment, decoded once. A malformed escape is passed through and fails validation as a 400, not a 500. */
export function segment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export async function readJson(req: NextRequest): Promise<Record<string, unknown>> {
  return ((await req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
}
