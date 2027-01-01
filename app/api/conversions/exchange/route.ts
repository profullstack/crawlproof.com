// A merchant's server swaps { token } (from ?cp_ref=) or a typed { code } for a
// referral id. A token works once, for the merchant it was made for, for ten minutes.
import { NextResponse, type NextRequest } from "next/server";
import { fail, merchantRequest, NO_STORE } from "@/lib/conversions/http";
import { hashToken } from "@/lib/conversions/links";
import { serviceClient } from "@/lib/supabase/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const m = await merchantRequest(req);
  if (!m.ok) return m.res;
  const b = m.body as { token?: unknown; code?: unknown } | null;
  const token = typeof b?.token === "string" && /^[A-Za-z0-9_-]{32}$/.test(b.token) ? b.token : null;
  const code = typeof b?.code === "string" && /^[A-Za-z0-9]{10,32}$/.test(b.code) ? b.code : null;
  if (!token && !code) return fail(400, "token or code is required");
  const { data, error } = token
    ? await serviceClient().rpc("cv_exchange", { p_token_hash: hashToken(token), p_merchant: m.merchant.id })
    : await serviceClient().rpc("cv_referral_from_code", { p_code: code, p_merchant: m.merchant.id });
  const r = (data as { referral_id: string | null; reason: string; expires_at: string | null }[] | null)?.[0];
  if (error || !r) return fail(503, "try again");
  return NextResponse.json({ referralId: r.referral_id, reason: r.reason, expiresAt: r.expires_at }, { headers: NO_STORE });
}
