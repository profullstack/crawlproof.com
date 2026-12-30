// The ten-minute job: ownership checks, ratings, late payments, live-link
// checks, releases and automatic refunds.

import { serviceClient } from "@/lib/supabase/service";
import { measureDomain } from "@/lib/rating/store";
import { HOLD_DAYS, MAX_CHECK_FAILURES, OVERDUE_REFUND_DAYS, usd } from "./core";
import { ORDER_COLUMNS, checkOrder, notify, notifyAdmins, reconcileCheckouts, type LinkCheck, type Order } from "./orders";
import { verifyDue } from "./store";

const DAY = 86_400_000;

/** A failed read must fail the step, never look like an empty queue. */
function rows<T>(r: { data: unknown; error: { message: string } | null }): T[] {
  if (r.error) throw new Error(r.error.message);
  return (r.data ?? []) as T[];
}

/** Close an order; false when somebody else already did. */
async function moved(fn: "bl_release_order" | "bl_refund_order", args: { p_order: string; p_from: string[]; p_reason: string }): Promise<boolean> {
  const { data, error } = await serviceClient().rpc(fn, args);
  if (error) throw new Error(`${fn} ${args.p_order}: ${error.message}`);
  return data === true;
}

/** What to do with a delivered order after a check. Pure. */
export function afterCheck(
  o: { release_at: string; check_failures: number },
  check: LinkCheck,
  now: number,
): { act: "release" | "refund" | "review" | "wait"; failures: number; next: string } {
  if (check.blocked) {
    // Not evidence the link is gone, so never a refund; not evidence it is up, so never a release.
    const act = now > Date.parse(o.release_at) + HOLD_DAYS * DAY ? "review" : "wait";
    return { act, failures: o.check_failures, next: new Date(now + DAY).toISOString() };
  }
  if (check.problem) {
    const failures = o.check_failures + 1;
    return { act: failures >= MAX_CHECK_FAILURES ? "refund" : "wait", failures, next: new Date(now + DAY).toISOString() };
  }
  const release = Date.parse(o.release_at);
  return { act: now >= release ? "release" : "wait", failures: 0, next: new Date(Math.min(release, now + 3 * DAY)).toISOString() };
}

async function checkDelivered(deadline: number) {
  const svc = serviceClient();
  const out = { checked: 0, released: 0, refunded: 0 };
  const due = await svc
    .from("bl_orders")
    .select(ORDER_COLUMNS)
    .eq("status", "delivered")
    .lte("next_check_at", new Date().toISOString())
    .order("next_check_at")
    .limit(100);
  for (const o of rows<Order>(due)) {
    if (Date.now() > deadline) break;
    const check = await checkOrder(o, o.placed_url!);
    const { problem } = check;
    const step = afterCheck({ release_at: o.release_at!, check_failures: o.check_failures }, check, Date.now());
    const site = new URL(o.listing_url).hostname;
    out.checked++;
    if (step.act === "release") {
      const ok = await moved("bl_release_order", { p_order: o.id, p_from: ["delivered"], p_reason: "Link stayed live for the hold period" });
      if (ok) {
        out.released++;
        await notify(o.seller_id, `You earned ${usd(o.price_cents - o.fee_cents)} from ${site}`, ["The link stayed live, so the payment is in your balance."]);
      }
    } else if (step.act === "refund") {
      const ok = await moved("bl_refund_order", { p_order: o.id, p_from: ["delivered"], p_reason: `Link failed ${MAX_CHECK_FAILURES} daily checks: ${problem}` });
      if (ok) {
        out.refunded++;
        await notify(o.buyer_id, `Refunded: ${site}`, [`The link went missing: ${problem}`, `${usd(o.price_cents)} is back in your balance.`]);
        await notify(o.seller_id, `Refunded to the buyer: ${site}`, [`The link failed ${MAX_CHECK_FAILURES} daily checks. ${problem}`]);
      }
    } else if (step.act === "review") {
      const { data: held, error } = await svc.from("bl_orders").update({ status: "disputed", closed_reason: problem, next_check_at: null }).eq("id", o.id).eq("status", "delivered").select("id");
      if (error) throw new Error(error.message);
      if (held?.length) await notifyAdmins(o, problem ?? "");
    } else {
      // Guarded on the page we checked: the seller may have moved it meanwhile.
      await svc
        .from("bl_orders")
        .update({ check_failures: step.failures, check_error: problem, next_check_at: step.next })
        .eq("id", o.id)
        .eq("status", "delivered")
        .eq("placed_url", o.placed_url!);
      if (check.blocked && !o.check_error) {
        await notify(o.seller_id, `We cannot check your link on ${site}`, [problem!, "Your payment waits until we can see the page. The buyer can also approve it."]);
      } else if (problem && !check.blocked && step.failures === 1) {
        await notify(o.seller_id, `Fix your link on ${site}`, [problem, `Put it right within ${MAX_CHECK_FAILURES - 1} days or the buyer is refunded.`]);
      }
    }
  }
  return out;
}

async function refundOverdue(): Promise<number> {
  const svc = serviceClient();
  const late = await svc
    .from("bl_orders")
    .select(ORDER_COLUMNS)
    .eq("status", "paid")
    .lt("due_at", new Date(Date.now() - OVERDUE_REFUND_DAYS * DAY).toISOString())
    .limit(100);
  let n = 0;
  for (const o of rows<Order>(late)) {
    const ok = await moved("bl_refund_order", { p_order: o.id, p_from: ["paid"], p_reason: "Never delivered" });
    if (!ok) continue;
    n++;
    const site = new URL(o.listing_url).hostname;
    await notify(o.buyer_id, `Refunded: ${site} never delivered`, [`${usd(o.price_cents)} is back in your balance.`]);
    await notify(o.seller_id, `Order expired: ${site}`, ["It was not delivered in time, so the buyer was refunded."]);
  }
  return n;
}

/** Ratings for listed sites: missing or a month old, a few at a time (the rank source is rate limited). */
async function rateListed(): Promise<number> {
  const unrated = await serviceClient()
    .from("bl_market")
    .select("domain")
    .or(`rated_at.is.null,rated_at.lt.${new Date(Date.now() - 30 * DAY).toISOString()}`)
    .limit(200);
  const domains = [...new Set(rows<{ domain: string }>(unrated).map((r) => r.domain))].sort(() => Math.random() - 0.5).slice(0, 5);
  let n = 0;
  for (const d of domains) if (await measureDomain(d).then((r) => r.measured, () => false)) n++;
  return n;
}

export async function backlinksTick(budgetMs = 200_000) {
  const start = Date.now();
  const step = async <T,>(name: string, fn: () => Promise<T>): Promise<T | { error: string }> => {
    try {
      return await fn();
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      console.error(`[backlinks tick] ${name}:`, error);
      return { error };
    }
  };
  // Money first; each step stands alone so one failure cannot hold up the rest.
  return {
    payments: await step("payments", async () => (await reconcileCheckouts(), "ok")),
    delivered: await step("delivered", () => checkDelivered(start + budgetMs * 0.5)),
    overdue_refunds: await step("overdue", refundOverdue),
    verified: await step("verify", () => verifyDue(150, start + budgetMs * 0.85)),
    rated: await step("ratings", rateListed),
  };
}
