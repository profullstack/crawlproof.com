// A partner network's signed postback: reported, approved, commission_received,
// rejected, expired, disputed, reversed. Replays and stale events change nothing.
import { NextResponse, type NextRequest } from "next/server";
import { fail, NO_STORE, parseJson, readBody } from "@/lib/conversions/http";
import { conversionsSecret, partnerKey } from "@/lib/conversions/keys";
import { parsePartnerEvent, takePartnerEvent } from "@/lib/conversions/cashback";
import { SIGNATURE_HEADER, verifyRequest } from "@/packages/conversions/src/server";
import { serviceClient } from "@/lib/supabase/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(req: NextRequest, { params }: { params: Promise<{ partner: string }> }) {
  const { partner } = await params;
  if (!conversionsSecret()) return fail(503, "conversions are not configured");
  const raw = await readBody(req);
  if (raw === null) return fail(413, "body too large");
  const { data } = await serviceClient().from("cv_partners").select("id, key_version").eq("id", partner).maybeSingle();
  if (!data || !verifyRequest(partnerKey(data.id as string, data.key_version as number), partner, raw, req.headers.get(SIGNATURE_HEADER))) return fail(401, "bad signature");
  const p = parsePartnerEvent(parseJson(raw));
  if (!p.ok) return fail(400, p.error);
  try {
    return NextResponse.json({ ok: true, result: await takePartnerEvent(partner, p.event) }, { headers: NO_STORE });
  } catch { return fail(503, "not stored, send it again"); }
}
