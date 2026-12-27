import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import {
  CPC_CREDITS,
  CPC_CENTS,
  MIN_PAYOUT_CENTS,
  MAX_DEPOSIT_MATCH_CENTS,
  creditsToPayoutCents,
  centsToDollars,
} from "@/lib/ads/pricing";
import {
  AD_FORMATS,
  DESIGN_FORMATS,
  PUBLISHER_FORMAT_IDS,
  TERMINAL_FORMAT_ID,
  TERMINAL_COLS_LABEL,
  FEED_FORMAT_ID,
  FEED_ITEM_LABEL,
  formatSpec,
} from "@/lib/ads/formats";
import { AD_TEST_VARIANT_CREDITS } from "@/lib/ads/pricing";
import { CREDIT_RACK_CENTS } from "@/lib/credits";

export const metadata = {
  title: "Ads — advertise on the network, or get paid to run it",
  description:
    "Paste a landing-page URL, get on-brand ad creative, and run built-in A/B tests. Or drop one tag on your site and earn crypto for clicks. Flat cost-per-click and no minimum spend.",
  alternates: { canonical: "/ads" },
  openGraph: {
    title: "CrawlProof Ads",
    description:
      "Advertise on the CrawlProof network with on-brand creative and built-in A/B testing, or monetize your site and earn crypto per click.",
    url: "/ads",
  },
};

/**
 * The public sales page for the ad network. Two audiences share it, because the
 * network is two-sided and the same person is often both: advertisers fund it,
 * publishers carry it.
 *
 * Every figure is imported from lib/ads/pricing rather than typed in, so the
 * page cannot quote a rate the biller has since moved off. The one number worth
 * being careful about is the publisher's: it is derived from
 * creditsToPayoutCents, the same function ad_charge_click() mirrors, so what a
 * publisher reads here is what actually accrues.
 */

