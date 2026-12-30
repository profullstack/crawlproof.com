// GET your marketplace balance and withdrawals; POST withdraws the whole balance to your CoinPay wallet.
import { type NextRequest } from "next/server";
import { withUser } from "@/lib/backlinks/http";
import { wallet, withdraw } from "@/lib/backlinks/orders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  return withUser(req, (user) => wallet(user.id));
}
export async function POST(req: NextRequest) {
  return withUser(req, (user) => withdraw(user));
}
