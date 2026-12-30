// GET  ?role=buyer|seller&page=
// POST { items: [{listing_id, placement: link|post|written, addons?}], target_url, anchor,
//        extra_target_url?, extra_anchor?, brief?, pay_with?: coinpay|balance, expect_cents? }
//      Any field can also be set per item. Answers with the CoinPay checkout url.
import { type NextRequest } from "next/server";
import { readBody, withUser } from "@/lib/backlinks/http";
import { listOrders, placeOrder } from "@/lib/backlinks/orders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams;
  return withUser(req, (user) => listOrders(user.id, p.get("role") === "seller" ? "seller" : "buyer", Number(p.get("page"))));
}
export async function POST(req: NextRequest) {
  return withUser(req, async (user) => Response.json(await placeOrder(user, await readBody(req)), { status: 201 }));
}
