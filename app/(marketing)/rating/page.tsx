import type { Metadata } from "next";
import Link from "next/link";
import { env } from "@/lib/env";
import { CREDIT_PACKS, perCreditLabel } from "@/lib/credits";
import { TRIAL_CREDITS, TRIAL_DAYS } from "@/lib/trial";
import {
  AHREFS_ATTRIBUTION,
  AHREFS_URL,
  RATING_ADVANCED_CREDITS,
  RATING_ANON_DAILY_CHECKS,
  RATING_FREE_DOMAINS,
  RATING_PERIOD_DAYS,
} from "@/lib/rating/core";
import { leaderboard } from "@/lib/rating/store";
import { RatingCheck } from "@/components/rating/rating-check";
import { ListedTable } from "@/components/rating/listed-table";

export const metadata: Metadata = {
  title: "Domain rating tracker",
  description: `Check any domain's rating free, then track it daily with change alerts, goals and a weekly recap. ${RATING_FREE_DOMAINS} domains free; more are ${RATING_ADVANCED_CREDITS} credit per domain per ${RATING_PERIOD_DAYS} days, pay as you go.`,
  alternates: { canonical: "/rating" },
  openGraph: {
    title: "Domain rating tracker · CrawlProof",
    description: "Check any domain's rating free and track it every day. Pay as you go, no subscription.",
    url: "/rating",
  },
};
export const revalidate = 600;

