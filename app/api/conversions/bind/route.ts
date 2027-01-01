// A merchant's server ties a referral to its signed-in buyer before they pay. This is
// the moment the reward is reserved, against every cap, in one transaction.
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { fail, merchantRequest, NO_STORE } from "@/lib/conversions/http";
import { buyerKey } from "@/lib/conversions/keys";
import { serviceClient } from "@/lib/supabase/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({
  referralId: z.guid(),
  customerKey: z.string().regex(/^[0-9a-f]{64}$/),
  // null: the merchant cannot tell. That referral waits for a person.
  priorOrders: z.number().int().min(0).max(1_000_000).nullable(),
  internal: z.boolean().default(false),
});

export async function POST(req: NextRequest) {
  const m = await merchantRequest(req);
  if (!m.ok) return m.res;
  const p = schema.safeParse(m.body);
  if (!p.success) return fail(400, "referralId, customerKey and priorOrders are required");
  const { data, error } = await serviceClient().rpc("cv_bind", {
    p_referral: p.data.referralId, p_merchant: m.merchant.id, p_buyer: buyerKey(p.data.customerKey), p_prior_orders: p.data.priorOrders, p_internal: p.data.internal,
  });
  const r = (data as { referral_id: string | null; status: string; reason: string | null }[] | null)?.[0];
  if (error || !r) return fail(503, "try again");
  return NextResponse.json({ referralId: r.referral_id, status: r.status, reason: r.reason }, { headers: NO_STORE });
}
