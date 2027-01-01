import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { drainOutbox } from "@/lib/conversions/outbox";

export const runtime = "nodejs";
export const maxDuration = 60;

/** Sends what the database has queued. Holds, releases and expiry run in cv_maintain(). */
export async function POST(req: Request) {
  const incoming = req.headers.get("x-cron-secret") ?? req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!env.cronSecret || incoming !== env.cronSecret) return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  try {
    return NextResponse.json({ ok: true, ...(await drainOutbox()) });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