export default async function AdsMarketingPage() {
  // Signed-in visitors want their campaigns, not the pitch. The dashboard is
  // the only place the two halves of the product are actionable.
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (user) redirect("/dashboard/ads");

  const perClickPayout = creditsToPayoutCents(CPC_CREDITS);
  const publisherFormats = PUBLISHER_FORMAT_IDS.map((id) => formatSpec(id));
  const terminal = AD_FORMATS.find((f) => f.id === TERMINAL_FORMAT_ID);
  const feed = AD_FORMATS.find((f) => f.id === FEED_FORMAT_ID);

  return (
    <main className="mx-auto max-w-5xl px-4 py-16 sm:px-6">
      <section className="text-center">
        <p className="mb-3 text-sm font-medium uppercase tracking-wider text-[var(--color-accent)]">
          CrawlProof Ads
        </p>
        <h1 className="text-4xl font-extrabold sm:text-5xl">
          Advertise on the network. Or get paid to run it.
        </h1>
        <p className="mx-auto mt-4 max-w-2xl text-lg text-[var(--color-muted)]">
          Give us a landing-page URL and the ads get designed for you. Set a daily budget and
          pay {centsToDollars(CPC_CENTS)} a click, nothing for the impressions. On the other
          side of it, put one tag on your own site and earn crypto every time somebody clicks.
        </p>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <Link href="/signup" className="btn btn-primary">
            Create an ad
          </Link>
          <Link href="/signup" className="btn">
            Monetize a site
          </Link>
        </div>
        <p className="mt-4 text-sm text-[var(--color-muted)]">
          No minimum spend, no monthly fee, no sales call. Your first deposit is matched in
          bonus ad credits, up to {centsToDollars(MAX_DEPOSIT_MATCH_CENTS)}. Built-in A/B testing
          lets you compare creative variants and keep the one that gets more clicks.
        </p>
      </section>

      {/* ── Advertisers ─────────────────────────────────────────────── */}

      <section className="mt-20">
        <h2 className="text-2xl font-bold">For advertisers</h2>
        <p className="mt-2 max-w-3xl text-[var(--color-muted)]">
          The reason small advertisers give up on display is not the money, it is the two
          afternoons in a design tool before a single impression is served. So that part is
          done for you.
        </p>
        <div className="mt-6 grid gap-4 sm:grid-cols-3">
          <Card
            title="A URL is the whole brief"
            body="Your landing page is read for its brand — colours, logo, the words you already use — and a full set of on-brand creatives comes back. Edit the copy, swap the palette, upload your own logo, or ship what you got."
          />
          <Card
            title="Every size at once"
            body={`${DESIGN_FORMATS.length} formats from one campaign: the standard display sizes, a borderless text link that reads as part of the page, an ASCII unit for terminals, and a syndication item for RSS and Atom feeds.`}
          />
          <Card
            title="A budget that actually stops"
            body="You set a daily cap. Delivery stops when the day's spend reaches it and picks up again tomorrow. There is no overage line and no way to spend a month's budget by lunchtime."
          />
        </div>

        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          <Card
            title="You set a budget. The bid sets itself."
            body="Placement is a bid-weighted lottery, not winner-takes-all, and the bid is automatic: a pacing controller raises it when a campaign is behind its daily budget and lowers it when ahead, capped by what the budget can cover. Every live campaign keeps serving, so a modest budget still gets delivery instead of silence, and the campaign page shows every bid it made beside the clicks it got."
          />
          <Card
            title="Clicks, counted conservatively"
            body="Bot traffic is not billed, and the same visitor clicking your campaign again inside six hours is not billed twice. When a click looks doubtful the visitor still gets through to your site; you just are not charged for it."
          />
          <Card
            title="A/B testing included"
            body={`Compare your current creative with up to four AI-generated alternatives using stable visitor assignments and variant-level click-through rates. Pick the winner in your campaign dashboard. Testing and reporting have no separate fee; each generated variant costs ${AD_TEST_VARIANT_CREDITS} credits ($${((AD_TEST_VARIANT_CREDITS * CREDIT_RACK_CENTS) / 100).toFixed(2)} at rack), and campaign clicks are billed as usual.`}
          />
        </div>
      </section>

      <section className="mt-12 rounded-xl border border-[var(--color-border)] bg-[var(--color-card)] p-8">
        <h2 className="text-2xl font-bold">What a click costs</h2>
        <div className="mt-6 grid gap-6 sm:grid-cols-2">
          <div>
            <div className="text-3xl font-extrabold">
              {centsToDollars(CPC_CENTS)}
              <span className="ml-2 text-base font-normal text-[var(--color-muted)]">
                per click ({CPC_CREDITS} credits)
              </span>
            </div>
            <p className="mt-3 text-sm text-[var(--color-muted)]">
              Flat cost-per-click at the rack rate, and impressions are free. Credits are the
              same ones scans, articles and lead runs spend, so there is no separate ad wallet
              to top up and nothing expires.
            </p>
          </div>
          <div>
            <div className="text-3xl font-extrabold">
              100%
              <span className="ml-2 text-base font-normal text-[var(--color-muted)]">
                first-deposit match
              </span>
            </div>
            <p className="mt-3 text-sm text-[var(--color-muted)]">
              Your first deposit is matched credit for credit in bonus ad credits, up to{" "}
              {centsToDollars(MAX_DEPOSIT_MATCH_CENTS)} of value. Buying a volume pack brings
              the real cost of a click down well below the rack rate.
            </p>
          </div>
        </div>
        <div className="mt-6 flex flex-wrap gap-3">
          <Link href="/signup" className="btn btn-primary">
            Start a campaign
          </Link>
          <Link href="/pricing" className="btn">
            Credit packs
          </Link>
        </div>
      </section>

      {/* ── Publishers ──────────────────────────────────────────────── */}

      <section className="mt-20">
        <h2 className="text-2xl font-bold">For publishers</h2>
        <p className="mt-2 max-w-3xl text-[var(--color-muted)]">
          The usual ad network wants a traffic threshold, a tax form and six weeks of review
          before it will talk to you. This one wants a site and a wallet address.
        </p>
        <div className="mt-6 grid gap-4 sm:grid-cols-3">
          <Card
            title="One tag"
            body="Add your site, copy the snippet, paste it where the ad should go. If the site is a repo you have connected, the tag can be installed for you as a pull request."
          />
          <Card
            title="Paid in crypto"
            body={`Earnings accrue per click and withdraw to a wallet you choose — USDC, USDT, BTC, ETH or SOL among others. Minimum withdrawal is ${centsToDollars(MIN_PAYOUT_CENTS)}, and every payout carries its transaction hash.`}
          />
          <Card
            title="No traffic minimum"
            body="A hobby project earns less than a busy one. It does not earn nothing, and it does not get turned away at signup for being small."
          />
        </div>

        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          <div className="card p-5">
            <h3 className="font-semibold">What a click pays</h3>
            <div className="mt-2 text-3xl font-extrabold">
              {centsToDollars(perClickPayout)}
              <span className="ml-2 text-base font-normal text-[var(--color-muted)]">
                per click, at the default bid
              </span>
            </div>
            <p className="mt-3 text-sm text-[var(--color-muted)]">
              Advertisers can bid above the default, and a higher-bidding campaign winning your
              slot pays you proportionally more. Impressions earn nothing on their own, which is
              the honest version: you are paid when the ad worked.
            </p>
          </div>
          <div className="card p-5">
            <h3 className="font-semibold">Counted on our side, not yours</h3>
            <p className="mt-3 text-sm text-[var(--color-muted)]">
              Impressions and clicks are metered server-side, so the number in your dashboard is
              the number that gets paid. Repeat loads of the same slot inside a short window
              collapse into one impression rather than inflating a figure nobody can bank.
            </p>
          </div>
        </div>
      </section>

      <section className="mt-12">
        <h3 className="text-lg font-semibold">Formats you can run</h3>
        <div className="mt-4 flex flex-wrap gap-2">
          {publisherFormats.map((f) => (
            <span
              key={f.id}
              className="rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] px-3 py-2 text-sm"
            >
              {f.label}{" "}
              <span className="font-mono text-xs text-[var(--color-muted)]">
                {f.w}×{f.h}
              </span>
            </span>
          ))}
          {terminal && (
            <span className="rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] px-3 py-2 text-sm">
              {terminal.label}{" "}
              <span className="font-mono text-xs text-[var(--color-muted)]">
                {TERMINAL_COLS_LABEL}
              </span>
            </span>
          )}
          {feed && (
            <span className="rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] px-3 py-2 text-sm">
              {feed.label}{" "}
              <span className="font-mono text-xs text-[var(--color-muted)]">{FEED_ITEM_LABEL}</span>
            </span>
          )}
        </div>

        {/*
          A format is easier to picture when you can see it, so each unit gets a
          to-scale mock-up rather than only a width and a height. These are
          static, drawn with the page's own theme tokens — deliberately not an
          ad <iframe srcdoc>, which would inherit this page's CSP, and with no
          network call. Real creative is generated on-brand from your landing
          page, so treat these as shape-and-placement, not final art.
        */}
        <h4 className="mt-8 text-sm font-semibold uppercase tracking-wider text-[var(--color-muted)]">
          What they look like
        </h4>
        <p className="mt-1 max-w-3xl text-xs text-[var(--color-muted)]">
          Illustrative mock-ups at each unit&apos;s real proportions. Your own
          creative is generated on-brand from the landing page you give us.
        </p>

        <div className="mt-4 flex flex-wrap items-end gap-5">
          {DISPLAY_SAMPLE_IDS.map((id) => {
            const f = formatSpec(id);
            return (
              <figure key={f.id} className="flex flex-col gap-1">
                <div
                  className="flex max-w-full overflow-hidden rounded border border-[var(--color-border)] bg-[var(--color-card)]"
                  style={{ width: f.w, aspectRatio: `${f.w} / ${f.h}` }}
                >
                  <SampleCreative variant={f.h >= 200 ? "tall" : f.h <= 60 ? "compact" : "wide"} />
                </div>
                <figcaption className="font-mono text-[11px] text-[var(--color-muted)]">
                  {f.label} · {f.w}×{f.h}
                </figcaption>
              </figure>
            );
          })}
        </div>

        <div className="mt-6 grid gap-5 md:grid-cols-2">
          <figure className="flex flex-col gap-1">
            <div className="rounded border border-dashed border-[var(--color-border)] bg-[var(--color-card)] p-3 text-sm leading-relaxed">
              …and if the AI answers never mention you, that is a fixable problem —{" "}
              <span className="text-[var(--color-accent)] underline">
                run a free CrawlProof AEO audit
              </span>{" "}
              — so the sentence reads as part of the page it sits in.
            </div>
            <figcaption className="font-mono text-[11px] text-[var(--color-muted)]">
              Text Link · native, borderless
            </figcaption>
          </figure>

          <figure className="flex flex-col gap-1">
            <div className="rounded border border-[var(--color-border)] bg-[var(--color-card)] p-4">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-[var(--color-muted)]">
                Sponsored
              </p>
              <p className="mt-1 font-semibold">Is ChatGPT citing your site?</p>
              <p className="mt-1 text-sm text-[var(--color-muted)]">
                CrawlProof runs AEO audits across every major AI engine, shows you
                where you are invisible, and tells you what to fix.
              </p>
              <span className="mt-2 inline-block text-sm text-[var(--color-accent)] underline">
                Read more →
              </span>
            </div>
            <figcaption className="font-mono text-[11px] text-[var(--color-muted)]">
              Feed (RSS/Atom/JSON) · one sponsored item
            </figcaption>
          </figure>
        </div>

        <figure className="mt-5 flex flex-col gap-1">
          <pre className="overflow-x-auto rounded border border-[var(--color-border)] bg-black p-3 font-mono text-[11px] leading-snug text-green-400">
{`┌────────────────────────────────────────────────────────────┐
│  CrawlProof — AEO audits across every AI engine              │
│  Is ChatGPT citing you? Find out, free:                      │
│  https://crawlproof.com/?r=ad                                │
└────────────────────────────────────────────────────────────┘`}
          </pre>
          <figcaption className="font-mono text-[11px] text-[var(--color-muted)]">
            Terminal (ASCII) · curl into a shell, MOTD or BBS
          </figcaption>
        </figure>

        <p className="mt-4 max-w-3xl text-sm text-[var(--color-muted)]">
          The terminal unit is the odd one out and the point of it is that nobody else sells it:
          a plain-text ASCII box you can <span className="font-mono">curl</span>{" "}
          into an SSH login banner, a shell MOTD, a BBS screen or a CLI tool&apos;s output. It is fetched
          over HTTP rather than embedded, so it works in places a browser never reaches.
        </p>
        <p className="mt-3 max-w-3xl text-sm text-[var(--color-muted)]">
          The feed unit is the other one. Ask{" "}
          <span className="font-mono">/api/ads/feed</span> for an RSS{" "}
          <span className="font-mono">&lt;item&gt;</span>, an Atom{" "}
          <span className="font-mono">&lt;entry&gt;</span>, a JSON Feed item, or a bare
          HTML, Markdown or plain-text body, and splice it into a feed you already publish —
          typically one sponsored item every ten posts. There are copy-and-paste
          recipes for Node, Next.js, Hugo, Eleventy, Jekyll, Astro, WordPress, PHP, Python,
          Django, Ruby, Go and Cloudflare Workers. Your subscribers see it in the reader they
          already use, and nothing on your site has to load a script.
        </p>
      </section>

      {/* ── Both sides ──────────────────────────────────────────────── */}

      <section className="mt-20 rounded-xl border border-[var(--color-border)] bg-[var(--color-card)] p-8">
        <h2 className="text-2xl font-bold">Run both sides</h2>
        <p className="mt-2 max-w-3xl text-[var(--color-muted)]">
          Most people here are both: they have something to promote and a site that could be
          carrying ads for somebody else. Both live under the same account and the same credit
          balance, so what you earn as a publisher can fund what you spend as an advertiser
          without a payout ever leaving the system.
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <Link href="/signup" className="btn btn-primary">
            Get started free
          </Link>
          <Link href="/login" className="btn">
            Sign in
          </Link>
        </div>
      </section>

      <p className="mt-10 text-center text-xs text-[var(--color-muted)]">
        Advertisers are responsible for what they promote, and publishers for what they run.
        Campaigns are reviewed and either side can be removed from the network for abuse.
      </p>
    </main>
  );
}

