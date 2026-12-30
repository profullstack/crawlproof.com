// Backlink orders: checkout, delivery, release, refund, withdrawal. Balances
// move only through the bl_* functions in the migration.

import { serviceClient } from "@/lib/supabase/service";
import { createCheckoutSession, createCryptoPayout, getCheckoutSession, type CoinpayWebhookEvent } from "@/lib/coinpay";
import { globalWalletProfile } from "@/lib/coinpay-wallets";
import { isPlaceholderEmail } from "@/lib/coinpay-signin";
import { isAllowedTargetUrl } from "@/lib/rateLimit";
import { sendBacklinkEmail } from "@/lib/email";
import { env } from "@/lib/env";
import {
  ADDONS,
  BacklinkError,
  HOLD_DAYS,
  MAX_ORDER_ITEMS,
  MIN_WITHDRAW_CENTS,
  PLACEMENTS,
  quote,
  usd,
  type Addon,
  type Placement,
  type Rel,
} from "./core";
import { fetchPage, linkProblem, turnedAway, withinListing } from "./page";
import { isUuid, marketByIds } from "./store";
import { publishOrder, publishableDomains } from "./publish";

const DAY = 86_400_000;
const base = () => (env.siteUrl || "https://crawlproof.com").replace(/\/$/, "");

export type OrderStatus = "pending_payment" | "expired" | "paid" | "delivered" | "disputed" | "completed" | "refunded";
export type Order = {
  id: string;
  checkout_id: string;
  buyer_id: string;
  seller_id: string;
  listing_url: string;
  listing_scope: "domain" | "page";
  rel: Rel;
  placement: Placement;
  addons: Addon[];
  price_cents: number;
  fee_cents: number;
  target_url: string;
  anchor: string;
  extra_target_url: string | null;
  extra_anchor: string | null;
  brief: string | null;
  status: OrderStatus;
  placed_url: string | null;
  due_at: string | null;
  release_at: string | null;
  check_failures: number;
  check_error: string | null;
  closed_reason: string | null;
  created_at: string;
  article_id: string | null;
};
export const ORDER_COLUMNS =
  "id, article_id, checkout_id, buyer_id, seller_id, listing_url, listing_scope, rel, placement, addons, price_cents, fee_cents, target_url, anchor, extra_target_url, extra_anchor, brief, status, placed_url, due_at, release_at, check_failures, check_error, closed_reason, created_at";

/** What one party may see. The other side's account id stays private. */
export function orderView(o: Order, userId: string) {
  const { buyer_id, seller_id, fee_cents, checkout_id: _c, article_id: _a, ...rest } = o;
  return { ...rest, role: seller_id === userId ? "seller" : buyer_id === userId ? "buyer" : "admin", seller_gets_cents: o.price_cents - fee_cents };
}
export type OrderView = ReturnType<typeof orderView>;

