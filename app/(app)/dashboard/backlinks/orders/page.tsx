import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { ADDON_KEY, PLACEMENT_KEY, PRICE_LABEL, usd } from "@/lib/backlinks/core";
import { listOrders, reconcileCheckouts, wallet, type OrderStatus, type OrderView } from "@/lib/backlinks/orders";
import { BacklinkTabs } from "@/components/backlinks/tabs";
import { OrderActions, WithdrawButton } from "@/components/backlinks/order-actions";

export const metadata = { title: "Backlink orders" };
export const dynamic = "force-dynamic";

const STATUS: Record<OrderStatus, [string, string]> = {
  pending_payment: ["Waiting for payment", "badge-warn"],
  expired: ["Not paid", ""],
  paid: ["To deliver", "badge-warn"],
  delivered: ["Live, on hold", "badge-pass"],
  disputed: ["Under review", "badge-fail"],
  completed: ["Complete", "badge-pass"],
  refunded: ["Refunded", ""],
};

function OrderCard({ o, now }: { o: OrderView; now: number }) {
  const [label, cls] = STATUS[o.status];
  return (
    <li className="card p-4 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <strong>{o.listing_url.replace(/^https:\/\/|\/$/g, "")}</strong>
        <span className={`badge ${cls}`}>{label}</span>
        <span className="text-[var(--color-muted)]">{[PRICE_LABEL[PLACEMENT_KEY[o.placement]], ...o.addons.map((a) => PRICE_LABEL[ADDON_KEY[a]])].join(" + ")}, {o.rel}</span>
        <strong className="ml-auto">{o.role === "seller" ? `You earn ${usd(o.seller_gets_cents)}` : usd(o.price_cents)}</strong>
      </div>
      <dl className="mt-3 grid gap-1 break-words [&_dt]:inline [&_dt]:font-semibold [&_dd]:inline [&_dd]:text-[var(--color-muted)]">
        <div><dt>Link: </dt><dd>&ldquo;{o.anchor}&rdquo; to {o.target_url}</dd></div>
        {o.extra_target_url && <div><dt>Second link: </dt><dd>&ldquo;{o.extra_anchor}&rdquo; to {o.extra_target_url}</dd></div>}
        {o.placed_url && <div><dt>Live at: </dt><dd><a className="underline" href={o.placed_url} target="_blank" rel="noreferrer nofollow">{o.placed_url}</a></dd></div>}
        {o.status === "paid" && o.due_at && <div><dt>Due: </dt><dd>{o.due_at.slice(0, 10)}</dd></div>}
        {o.status === "delivered" && o.release_at && <div><dt>Seller paid on: </dt><dd>{o.release_at.slice(0, 10)}</dd></div>}
        {o.closed_reason && <div><dt>Note: </dt><dd>{o.closed_reason}</dd></div>}
      </dl>
      {o.check_error && o.status === "delivered" && <p className="mt-2 text-[var(--color-fail)]">Last check failed: {o.check_error}</p>}
      {o.brief && <details className="mt-2"><summary className="cursor-pointer">Brief</summary><p className="mt-2 whitespace-pre-wrap break-words text-[var(--color-muted)]">{o.brief}</p></details>}
      <OrderActions order={o} now={now} />
    </li>
  );
}

export default async function BacklinkOrdersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login?redirect=/dashboard/backlinks/orders");
  // Back from CoinPay before its webhook landed: ask directly.
  if (sp.paid === "1") await reconcileCheckouts(user.id).catch((e) => console.warn("[backlinks] reconcile", e));

  const { data: profile } = await supabase.from("profiles").select("is_admin").eq("id", user.id).maybeSingle();
  const [selling, buying, disputes, money] = await Promise.all([
    listOrders(user.id, "seller", Number(sp.spage)),
    listOrders(user.id, "buyer", Number(sp.bpage)),
    profile?.is_admin ? listOrders(user.id, "admin") : null,
    wallet(user.id),
  ]);
  // Disputes between other people are the ones an admin has to settle.
  const review = disputes?.orders.map((o) => ({ ...o, role: "admin" })) ?? [];
  const now = new Date().getTime();
  const connect = `/api/v1/coinpay/oauth/start?mode=connect&wallets=1&next=${encodeURIComponent("/dashboard/backlinks/orders")}`;
  const lists = [
    { title: "Selling", r: selling, key: "spage", empty: <>No orders for your sites yet. <Link className="underline" href="/dashboard/backlinks">Check your listings</Link>.</> },
    { title: "Buying", r: buying, key: "bpage", empty: <>Nothing ordered yet. <Link className="underline" href="/backlinks">Browse the marketplace</Link>.</> },
  ];

  return (
    <div>
      <h1 className="text-3xl font-extrabold">Orders and balance</h1>
      <BacklinkTabs current="orders" />
      {sp.paid === "balance" && <p role="status" className="card mt-6 p-3 text-sm text-[var(--color-pass)]">Paid from your balance. The sellers have been told.</p>}
      {sp.paid === "1" && <p role="status" className="card mt-6 p-3 text-sm text-[var(--color-pass)]">Thanks. Orders move to &ldquo;To deliver&rdquo; as soon as CoinPay confirms the payment; crypto can take a few minutes.</p>}
      {sp.canceled && <p role="status" className="card mt-6 p-3 text-sm">Checkout cancelled. Nothing was charged.</p>}

      <section className="card mt-6 p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-[var(--color-muted)]">Balance</h2>
            <p className="text-3xl font-extrabold">{usd(money.balance_cents)}</p>
            <p className="mt-1 text-sm text-[var(--color-muted)]">Earnings and refunds. {money.wallet ? `Withdraws to ${money.wallet.currency.toUpperCase()} ${money.wallet.address.slice(0, 8)}…` : `Minimum withdrawal ${usd(money.min_withdraw_cents)}.`}</p>
          </div>
          {money.wallet ? <WithdrawButton disabled={money.balance_cents < money.min_withdraw_cents} /> : <a className="btn" href={connect}>Connect CoinPay wallet</a>}
        </div>
        {money.payouts.length > 0 && <ul className="mt-4 space-y-1 text-sm text-[var(--color-muted)]">{money.payouts.map((p) => <li key={p.id}>{p.created_at.slice(0, 10)}: {usd(p.amount_cents)} {p.currency.toUpperCase()}, {p.status}</li>)}</ul>}
      </section>

      {review.length > 0 && <section className="mt-8"><h2 className="text-xl font-bold">Disputes to settle ({review.length})</h2><ul className="mt-3 space-y-3">{review.map((o) => <OrderCard key={o.id} o={o} now={now} />)}</ul></section>}
      {lists.map(({ title, r, key, empty }) => (
        <section key={key} className="mt-8">
          <h2 className="text-xl font-bold">{title}</h2>
          {r.orders.length ? <ul className="mt-3 space-y-3">{r.orders.map((o) => <OrderCard key={o.id} o={o} now={now} />)}</ul> : <p className="card mt-3 p-5 text-sm text-[var(--color-muted)]">{empty}</p>}
          {r.total > r.page_size && (
            <nav aria-label={`${title} pages`} className="mt-3 flex gap-3 text-sm">
              {r.page > 1 && <Link className="underline" href={`?${key}=${r.page - 1}`}>Newer</Link>}
              {r.page * r.page_size < r.total && <Link className="underline" href={`?${key}=${r.page + 1}`}>Older</Link>}
            </nav>
          )}
        </section>
      ))}
    </div>
  );
}
