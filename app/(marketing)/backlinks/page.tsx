import Link from "next/link";
import { FEE_RATE, HOLD_DAYS, MAX_PASTE_ROWS, PRICE_HELP, PRICE_LABEL, usd } from "@/lib/backlinks/core";
import { searchMarket } from "@/lib/backlinks/store";
import { AHREFS_ATTRIBUTION, AHREFS_URL } from "@/lib/rating/core";
import { Pager } from "@/components/backlinks/pager";

export const dynamic = "force-dynamic";
export const metadata = {
  title: "Backlink marketplace: buy and sell links and blog posts",
  description: "Buy links and blog posts on verified sites, held until the link is live. Or paste your list of domains, set prices in bulk and sell placements.",
  alternates: { canonical: "/backlinks" },
  openGraph: { title: "CrawlProof backlink marketplace", description: "Verified sites, prices up front, payment held until your link is live.", url: "/backlinks" },
};

const KEYS = ["q", "offer", "rel", "max", "min_rating", "sort"] as const;

export default async function BacklinksPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const params = Object.fromEntries(KEYS.map((k) => [k, one(k)])) as Record<(typeof KEYS)[number], string>;
  const filtered = KEYS.some((k) => k !== "sort" && params[k]);
  const result = await searchMarket({ ...params, page: one("page") }).catch(() => null);

  return (
    <main className="mx-auto max-w-6xl px-4 py-12 sm:px-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-4xl font-extrabold">Backlink marketplace</h1>
          <p className="mt-2 max-w-2xl text-lg text-[var(--color-muted)]">
            Links and blog posts on sites whose owners have proved they run them. Your payment is held until we see your link live, and for {HOLD_DAYS} days after.
          </p>
        </div>
        <Link href="/dashboard/backlinks" className="btn">Sell on your sites</Link>
      </div>

      <form className="card mt-8 grid gap-3 p-4 sm:grid-cols-3 lg:grid-cols-7" action="/backlinks">
        <label className="text-sm sm:col-span-3 lg:col-span-2"><span className="mb-1 block font-semibold">Site or niche</span><input name="q" defaultValue={params.q} className="input" placeholder="e.g. saas" /></label>
        <label className="text-sm"><span className="mb-1 block font-semibold">Offer</span>
          <select name="offer" defaultValue={params.offer} className="input"><option value="">Any</option><option value="link">Link</option><option value="post">Blog post</option><option value="written">Written post</option></select></label>
        <label className="text-sm"><span className="mb-1 block font-semibold">Link type</span>
          <select name="rel" defaultValue={params.rel} className="input"><option value="">Any</option><option>sponsored</option><option>nofollow</option><option>dofollow</option></select></label>
        <label className="text-sm"><span className="mb-1 block font-semibold">Max price ($)</span><input name="max" type="number" min={1} defaultValue={params.max} className="input" /></label>
        <label className="text-sm"><span className="mb-1 block font-semibold">Min rating</span><input name="min_rating" type="number" min={0} max={100} defaultValue={params.min_rating} className="input" /></label>
        <label className="text-sm"><span className="mb-1 block font-semibold">Sort</span>
          <select name="sort" defaultValue={params.sort} className="input"><option value="rating">Rating</option><option value="price">Price</option><option value="new">Newest</option></select></label>
        <div className="flex gap-2 sm:col-span-3 lg:col-span-7"><button className="btn btn-primary">Search</button>{filtered && <Link href="/backlinks" className="btn">Clear</Link>}</div>
      </form>

      {!result ? (
        <p role="alert" className="card mt-6 p-6 text-[var(--color-fail)]">The marketplace could not be loaded. Reload to try again.</p>
      ) : result.listings.length === 0 ? (
        <div className="card mt-6 p-8 text-center">
          <p className="text-[var(--color-muted)]">{filtered ? "No sites match. Loosen a filter." : "No sites are on sale yet. Yours could be the first."}</p>
          {!filtered && <Link href="/dashboard/backlinks" className="btn btn-primary mt-4">List your sites</Link>}
        </div>
      ) : (
        // A plain GET form: tick sites, continue to the order page.
        <form action="/dashboard/backlinks/order" className="mt-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-[var(--color-muted)]">{result.total.toLocaleString("en-US")} site{result.total === 1 ? "" : "s"}. Tick as many as you like and pay once.</p>
            <button className="btn btn-primary">Order ticked sites</button>
          </div>
          <div className="card mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-[var(--color-muted)]">
                <tr><th className="p-3"><span className="sr-only">Select</span></th><th className="p-3">Site</th><th className="p-3">Rating</th>
                  <th className="p-3">{PRICE_LABEL.link_cents}</th><th className="p-3">{PRICE_LABEL.post_cents}</th><th className="p-3">{PRICE_LABEL.written_cents}</th><th className="p-3">Add-ons</th><th className="p-3">Link type</th></tr>
              </thead>
              <tbody>
                {result.listings.map((l) => (
                  <tr key={l.id} className="border-t border-[var(--color-border)]">
                    <td className="p-3"><input type="checkbox" name="id" value={l.id} aria-label={`Select ${l.domain}`} /></td>
                    <td className="max-w-72 p-3">
                      <a href={l.url} target="_blank" rel="noreferrer nofollow" className="block truncate font-semibold hover:underline">{l.url.replace(/^https:\/\/|\/$/g, "")}</a>
                      <span className="text-xs text-[var(--color-muted)]">{[l.niche, `${l.turnaround_days}-day turnaround`, l.in_network ? "in the link exchange" : null].filter(Boolean).join(" · ")}</span>
                      {l.notes && <span className="block truncate text-xs text-[var(--color-muted)]" title={l.notes}>{l.notes}</span>}
                    </td>
                    <td className="p-3">{l.rating === null ? "Pending" : <><strong>{Number(l.rating)}</strong> <span className="text-xs text-[var(--color-muted)]">{l.dr === null ? "open" : "DR"}</span></>}</td>
                    {(["link_cents", "post_cents", "written_cents"] as const).map((k) => <td key={k} className="p-3">{l[k] === null ? <span className="text-[var(--color-muted)]">no</span> : usd(l[k]!)}</td>)}
                    <td className="p-3 text-xs">{(["extra_link_cents", "social_cents"] as const).filter((k) => l[k] !== null).map((k) => <span key={k} className="block whitespace-nowrap">{PRICE_LABEL[k]} {usd(l[k]!)}</span>)}</td>
                    <td className="p-3">{l.rel}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </form>
      )}
      {result && <Pager page={result.page} total={result.total} size={result.page_size} path="/backlinks" params={params} />}
      {result?.listings.some((l) => l.dr !== null) && <p className="mt-2 text-xs text-[var(--color-muted)]"><a href={AHREFS_URL} className="underline" rel="noreferrer" target="_blank">{AHREFS_ATTRIBUTION}</a></p>}

      <section className="mt-14 grid gap-6 lg:grid-cols-2">
        <div className="card p-6">
          <h2 className="text-xl font-bold">Buying</h2>
          <dl className="mt-3 space-y-2 text-sm">
            {(["link_cents", "post_cents", "written_cents", "extra_link_cents", "social_cents"] as const).map((k) => <div key={k}><dt className="inline font-semibold">{PRICE_LABEL[k]}: </dt><dd className="inline text-[var(--color-muted)]">{PRICE_HELP[k]}.</dd></div>)}
          </dl>
          <p className="mt-3 text-sm text-[var(--color-muted)]">Pay with any coin or PayPal. If a site declines, misses its deadline or takes the link down during the hold, the full price goes back to your balance to spend or withdraw.</p>
        </div>
        <div className="card p-6">
          <h2 className="text-xl font-bold">Selling</h2>
          <p className="mt-3 text-sm text-[var(--color-muted)]">
            Paste up to {MAX_PASTE_ROWS.toLocaleString("en-US")} domains at once, set prices for all of them, and change them in bulk later. Listing is free. You keep {Math.round((1 - FEE_RATE) * 100)}% of each order and withdraw to your CoinPay wallet.
          </p>
          <p className="mt-3 text-sm text-[var(--color-muted)]">
            Listings start as <code>rel=&quot;sponsored&quot;</code>, which is what Google asks for on paid links. Selling dofollow links is your call and can cost a site its rankings.
          </p>
          <Link href="/dashboard/backlinks" className="btn btn-primary mt-4">List your sites</Link>
        </div>
      </section>
    </main>
  );
}
