// Merchant order events: stored first, answered, and applied by a function that can
// run again. If applying fails here, cv_maintain picks the stored event up.
import { serviceClient } from "@/lib/supabase/service";
import { parseOrderEvent } from "@/packages/conversions/src/core";
import { buyerKey } from "@/lib/conversions/keys";

export async function takeOrderEvent(merchantId: string, raw: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const p = parseOrderEvent(raw);
  if (!p.ok) return { status: 400, body: { error: p.error } };
  if (p.event.merchantId !== merchantId) return { status: 403, body: { error: "merchantId does not match the signature" } };
  const { customerKey, ...rest } = p.event;
  const payload = { ...rest, ...(customerKey ? { buyerKey: buyerKey(customerKey) } : {}) };
  const db = serviceClient();
  const { data, error } = await db.from("cv_order_events").insert({ merchant_id: merchantId, event_id: p.event.eventId, payload }).select("id").maybeSingle();
  if (error?.code === "23505") return { status: 200, body: { ok: true, result: "duplicate" } };
  // Not stored: say so, and the merchant sends it again.
  if (error || !data) return { status: 503, body: { error: "not stored, send it again" } };
  const done = await db.rpc("cv_process_order_event", { p_id: data.id });
  return { status: 200, body: { ok: true, result: done.error ? "queued" : done.data } };
}
