// Shared glue for /api/backlinks/v1: session cookie or crp_ token, and
// BacklinkError to a JSON status.

import { NextResponse, type NextRequest } from "next/server";
import { resolveUser } from "@/lib/affiliate/auth";
import { BacklinkError } from "./core";

type User = { id: string; email: string | null };

export async function withUser(req: NextRequest, fn: (user: User) => Promise<Response | Record<string, unknown>>): Promise<Response> {
  const who = await resolveUser(req);
  if (!who.ok) return NextResponse.json({ error: who.error }, { status: who.status });
  try {
    const out = await fn(who.user);
    return out instanceof Response ? out : NextResponse.json(out);
  } catch (err) {
    return errorResponse(err);
  }
}

export function errorResponse(err: unknown): Response {
  if (err instanceof BacklinkError) return NextResponse.json({ error: err.message }, { status: err.status });
  console.error("[backlinks api]", err);
  return NextResponse.json({ error: "Something went wrong. Try again." }, { status: 500 });
}

export async function readBody(req: NextRequest): Promise<Record<string, unknown>> {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new BacklinkError("Body must be a JSON object.");
  return body as Record<string, unknown>;
}
