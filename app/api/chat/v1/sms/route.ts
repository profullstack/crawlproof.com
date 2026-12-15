// smshub webhook: a human's SMS reply to a chat hand-off.
// Register on smshub: `smshub-cli webhook add https://crawlproof.com/api/chat/v1/sms
// --events message.received`, then put its whsec_ secret in
// SMSHUB_CHAT_WEBHOOK_SECRET. Deliveries are Standard Webhooks signed CloudEvents.

import { NextRequest, NextResponse } from "next/server";
import { verifyAndParse } from "@profullstack/webhooks";
import { inboundSms } from "@/lib/chat/service";

export const runtime = "nodejs";

type Received = { type?: string; data?: { from?: string; body?: string; number?: string } };

export async function POST(request: NextRequest) {
  const secret = process.env.SMSHUB_CHAT_WEBHOOK_SECRET;
  if (!secret) return NextResponse.json({ error: "not configured" }, { status: 503 });
  const body = await request.text();
  const r = verifyAndParse<Received>({ headers: request.headers, body, secret });
  if (!r.ok) return NextResponse.json({ error: "bad signature" }, { status: 401 });
  const ev = r.event as Received;
  if (ev.type !== "message.received" || !ev.data?.from || !ev.data.body) {
    return NextResponse.json({ ignored: true });
  }
  // Only the chat line's texts are chat replies; the same account may own other lines.
  const line = process.env.SMSHUB_CHAT_FROM;
  if (line && ev.data.number && ev.data.number !== line) return NextResponse.json({ ignored: true });
  try {
    return NextResponse.json(await inboundSms(ev.data.from, ev.data.body));
  } catch (e) {
    console.error("[chat] inbound sms failed", e);
    // 500 so smshub retries.
    return NextResponse.json({ error: "failed" }, { status: 500 });
  }
}
