// Referral links for the signed-in account (cookie, or a crp_ token).
//   GET     your links, rewards and totals
//   POST    { destination } make (or get back) a link
//   DELETE  { code } stop a link; rewards already promised are kept
import { NextResponse, type NextRequest } from "next/server";
import { createLink, referralSummary } from "@/lib/conversions/links";
import { fail, NO_STORE, parseJson, readBody, signedIn, tooMany } from "@/lib/conversions/http";
import { serviceClient } from "@/lib/supabase/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const a = await signedIn(req);
  if (!a.ok) return a.res;
  return NextResponse.json(await referralSummary(a.userId), { headers: NO_STORE });
}
export async function POST(req: NextRequest) {
  const a = await signedIn(req);
  if (!a.ok) return a.res;
  if (tooMany(req, "cv-links", 20)) return fail(429, "Too many links. Wait a minute.");
  const b = parseJson(await readBody(req, 2048)) as { destination?: unknown } | undefined;
  if (typeof b?.destination !== "string" || b.destination.length > 80) return fail(400, "destination is required");
  const r = await createLink(a.userId, a.email, b.destination);
  return r.ok ? NextResponse.json(r.link, { status: 201, headers: NO_STORE }) : fail(r.status, r.error);
}
export async function DELETE(req: NextRequest) {
  const a = await signedIn(req);
  if (!a.ok) return a.res;
  const b = parseJson(await readBody(req, 2048)) as { code?: unknown } | undefined;
  if (typeof b?.code !== "string") return fail(400, "code is required");
  const { data, error } = await serviceClient().from("cv_links").update({ revoked_at: new Date().toISOString() })
    .eq("code", b.code).eq("owner_id", a.userId).is("revoked_at", null).select("code");
  if (error) return fail(500, "Could not stop the link.");
  return data?.length ? NextResponse.json({ ok: true }, { headers: NO_STORE }) : fail(404, "No such link.");
}
