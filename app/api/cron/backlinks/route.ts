import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { backlinksTick } from "@/lib/backlinks/tick";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function GET(req: Request) {
  return POST(req);
}

/** Ownership checks, late payments, live-link checks, releases and refunds for the backlink marketplace. */
export async function POST(req: Request) {
  const incoming =
    req.headers.get("x-cron-secret") ??
    req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!env.cronSecret || incoming !== env.cronSecret) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  try {
    const steps = await backlinksTick();
    const ok = !Object.values(steps).some((s) => typeof s === "object" && "error" in s);
    return NextResponse.json({ ok, ...steps }, { status: ok ? 200 : 500 });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
