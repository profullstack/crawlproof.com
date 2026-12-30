import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { MAX_ORDER_ITEMS } from "@/lib/backlinks/core";
import { balance } from "@/lib/backlinks/orders";
import { isUuid, marketByIds, type MarketRow } from "@/lib/backlinks/store";
import { OrderForm } from "@/components/backlinks/order-form";

export const metadata = { title: "Order backlinks" };
export const dynamic = "force-dynamic";

export default async function BacklinkOrderPage({ searchParams }: { searchParams: Promise<{ id?: string | string[] }> }) {
  const { id } = await searchParams;
  const ids = [...new Set([id ?? []].flat())].filter(isUuid).slice(0, MAX_ORDER_ITEMS);
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/login?redirect=${encodeURIComponent(`/dashboard/backlinks/order?${ids.map((i) => `id=${i}`).join("&")}`)}`);

  const [found, cents] = await Promise.all([ids.length ? marketByIds(ids) : [], balance(user.id)]);
  const own = found.filter((l) => l.owner_id === user.id).length;
  // The seller's account id stays on the server.
  const listings = found.filter((l) => l.owner_id !== user.id).map(({ owner_id: _o, verified_scope: _s, ...l }): MarketRow => l);

  return (
    <div className="mx-auto max-w-4xl">
      <Link href="/backlinks" className="text-sm text-[var(--color-muted)]">← Marketplace</Link>
      <h1 className="mt-3 text-3xl font-extrabold">Order placements</h1>
      {own > 0 && <p className="mt-2 text-sm text-[var(--color-warn)]">{own} of your own listing{own === 1 ? " was" : "s were"} left out.</p>}
      {found.length < ids.length && <p className="mt-2 text-sm text-[var(--color-warn)]">{ids.length - found.length} of those sites are no longer for sale.</p>}
      {listings.length ? <OrderForm listings={listings} balanceCents={cents} /> : (
        <p className="card mt-6 p-6 text-[var(--color-muted)]">No sites picked. <Link href="/backlinks" className="underline">Tick some on the marketplace</Link> first.</p>
      )}
    </div>
  );
}
