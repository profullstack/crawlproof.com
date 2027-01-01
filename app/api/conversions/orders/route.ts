// Signed order events from a merchant's server: created, failed, settled, refunded,
// fulfilled. The merchant has already verified its payment provider's webhook.
import { NextResponse, type NextRequest } from "next/server";
import { merchantRequest, NO_STORE } from "@/lib/conversions/http";
import { takeOrderEvent } from "@/lib/conversions/orders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const m = await merchantRequest(req);
  if (!m.ok) return m.res;
  const r = await takeOrderEvent(m.merchant.id, m.body);
  return NextResponse.json(r.body, { status: r.status, headers: NO_STORE });
}
