// Effects outside the database. Today there is one: paying approved cashback.
//
// A rail must accept our key and answer the same way twice, because a timeout says
// nothing about whether the money left. CoinPay's payout call takes no such key, so
// it is deliberately NOT wired here: a cashback that reaches this point with no rail
// waits as an open alert, and is never turned into ad credit instead.
import { serviceClient } from "@/lib/supabase/service";

export type PayoutRail = {
  /** What this key already produced, or null. Asked first on every attempt. */
  find(key: string): Promise<string | null>;
  pay(i: { key: string; amountCents: number; currency: string; userId: string }): Promise<string>;
};
const rails = new Map<string, PayoutRail>();
export const registerRail = (name: string, rail: PayoutRail) => void rails.set(name, rail);

export const MAX_ATTEMPTS = 8;
export const backoffMs = (attempt: number) => Math.min(6 * 3600_000, 60_000 * 2 ** attempt);

type Db = ReturnType<typeof serviceClient>;
type Claim = { id: string; status: string; rebate_cents: number; currency: string; user_id: string; payout_key: string; cv_partners: { payout_method: string } | null };

export async function payClaim(db: Db, claimId: string): Promise<"paid" | "already" | "waiting"> {
  const { data, error } = await db.from("cv_aff_claims").select("id, status, rebate_cents, currency, user_id, payout_key, cv_partners(payout_method)").eq("id", claimId).maybeSingle();
  if (error) throw new Error(error.message);
  const c = data as unknown as Claim | null;
  if (!c || c.status !== "payable") return "already";
  const method = c.cv_partners?.payout_method ?? "none";
  const { data: stop } = await db.from("cv_controls").select("key").in("scope", ["rail"]).eq("key", method).eq("paused", true).limit(1);
  if (stop?.length) return "waiting";
  const rail = rails.get(method);
  if (!rail) throw new Error(`payout rail "${method}" is not connected`);
  const ref = (await rail.find(c.payout_key)) ?? (await rail.pay({ key: c.payout_key, amountCents: c.rebate_cents, currency: c.currency, userId: c.user_id }));
  const done = await db.rpc("cv_aff_paid", { p_claim: c.id, p_payout_ref: ref });
  if (done.error) throw new Error(done.error.message);
  return done.data ? "paid" : "already";
}

export async function drainOutbox(db: Db = serviceClient(), now = Date.now()) {
  const out = { done: 0, retry: 0, dead: 0 };
  const { data, error } = await db.from("cv_outbox").select("id, topic, payload, attempts").eq("status", "pending").lte("next_at", new Date(now).toISOString()).order("id").limit(50);
  if (error) throw new Error(error.message);
  for (const row of data ?? []) {
    // Claim the row by moving its clock: a second worker sees it as not due.
    const { data: mine } = await db.from("cv_outbox").update({ next_at: new Date(now + backoffMs(row.attempts)).toISOString(), attempts: row.attempts + 1 })
      .eq("id", row.id).eq("attempts", row.attempts).eq("status", "pending").select("id");
    if (!mine?.length) continue;
    try {
      if (row.topic !== "cashback.payout") throw new Error(`no handler for ${row.topic}`);
      const r = await payClaim(db, (row.payload as { claim_id: string }).claim_id);
      if (r === "waiting") { await db.from("cv_outbox").update({ attempts: row.attempts }).eq("id", row.id); out.retry++; continue; }
      await db.from("cv_outbox").update({ status: "done", error: null }).eq("id", row.id);
      out.done++;
    } catch (e) {
      const dead = row.attempts + 1 >= MAX_ATTEMPTS;
      await db.from("cv_outbox").update({ status: dead ? "dead" : "pending", error: String(e instanceof Error ? e.message : e).slice(0, 300) }).eq("id", row.id);
      if (dead) out.dead++; else out.retry++;
    }
  }
  return out;
}