export default async function RatingPage() {
  const hasDr = Boolean(env.ahrefsApiKey);
  const top = await leaderboard(10).catch(() => []);
  const cheapest = CREDIT_PACKS[CREDIT_PACKS.length - 1]!;
  const dearest = CREDIT_PACKS[0]!;

  return (
    <main className="mx-auto max-w-4xl px-4 py-12 sm:px-6 sm:py-16">
      <p className="text-sm font-medium uppercase tracking-wider text-[var(--color-accent)]">Domain rating tracker</p>
      <h1 className="mt-2 text-balance text-3xl font-extrabold sm:text-5xl">Monitor your domain rating</h1>
      <p className="mt-4 max-w-2xl text-lg text-[var(--color-muted)]">
        Check any domain now, free and without an account. Then track every site you run in one dashboard: updated
        daily, an email when the rating moves, a goal to aim at and a recap every week.
      </p>

      <div className="mt-8">
        <RatingCheck />
        <p className="mt-2 text-xs text-[var(--color-muted)]">
          {RATING_ANON_DAILY_CHECKS} free checks a day without an account. We never crawl the domain you enter; we look it
          up in public indexes.
        </p>
      </div>

      <section className="mt-14 grid gap-4 sm:grid-cols-3">
        {[
          ["Track progress over time", "One reading a day per domain, kept forever, on a chart with your goal line."],
          ["All your sites in one dashboard", "Rating, 7-day and 30-day change, Tranco traffic rank and trend, side by side."],
          ["Know when it moves", "An email the day a rating changes, with milestones, plus a weekly recap."],
        ].map(([h, b]) => (
          <div key={h} className="card p-5">
            <h2 className="font-bold">{h}</h2>
            <p className="mt-2 text-sm text-[var(--color-muted)]">{b}</p>
          </div>
        ))}
      </section>

      <section className="mt-14" id="pricing">
        <h2 className="text-2xl font-extrabold">Pay as you go. No subscription.</h2>
        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          <div className="card p-6">
            <h3 className="text-lg font-bold">Basic tracking</h3>
            <p className="mt-1 text-3xl font-extrabold">Free</p>
            <ul className="mt-4 space-y-2 text-sm text-[var(--color-muted)]">
              <li>Up to {RATING_FREE_DOMAINS} domains</li>
              <li>Rating updated once a day</li>
              <li>Update on demand, free (hourly at most)</li>
              <li>Email when the rating changes</li>
              <li>Weekly recap email</li>
              <li>Goals and progress</li>
            </ul>
            <Link href="/signup?redirect=/dashboard/rating" className="btn btn-primary mt-6">
              Sign up, it is free
            </Link>
          </div>
          <div className="card p-6">
            <h3 className="text-lg font-bold">Advanced tracking</h3>
            <p className="mt-1 text-3xl font-extrabold">
              {RATING_ADVANCED_CREDITS} credit{" "}
              <span className="text-base font-normal text-[var(--color-muted)]">
                per domain per {RATING_PERIOD_DAYS} days
              </span>
            </p>
            <ul className="mt-4 space-y-2 text-sm text-[var(--color-muted)]">
              <li>Everything in Basic, for as many domains as you like</li>
              <li>The links we found to your site: Wikipedia articles, Hacker News stories, GitHub repositories</li>
              <li>Milestones when you pass 10, 20, 30 and up</li>
              <li>Enter the leaderboard and the domain directory</li>
              <li>A do-follow link from CrawlProof to each listed domain</li>
            </ul>
            <p className="mt-4 text-xs text-[var(--color-muted)]">
              A credit is {perCreditLabel(cheapest)} to {perCreditLabel(dearest)} depending on the pack, from your normal
              CrawlProof balance. New accounts get a {TRIAL_DAYS}-day trial pool of {TRIAL_CREDITS} credits, no card.
              When a period ends, one credit renews it; with no credits the domain drops back to Basic.
              Nothing is ever owed.
            </p>
            <Link href="/pricing" className="btn mt-4">
              Credit packs
            </Link>
          </div>
        </div>
      </section>

      <section className="mt-14">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 className="text-2xl font-extrabold">Top websites by rating growth</h2>
          <div className="flex gap-4 text-sm">
            <Link href="/rating/leaderboard" className="underline">
              Full leaderboard
            </Link>
            <Link href="/rating/directory" className="underline">
              Directory
            </Link>
          </div>
        </div>
        <div className="mt-4">
          <ListedTable rows={top} ranked />
        </div>
      </section>

      <section className="mt-14" id="how">
        <h2 className="text-2xl font-extrabold">How the rating is worked out</h2>
        <div className="mt-4 space-y-4 text-[var(--color-muted)]">
          {hasDr && (
            <p>
              The headline number is{" "}
              <a href={AHREFS_URL} target="_blank" rel="noreferrer" className="underline">
                {AHREFS_ATTRIBUTION}
              </a>
              : the strength of a site&apos;s backlink profile on a 100-point logarithmic scale, read from Ahrefs&apos; public
              endpoint once a day.
            </p>
          )}
          <p>
            {hasDr ? "Beside it we show" : "The number is"} the <strong className="text-[var(--color-fg)]">CrawlProof open rating</strong>, out of 100, built
            only from open data you can check yourself:
          </p>
          <ul className="list-disc space-y-1 pl-6">
            <li>
              <a href="https://tranco-list.eu/" target="_blank" rel="noreferrer" className="underline">
                Tranco
              </a>{" "}
              rank, a daily research ranking of the top million sites by traffic. Ranked sites score 100 minus 10 times
              log10 of the rank: 100 at rank 1, 70 at rank 1,000, 40 at rank 1,000,000.
            </li>
            <li>
              Link evidence: 9 × log10(1 + Wikipedia articles linking to you) + 7 × log10(1 + Hacker News stories on your
              domain) + 5 × log10(1 + GitHub repositories naming it).
            </li>
            <li>A ranked site adds a quarter of its link evidence, up to 15 points. A site outside the top million scores its link evidence alone, capped at 39.</li>
          </ul>
          <p>
            It is not {hasDr ? "the same thing as Domain Rating" : "Ahrefs Domain Rating or Moz Domain Authority, and it will not match them"}: it
            does not see every backlink on the web. It is a consistent, daily, reproducible number that moves when your
            traffic rank or your presence on those three sources moves.
          </p>
        </div>
      </section>

      <section className="mt-14 card p-6">
        <h2 className="text-lg font-bold">For scripts and agents</h2>
        <p className="mt-2 text-sm text-[var(--color-muted)]">
          REST: <code>GET /api/rating/v1/check?domain=example.com</code> needs no key. Tracking lives under{" "}
          <code>/api/rating/v1/domains</code> with an API token. CLI: <code>crawlproof rating check example.com</code>.
          MCP: <code>check_domain_rating</code>, <code>track_rating_domain</code> and four more on the CrawlProof server.
        </p>
      </section>
    </main>
  );
}
