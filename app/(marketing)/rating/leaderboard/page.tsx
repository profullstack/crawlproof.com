import type { Metadata } from "next";
import Link from "next/link";
import { leaderboard } from "@/lib/rating/store";
import { ListedTable } from "@/components/rating/listed-table";

export const metadata: Metadata = {
  title: "Domain rating leaderboard",
  description: "The websites whose domain rating grew the most in the last 30 days, tracked on CrawlProof.",
  alternates: { canonical: "/rating/leaderboard" },
};
export const revalidate = 600;

export default async function RatingLeaderboardPage() {
  const rows = await leaderboard(50).catch(() => []);
  return (
    <main className="mx-auto max-w-4xl px-4 py-12 sm:px-6 sm:py-16">
      <p className="text-sm font-medium uppercase tracking-wider text-[var(--color-accent)]">
        <Link href="/rating">Domain rating</Link>
      </p>
      <h1 className="mt-2 text-3xl font-extrabold sm:text-4xl">Top websites by rating growth</h1>
      <p className="mt-3 max-w-2xl text-[var(--color-muted)]">
        Ranked by how much the rating grew in the last 30 days, not by how high it is, so a new site that is earning links
        can lead. Refreshed as domains are re-measured each day.
      </p>
      <div className="mt-8">
        <ListedTable rows={rows} ranked />
      </div>
      <div className="mt-8 flex flex-wrap gap-3">
        <Link href="/signup?redirect=/dashboard/rating" className="btn btn-primary">
          Track your domain and enter
        </Link>
        <Link href="/rating/directory" className="btn">
          Browse the directory
        </Link>
      </div>
    </main>
  );
}