function target(raw: unknown, label: string): string {
  const s = String(raw ?? "").trim();
  const check = isAllowedTargetUrl(/^https?:\/\//i.test(s) ? s : `https://${s}`);
  if (!s || !check.ok) throw new BacklinkError(`${label}: ${s && !check.ok ? check.reason : "a URL is required."}`);
  return check.url;
}
function anchorText(raw: unknown, label: string): string {
  const s = String(raw ?? "").trim().replace(/\s+/g, " ").slice(0, 120);
  if (!s) throw new BacklinkError(`${label} is required.`);
  return s;
}

export async function balance(userId: string): Promise<number> {
  const { data, error } = await serviceClient().rpc("bl_balance", { p_owner: userId });
  if (error) throw new BacklinkError("Could not read your balance. Try again.", 500);
  return Number(data ?? 0);
}

/**
 * Order up to 100 placements in one payment. Prices are read here, never taken
 * from the caller; `expect_cents` lets a screen refuse a price that moved.
 */
export async function placeOrder(user: { id: string; email: string | null }, body: Record<string, unknown>) {
  const items = Array.isArray(body.items) ? (body.items as Record<string, unknown>[]) : [];
  if (!items.length) throw new BacklinkError("Pick at least one site.");
  if (items.length > MAX_ORDER_ITEMS) throw new BacklinkError(`Up to ${MAX_ORDER_ITEMS} placements per order.`);
  if (!items.every((i) => isUuid(i?.listing_id))) throw new BacklinkError("Each item needs a listing_id.");
  const listings = new Map((await marketByIds([...new Set(items.map((i) => String(i.listing_id)))])).map((l) => [l.id, l]));

  const rows = items.map((item) => {
    const l = listings.get(String(item.listing_id));
    if (!l) throw new BacklinkError("One of those sites is no longer for sale. Reload and try again.", 409);
    if (l.owner_id === user.id) throw new BacklinkError(`${l.domain} is your own listing.`);
    const placement = String(item.placement) as Placement;
    if (!PLACEMENTS.includes(placement)) throw new BacklinkError(`placement must be one of ${PLACEMENTS.join(", ")}.`);
    const addons = [...new Set((Array.isArray(item.addons) ? item.addons : []).map(String))] as Addon[];
    if (!addons.every((a) => ADDONS.includes(a))) throw new BacklinkError(`addons must be from ${ADDONS.join(", ")}.`);
    const q = quote(l, placement, addons);
    if (!q.ok) throw new BacklinkError(`${l.domain} ${q.error}.`);
    const extra = addons.includes("extra_link");
    const pick = (k: string) => item[k] ?? body[k];
    return {
      buyer_id: user.id,
      seller_id: l.owner_id,
      listing_id: l.id,
      listing_url: l.url,
      listing_scope: l.verified_scope,
      rel: l.rel,
      turnaround_days: l.turnaround_days,
      placement,
      addons,
      price_cents: q.price_cents,
      fee_cents: q.fee_cents,
      target_url: target(pick("target_url"), "Link URL"),
      anchor: anchorText(pick("anchor"), "Anchor text"),
      extra_target_url: extra ? target(pick("extra_target_url"), "Second link URL") : null,
      extra_anchor: extra ? anchorText(pick("extra_anchor"), "Second anchor text") : null,
      brief: String(pick("brief") ?? "").trim().slice(0, 20_000) || null,
    };
  });
  if (rows.some((r) => r.placement === "post" && !r.brief)) {
    throw new BacklinkError("A blog post order needs the article, or a link to it, in the brief.");
  }
  const total = rows.reduce((s, r) => s + r.price_cents, 0);
  if (body.expect_cents !== undefined && Number(body.expect_cents) !== total) {
    throw new BacklinkError(`Prices changed: the total is now ${usd(total)}. Reload to review it.`, 409);
  }
  const fromBalance = body.pay_with === "balance";
  if (fromBalance && (await balance(user.id)) < total) throw new BacklinkError("Your balance does not cover this order.", 402);
  if (!fromBalance && (!user.email || isPlaceholderEmail(user.email))) {
    throw new BacklinkError("Add an email address in Settings first; CoinPay sends the receipt there.");
  }

  const svc = serviceClient();
  const { data: checkout, error } = await svc.from("bl_checkouts").insert({ buyer_id: user.id, amount_cents: total }).select("id").single();
  if (error || !checkout) throw new BacklinkError("Could not start checkout. Try again.", 500);
  const checkoutId = checkout.id as string;
  const { error: orderError } = await svc.from("bl_orders").insert(rows.map((r) => ({ ...r, checkout_id: checkoutId })));
  if (orderError) {
    await svc.from("bl_checkouts").delete().eq("id", checkoutId);
    console.error("[backlinks] order insert", orderError.message);
    throw new BacklinkError("Could not save the order. Try again.", 500);
  }

  if (fromBalance) {
    const { data: paid } = await svc.rpc("bl_pay_from_balance", { p_checkout: checkoutId });
    if (!paid) {
      await svc.rpc("bl_expire_checkout", { p_checkout: checkoutId });
      throw new BacklinkError("Your balance does not cover this order.", 402);
    }
    void notifyPaid(checkoutId);
    return { ok: true, total_cents: total, orders: rows.length, paid: true, url: `${base()}/dashboard/backlinks/orders?paid=balance` };
  }
  try {
    const session = await createCheckoutSession({
      amountCents: total,
      description: `CrawlProof backlinks: ${rows.length} placement${rows.length === 1 ? "" : "s"}`,
      customerEmail: user.email!,
      accountId: user.id,
      metadata: { kind: "backlinks", backlink_checkout_id: checkoutId, owner_id: user.id },
      successUrl: `${base()}/dashboard/backlinks/orders?paid=1`,
      cancelUrl: `${base()}/dashboard/backlinks/orders?canceled=1`,
    });
    const { error: saveError } = await svc.from("bl_checkouts").update({ coinpay_session_id: session.sessionId }).eq("id", checkoutId);
    // Without the session id a payment could still settle by metadata, but the poll could not find it.
    if (saveError) throw new Error(saveError.message);
    return { ok: true, total_cents: total, orders: rows.length, paid: false, url: session.url };
  } catch (err) {
    await svc.rpc("bl_expire_checkout", { p_checkout: checkoutId });
    console.error("[backlinks] checkout", err instanceof Error ? err.message : err);
    throw new BacklinkError("CoinPay could not open a checkout. Try again in a minute.", 502);
  }
}

async function settle(checkoutId: string, event: Record<string, unknown>): Promise<void> {
  const { data, error } = await serviceClient().rpc("bl_settle_checkout", { p_checkout: checkoutId, p_event: event });
  // Throw so the webhook answers 500 and CoinPay retries: this is somebody's money.
  if (error) throw new Error(`backlink checkout ${checkoutId}: ${error.message}`);
  if (data) void notifyPaid(checkoutId);
}

/** True when the event belongs to a backlink checkout. */
export async function handleBacklinkWebhook(evt: CoinpayWebhookEvent, payload: Record<string, unknown>, outcome: "complete" | "fail"): Promise<boolean> {
  const svc = serviceClient();
  const meta = evt.metadata.backlink_checkout_id;
  const find = async (column: string, value: string): Promise<string | null> => {
    const { data, error } = await svc.from("bl_checkouts").select("id").eq(column, value).maybeSingle();
    // A 500 makes CoinPay retry; "unknown payment" would drop a real one.
    if (error) throw new Error(error.message);
    return (data?.id as string | undefined) ?? null;
  };
  let id = isUuid(meta) ? await find("id", meta) : null;
  if (!id && evt.sessionId) id = await find("coinpay_session_id", evt.sessionId);
  if (!id) return false;
  // One failed coin attempt does not end a session; the poll expires those.
  if (outcome === "complete") await settle(id, payload);
  return true;
}

/** Ask CoinPay about unpaid checkouts, for a webhook that is late or lost. */
export async function reconcileCheckouts(buyerId?: string): Promise<void> {
  const svc = serviceClient();
  let q = svc.from("bl_checkouts").select("id, coinpay_session_id, created_at").eq("status", "pending");
  if (buyerId) q = q.eq("buyer_id", buyerId);
  const { data, error } = await q.order("created_at").limit(buyerId ? 10 : 50);
  if (error) throw new Error(error.message);
  for (const c of (data ?? []) as { id: string; coinpay_session_id: string | null; created_at: string }[]) {
    const session = c.coinpay_session_id ? await getCheckoutSession(c.coinpay_session_id).catch(() => null) : null;
    if (session?.status === "paid") await settle(c.id, { source: "poll_fallback", session });
    else if (session?.status === "expired" || Date.now() - Date.parse(c.created_at) > 2 * DAY) await svc.rpc("bl_expire_checkout", { p_checkout: c.id });
  }
}

// ---------------------------------------------------------------- reading

export async function listOrders(userId: string, role: "buyer" | "seller" | "admin", page = 1) {
  let q = serviceClient().from("bl_orders").select(ORDER_COLUMNS, { count: "exact" });
  if (role === "admin") q = q.eq("status", "disputed");
  else {
    q = q.eq(role === "buyer" ? "buyer_id" : "seller_id", userId);
    // An unpaid order is the buyer's business only.
    q = role === "seller" ? q.not("status", "in", "(pending_payment,expired)") : q.neq("status", "expired");
  }
  const p = Math.max(1, Math.min(1000, Math.trunc(page) || 1));
  const { data, count, error } = await q.order("created_at", { ascending: false }).order("id").range((p - 1) * 50, p * 50 - 1);
  if (error && error.code !== "PGRST103") throw new BacklinkError("Could not load your orders. Try again.", 500);
  const rows = (data ?? []) as unknown as Order[];
  // Paid blog-post orders on a site we can publish to get a one-click button.
  const open = role === "seller" ? rows.filter((o) => o.status === "paid" && o.placement !== "link") : [];
  const ready = await publishableDomains(userId, open.map(host));
  return { orders: rows.map((o) => ({ ...orderView(o, userId), can_publish: open.includes(o) && ready.has(host(o)) })), total: count ?? 0, page: p, page_size: 50 };
}

export type LinkCheck = { problem: string | null; blocked: boolean };

/** The live-link check for one order. `blocked` = we could not look, so it proves nothing either way. */
export async function checkOrder(
  o: Pick<Order, "listing_url" | "listing_scope" | "rel" | "target_url" | "extra_target_url">,
  placedUrl: string,
  get = fetchPage,
): Promise<LinkCheck> {
  const bad = (problem: string, blocked = false) => ({ problem, blocked });
  if (!withinListing(placedUrl, o.listing_url, o.listing_scope)) return bad(`That page is not on ${o.listing_url}.`);
  let page;
  try {
    page = await get(placedUrl);
  } catch {
    return bad("The page could not be loaded.");
  }
  if (!withinListing(page.url, o.listing_url, o.listing_scope)) return bad("That page redirects to another site.");
  if (turnedAway(page.status)) return bad(`The site is blocking our checker (HTTP ${page.status}). Allow the CrawlProofBot user agent.`, true);
  return { problem: linkProblem(page, o.target_url, o.rel) ?? (o.extra_target_url ? linkProblem(page, o.extra_target_url, o.rel) : null), blocked: false };
}

// ---------------------------------------------------------------- actions

export const ORDER_ACTIONS = ["deliver", "publish", "decline", "cancel", "approve", "dispute", "admin_release", "admin_refund"] as const;

export async function orderAction(userId: string, orderId: string, body: Record<string, unknown>) {
  if (!isUuid(orderId)) throw new BacklinkError("Order not found.", 404);
  const svc = serviceClient();
  const { data } = await svc.from("bl_orders").select(ORDER_COLUMNS).eq("id", orderId).maybeSingle();
  const o = data as unknown as Order | null;
  const action = String(body.action ?? "");
  const admin = action.startsWith("admin_") && !!(await svc.from("profiles").select("is_admin").eq("id", userId).maybeSingle()).data?.is_admin;
  if (!o || (o.buyer_id !== userId && o.seller_id !== userId && !admin)) throw new BacklinkError("Order not found.", 404);
  const seller = o.seller_id === userId;
  const buyer = o.buyer_id === userId;
  const reason = String(body.reason ?? "").trim().replace(/\s+/g, " ").slice(0, 500);
  const moved = (ok: unknown) => {
    if (!ok) throw new BacklinkError("That order has already moved on. Reload to see where it is.", 409);
  };
  const rpc = async (fn: "bl_release_order" | "bl_refund_order", from: OrderStatus[], why: string) => {
    const { data: ok, error } = await svc.rpc(fn, { p_order: o.id, p_from: from, p_reason: why });
    if (error) throw new BacklinkError("Could not update the order. Try again.", 500);
    moved(ok);
  };

  if ((action === "deliver" || action === "publish") && seller) {
    if (o.status !== "paid" && (o.status !== "delivered" || action === "publish")) moved(false);
    const placed = action === "publish" ? await publishOrder(o, body) : target(body.placed_url, "Page URL");
    const { problem } = await checkOrder(o, placed);
    if (problem) throw new BacklinkError(problem, 422);
    const now = Date.now();
    // Same page re-submitted after a failed check keeps its clock; a new page starts the hold again.
    const release = o.status === "delivered" && o.placed_url === placed && o.release_at ? o.release_at : new Date(now + HOLD_DAYS * DAY).toISOString();
    const { data: saved } = await svc
      .from("bl_orders")
      .update({
        status: "delivered", placed_url: placed, delivered_at: new Date(now).toISOString(), release_at: release,
        next_check_at: new Date(Math.min(Date.parse(release), now + 3 * DAY)).toISOString(), check_failures: 0, check_error: null,
      })
      .eq("id", o.id)
      .in("status", ["paid", "delivered"])
      .select("id");
    moved(saved?.length);
    void notify(o.buyer_id, `Your link is live on ${host(o)}`, [
      `${placed} now links to ${o.target_url}. We checked it.`,
      `The seller is paid on ${release.slice(0, 10)} if it stays up. Tell us before then if something is wrong.`,
    ]);
  } else if (action === "decline" && seller) {
    await rpc("bl_refund_order", ["paid"], reason ? `Seller declined: ${reason}` : "Seller declined");
    void notify(o.buyer_id, `Order declined by ${host(o)}`, [`${usd(o.price_cents)} is back in your balance. Spend it on another site or withdraw it.`, reason]);
  } else if (action === "cancel" && buyer) {
    if (o.status === "paid" && o.due_at && Date.parse(o.due_at) > Date.now()) {
      throw new BacklinkError(`The seller has until ${o.due_at.slice(0, 10)} to deliver. You can cancel after that.`, 409);
    }
    await rpc("bl_refund_order", ["paid"], "Buyer cancelled: not delivered in time");
    void notify(o.seller_id, `Order cancelled: ${host(o)}`, ["It was not delivered in time, so the buyer was refunded."]);
  } else if (action === "approve" && buyer) {
    await rpc("bl_release_order", ["delivered", "disputed"], "Approved by the buyer");
    void notify(o.seller_id, `You earned ${usd(o.price_cents - o.fee_cents)} from ${host(o)}`, ["The buyer approved the placement. It is in your balance."]);
  } else if (action === "dispute" && buyer) {
    if (!reason) throw new BacklinkError("Say what is wrong.");
    const { data: saved } = await svc
      .from("bl_orders")
      .update({ status: "disputed", closed_reason: reason, next_check_at: null })
      .eq("id", o.id)
      .eq("status", "delivered")
      .select("id");
    moved(saved?.length);
    void notify(o.seller_id, `Problem reported on your ${host(o)} order`, [reason, "The payment is on hold while CrawlProof reviews it."]);
    void notifyAdmins(o, reason);
  } else if (action === "admin_release" && admin) {
    await rpc("bl_release_order", ["disputed"], reason || "Resolved for the seller");
    void notify(o.seller_id, `Resolved: you earned ${usd(o.price_cents - o.fee_cents)}`, [reason]);
    void notify(o.buyer_id, `Your report about ${host(o)} was closed`, ["We reviewed the placement and released the payment to the seller.", reason]);
  } else if (action === "admin_refund" && admin) {
    await rpc("bl_refund_order", ["disputed"], reason || "Resolved for the buyer");
    void notify(o.buyer_id, `Refunded: ${host(o)}`, [`${usd(o.price_cents)} is back in your balance.`, reason]);
    void notify(o.seller_id, `Refunded to the buyer: ${host(o)}`, [reason]);
  } else throw new BacklinkError(ORDER_ACTIONS.includes(action as never) ? "You cannot do that on this order." : `action must be one of ${ORDER_ACTIONS.slice(0, 6).join(", ")}.`, 403);

  const { data: after } = await svc.from("bl_orders").select(ORDER_COLUMNS).eq("id", orderId).single();
  return { ok: true, order: orderView(after as unknown as Order, userId) };
}

// ---------------------------------------------------------------- withdrawals

export async function withdraw(user: { id: string; email: string | null }) {
  const svc = serviceClient();
  const wallet = await globalWalletProfile(svc, user.id);
  if (!wallet.connected || !wallet.selected) throw new BacklinkError("Connect your CoinPay wallet first, then withdraw.", 409);
  const { data, error } = await svc.rpc("bl_request_payout", {
    p_owner: user.id, p_address: wallet.selected.address, p_currency: wallet.selected.currency, p_min: MIN_WITHDRAW_CENTS,
  });
  if (error) throw new BacklinkError("Could not start the withdrawal. Try again.", 500);
  const row = (data as { new_payout: string; cents: number }[] | null)?.[0];
  if (!row) throw new BacklinkError(`The minimum withdrawal is ${usd(MIN_WITHDRAW_CENTS)}.`, 409);

  const result = await createCryptoPayout({
    recipientEmail: user.email && !isPlaceholderEmail(user.email) ? user.email : `${user.id}@users.crawlproof.com`,
    recipientWallet: wallet.selected.address,
    amountUsd: row.cents / 100,
    currency: wallet.selected.currency,
  });
  if (result.ok) {
    const done = result.status === "completed";
    await svc
      .from("bl_payouts")
      .update({ status: done ? "confirmed" : "sent", coinpay_payout_id: result.payoutId, tx_hash: result.txHash, settled_at: done ? new Date().toISOString() : null })
      .eq("id", row.new_payout);
    return { ok: true, amount_cents: row.cents, status: done ? "confirmed" : "sent" };
  }
  // Refused, or never sent (keys locked, not configured): no money moved, so give the balance back.
  if (!result.retryable || /^locked:|not configured/i.test(result.error)) {
    await svc.rpc("bl_fail_payout", { p_payout: row.new_payout, p_error: result.error });
    throw new BacklinkError(result.retryable ? "Withdrawals are paused right now. Your balance is unchanged; try again later." : `CoinPay refused the withdrawal: ${result.error}`, 503);
  }
  // A timeout may have paid. Hold it for a person rather than risk paying twice.
  await svc.from("bl_payouts").update({ error: result.error.slice(0, 500) }).eq("id", row.new_payout);
  return { ok: true, amount_cents: row.cents, status: "requested" };
}

export async function wallet(userId: string) {
  const [cents, payouts, profile] = await Promise.all([
    balance(userId),
    serviceClient().from("bl_payouts").select("id, amount_cents, currency, status, tx_hash, created_at").eq("owner_id", userId).order("created_at", { ascending: false }).limit(20),
    globalWalletProfile(serviceClient(), userId),
  ]);
  return {
    balance_cents: cents,
    min_withdraw_cents: MIN_WITHDRAW_CENTS,
    wallet: profile.connected && profile.selected ? { address: profile.selected.address, currency: profile.selected.currency } : null,
    payouts: (payouts.data ?? []) as { id: string; amount_cents: number; currency: string; status: string; tx_hash: string | null; created_at: string }[],
  };
}

// ---------------------------------------------------------------- email

const host = (o: Pick<Order, "listing_url">) => new URL(o.listing_url).hostname;

/** Best effort: an order never fails because an email did. */
export async function notify(userId: string, subject: string, lines: string[]): Promise<void> {
  try {
    const { data } = await serviceClient().from("profiles").select("email").eq("id", userId).maybeSingle();
    const to = data?.email as string | undefined;
    if (!to || isPlaceholderEmail(to)) return;
    const res = await sendBacklinkEmail({ to, subject, lines: lines.filter(Boolean), url: `${base()}/dashboard/backlinks/orders` });
    if (!res.sent) console.warn("[backlinks] email not sent:", res.error);
  } catch (err) {
    console.warn("[backlinks] email failed:", err instanceof Error ? err.message : err);
  }
}

/** An order needs a person to settle it. */
export async function notifyAdmins(o: Order, reason: string): Promise<void> {
  const { data } = await serviceClient().from("profiles").select("id").eq("is_admin", true).limit(5);
  for (const a of (data ?? []) as { id: string }[]) await notify(a.id, `Backlink order to review: ${host(o)}`, [`${o.placed_url} for ${o.target_url}`, reason]);
}

/** One email per seller, however many of their sites the buyer picked. */
async function notifyPaid(checkoutId: string): Promise<void> {
  const { data } = await serviceClient().from("bl_orders").select(ORDER_COLUMNS).eq("checkout_id", checkoutId);
  const bySeller = new Map<string, Order[]>();
  for (const o of (data ?? []) as unknown as Order[]) bySeller.set(o.seller_id, [...(bySeller.get(o.seller_id) ?? []), o]);
  for (const [seller, orders] of bySeller) {
    const earn = orders.reduce((s, o) => s + o.price_cents - o.fee_cents, 0);
    await notify(seller, `New order: ${orders.length} placement${orders.length === 1 ? "" : "s"}, ${usd(earn)} for you`, [
      ...orders.slice(0, 20).map((o) => `${host(o)}: "${o.anchor}" to ${o.target_url}, by ${o.due_at?.slice(0, 10) ?? "the due date"}`),
      orders.length > 20 ? `and ${orders.length - 20} more` : "",
      "The buyer has paid. Publish each placement and submit its page URL to get paid.",
    ]);
  }
}
