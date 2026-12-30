"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ADDONS, ADDON_KEY, HOLD_DAYS, PLACEMENTS, PLACEMENT_KEY, PRICE_HELP, PRICE_LABEL, quote, usd, type Addon, type Placement } from "@/lib/backlinks/core";
import type { MarketRow } from "@/lib/backlinks/store";
import { api, msg } from "./api";

export function OrderForm({ listings, balanceCents }: { listings: MarketRow[]; balanceCents: number }) {
  const router = useRouter();
  const [items, setItems] = useState(() =>
    listings.map((l) => ({ l, placement: PLACEMENTS.find((p) => l[PLACEMENT_KEY[p]] !== null)! as Placement, addons: [] as Addon[] })),
  );
  const [form, setForm] = useState({ target_url: "", anchor: "", extra_target_url: "", extra_anchor: "", brief: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const priced = items.map((i) => ({ ...i, q: quote(i.l, i.placement, i.addons) }));
  const total = priced.reduce((s, i) => s + (i.q.ok ? i.q.price_cents : 0), 0);
  const extra = items.some((i) => i.addons.includes("extra_link"));
  const post = items.some((i) => i.placement === "post");
  const change = (id: string, patch: Partial<{ placement: Placement; addons: Addon[] }>) => setItems((all) => all.map((i) => (i.l.id === id ? { ...i, ...patch } : i)));
  const field = (k: keyof typeof form) => ({ value: form[k], onChange: (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value }) });

  async function submit(pay_with: "coinpay" | "balance") {
    setBusy(true);
    setError("");
    try {
      const r = await api<{ url: string }>("POST", "orders", {
        ...form, pay_with, expect_cents: total,
        items: items.map((i) => ({ listing_id: i.l.id, placement: i.placement, addons: i.addons })),
      });
      window.location.assign(r.url);
    } catch (e) {
      setError(msg(e));
      setBusy(false);
    }
  }

  if (!items.length) return <p className="card mt-6 p-6 text-[var(--color-muted)]">Nothing left in this order. <button className="underline" onClick={() => router.push("/backlinks")}>Browse sites</button></p>;

  return (
    <form className="mt-6 space-y-6" onSubmit={(e) => { e.preventDefault(); void submit("coinpay"); }}>
      <ul className="space-y-3">
        {priced.map(({ l, placement, addons, q }) => (
          <li key={l.id} className="card flex flex-wrap items-center gap-x-5 gap-y-3 p-4 text-sm">
            <div className="min-w-48 grow"><strong>{l.url.replace(/^https:\/\/|\/$/g, "")}</strong><span className="block text-xs text-[var(--color-muted)]">{l.rel} link, {l.turnaround_days} days</span></div>
            <label><span className="sr-only">Placement on {l.domain}</span>
              <select className="input" style={{ width: "auto" }} value={placement} onChange={(e) => change(l.id, { placement: e.target.value as Placement })}>
                {PLACEMENTS.filter((p) => l[PLACEMENT_KEY[p]] !== null).map((p) => <option key={p} value={p}>{PRICE_LABEL[PLACEMENT_KEY[p]]} {usd(l[PLACEMENT_KEY[p]]!)}</option>)}
              </select></label>
            {ADDONS.filter((a) => l[ADDON_KEY[a]] !== null).map((a) => (
              <label key={a} className="flex items-center gap-2" title={PRICE_HELP[ADDON_KEY[a]]}>
                <input type="checkbox" checked={addons.includes(a)} onChange={(e) => change(l.id, { addons: e.target.checked ? [...addons, a] : addons.filter((x) => x !== a) })} />
                {PRICE_LABEL[ADDON_KEY[a]]} +{usd(l[ADDON_KEY[a]]!)}
              </label>
            ))}
            <strong className="ml-auto">{q.ok ? usd(q.price_cents) : ""}</strong>
            <button type="button" className="underline" aria-label={`Remove ${l.domain}`} onClick={() => setItems((all) => all.filter((i) => i.l.id !== l.id))}>Remove</button>
          </li>
        ))}
      </ul>

      <div className="card grid gap-4 p-5 sm:grid-cols-2">
        <label className="text-sm"><span className="mb-1 block font-semibold">Page to link to</span><input className="input" type="url" required placeholder="https://yoursite.com/page" {...field("target_url")} /></label>
        <label className="text-sm"><span className="mb-1 block font-semibold">Anchor text</span><input className="input" required maxLength={120} {...field("anchor")} /></label>
        {extra && <>
          <label className="text-sm"><span className="mb-1 block font-semibold">Second link</span><input className="input" type="url" required {...field("extra_target_url")} /></label>
          <label className="text-sm"><span className="mb-1 block font-semibold">Second anchor text</span><input className="input" required maxLength={120} {...field("extra_anchor")} /></label>
        </>}
        <label className="text-sm sm:col-span-2"><span className="mb-1 block font-semibold">{post ? "Your article, or a link to it" : "Notes for the seller (optional)"}</span>
          <textarea className="input" rows={post ? 10 : 4} required={post} maxLength={20000} {...field("brief")} /></label>
      </div>

      {error && <p role="alert" className="card p-3 text-sm text-[var(--color-fail)]">{error}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <strong className="text-xl">Total {usd(total)}</strong>
        <button className="btn btn-primary" disabled={busy}>{busy ? "Opening checkout…" : "Pay with CoinPay"}</button>
        {balanceCents >= total && <button type="button" className="btn" disabled={busy} onClick={(e) => { if (e.currentTarget.form!.reportValidity()) void submit("balance"); }}>Pay from balance ({usd(balanceCents)})</button>}
      </div>
      <p className="text-sm text-[var(--color-muted)]">Held until each link is live, then {HOLD_DAYS} more days. Anything not delivered is refunded in full to your balance.</p>
    </form>
  );
}