function Card({ title, body }: { title: string; body: string }) {
  return (
    <div className="card p-5">
      <h3 className="font-semibold">{title}</h3>
      <p className="mt-2 text-sm text-[var(--color-muted)]">{body}</p>
    </div>
  );
}

// The three pixel-box display sizes, in the order they read best as a row:
// the tall rectangle, the wide leaderboard, then the mobile strip. Kept as a
// literal so the sample gallery never depends on which sizes are currently in
// PUBLISHER_FORMAT_IDS.
const DISPLAY_SAMPLE_IDS = ["banner_300x250", "banner_728x90", "banner_320x50"] as const;

// A fake-but-representative display creative, laid out for the unit's shape:
// stacked for the tall rectangle, a single tight row for the mobile strip,
// and headline-plus-CTA for the leaderboard in between.
function SampleCreative({ variant }: { variant: "tall" | "wide" | "compact" }) {
  const Mark = (
    <span className="shrink-0 rounded bg-[var(--color-accent)] px-1.5 py-0.5 text-[10px] font-bold text-white">
      CP
    </span>
  );
  const Cta = ({ label }: { label: string }) => (
    <span className="shrink-0 rounded bg-[var(--color-accent)] px-2 py-1 text-[10px] font-semibold text-white">
      {label}
    </span>
  );

  if (variant === "compact") {
    return (
      <div className="flex w-full items-center gap-2 px-2">
        {Mark}
        <span className="min-w-0 flex-1 truncate text-xs font-semibold">
          Ship faster with CrawlProof
        </span>
        <Cta label="Scan" />
      </div>
    );
  }

  if (variant === "tall") {
    return (
      <div className="flex w-full flex-col justify-between p-3 text-center">
        <div>
          {Mark}
          <p className="mt-2 text-sm font-bold leading-tight">Ship faster with CrawlProof</p>
          <p className="mt-1 text-[11px] text-[var(--color-muted)]">
            AEO audits across every AI engine.
          </p>
        </div>
        <span className="mt-2 self-center rounded bg-[var(--color-accent)] px-3 py-1.5 text-xs font-semibold text-white">
          Run a free scan
        </span>
      </div>
    );
  }

  return (
    <div className="flex w-full items-center gap-3 px-4">
      {Mark}
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-bold leading-tight">Ship faster with CrawlProof</p>
        <p className="truncate text-xs text-[var(--color-muted)]">
          AEO audits across every AI engine.
        </p>
      </div>
      <Cta label="Run a free scan" />
    </div>
  );
}
