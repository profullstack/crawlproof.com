import type { Metadata } from "next";
import Link from "next/link";
import { listedDomains } from "@/lib/rating/store";
import { RATING_ADVANCED_CREDITS, RATING_PERIOD_DAYS } from "@/lib/rating/core";
import { ListedTable } from "@/components/rating/listed-table";

export const metadata: Metadata = {
  title: "Domain rating directory",
  description: "Websites whose domain rating is tracked on CrawlProof, with their current rating and 30-day growth.",
  alternates: { canonical: "/rating/directory" },
};
export const revalidate = 600;

export default async function RatingDirectoryPage() {
  const rows = (await listedDomains().catch(() => [])).sort((a, b) => a.domain.localeCompare(b.domain));
  return (
    <main className="mx-auto max-w-4xl px-4 py-12 sm:px-6 sm:py-16">
      <p className="text-sm font-medium uppercase tracking-wider text-[var(--color-accent)]">
        <Link href="/rating">Domain rating</Link>
      </p>
      <h1 className="mt-2 text-3xl font-extrabold sm:text-4xl">Domain directory</h1>
      <p className="mt-3 max-w-2xl text-[var(--color-muted)]">
        Every website that chose to be listed, A to Z. A listing is a normal do-follow link from CrawlProof to your site.
      </p>
      <div className="mt-8">
        <ListedTable rows={rows} />
      </div>
      <div className="card mt-8 p-6">
        <h2 className="text-lg font-bold">Want your domain listed here?</h2>
        <p className="mt-2 text-[var(--color-muted)]">
          Track it, make it advanced ({RATING_ADVANCED_CREDITS} credit per domain per {RATING_PERIOD_DAYS} days, pay as you
          go) and switch on the public listing. It also enters the{" "}
          <Link href="/rating/leaderboard" className="underline">
            leaderboard
          </Link>
          .
        </p>
        <Link href="/signup?redirect=/dashboard/rating" className="btn btn-primary mt-4">
          List my domain
        </Link>
      </div>
    </main>
  );
}
