// Shared bits for the public chat routes: CORS (the widget runs on customers'
// origins), JSON errors and a per-IP limiter. The limiter is in memory: the
// web app is one process on dev2, and a restart forgiving a few messages is fine.

import { NextResponse } from "next/server";
import { hashIp } from "@/lib/ipHash";
import { ChatError } from "./store";

export const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type",
  "access-control-max-age": "86400",
};

export function preflight() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

export function json(body: unknown, status = 200, extra: Record<string, string> = {}) {
  return NextResponse.json(body, { status, headers: { ...CORS, "cache-control": "no-store", ...extra } });
}

export function fail(e: unknown) {
  if (e instanceof ChatError) return json({ error: e.message }, e.status);
  console.error("[chat]", e);
  return json({ error: "something went wrong" }, 500);
}

export function clientIpHash(req: Request): string {
  const ip = req.headers.get("x-real-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;
  return hashIp(ip);
}

const buckets = new Map<string, { n: number; reset: number }>();
/** true when `key` is still under `max` hits in the current `windowMs`. */
export function allow(key: string, max: number, windowMs: number, now = Date.now()): boolean {
  const b = buckets.get(key);
  if (!b || b.reset <= now) {
    if (buckets.size > 50_000) buckets.clear();
    buckets.set(key, { n: 1, reset: now + windowMs });
    return true;
  }
  b.n += 1;
  return b.n <= max;
}

export async function readJson(req: Request): Promise<Record<string, unknown>> {
  try {
    const v = await req.json();
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    throw new ChatError(400, "body must be JSON");
  }
}

export const s = (v: unknown) => (typeof v === "string" ? v : "");
