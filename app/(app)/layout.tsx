import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { SiteFooter } from "@/components/site-footer";
import { trialStatus } from "@/lib/trial";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: profile } = await supabase
    .from("profiles")
    .select("display_name, email, credits_balance, trial_credits, trial_ends_at, is_admin")
    .eq("id", user.id)
    .maybeSingle();

  const trial = trialStatus(profile);

  return (
    <div>
      <header className="sticky top-0 z-20 border-b border-[var(--color-border)] bg-[var(--color-bg)]/85 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <Link
            href="/"
            className="flex shrink-0 items-center"
            aria-label="CrawlProof — Home"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/logo.svg"
              alt="CrawlProof"
              className="h-16 w-auto"
              width={181}
              height={64}
              style={{ height: 64, width: "auto" }}
            />
          </Link>
          <nav className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-[var(--color-muted)]">
            <Link href="/dashboard">Dashboard</Link>
            <Link href="/dashboard/monitoring">Monitoring</Link>
            <Link href="/dashboard/analytics">Analytics</Link>
            <Link href="/dashboard/surveys">Surveys</Link>
            <Link href="/dashboard/experiments">Experiments</Link>
            <Link href="/feedback">Feedback</Link>
            <Link href="/alerts">Alerts</Link>
            <Link href="/recent">Recent</Link>
            <Link href="/dashboard/projects/new">New</Link>
            <Link href="/dashboard/ads">Ads</Link>
            <Link href="/dashboard/intent">Buyer intent</Link>
            <Link href="/dashboard/rating">Domain rating</Link>
            <Link href="/dashboard/backlinks">Backlinks</Link>
            <Link href="/dashboard/promote">Promote</Link>
            <Link href="/dashboard/affiliate">Affiliate</Link>
            <Link href="/dashboard/invites">Invites</Link>
            <Link href="/dashboard/keys">Keys</Link>
            <Link href="/dashboard/fleet">Fleet</Link>
            <Link href="/dashboard/settings/integrations/github">GitHub</Link>
            <a href="/blog" target="_blank" rel="noreferrer">Blog ↗</a>
            {profile?.is_admin && <Link href="/dashboard/admin">Admin</Link>}
            <Link href="/dashboard/settings">Settings</Link>
            {trial.active && (
              <Link
                href="/products"
                className="badge badge-warn font-mono"
                title={`Free trial: every paid feature, no card. ${trial.creditsLeft} trial credits left, spent before your own.`}
              >
                Trial · {trial.daysLeft}d · {trial.creditsLeft} cr
              </Link>
            )}
            <Link
              href="/dashboard/settings/billing"
              className="badge badge-pass font-mono"
              title="Scan credits — click to buy more"
            >
              {profile?.credits_balance ?? 0} cr
            </Link>
            <form action="/auth/signout" method="POST">
              <button type="submit" className="hover:text-[var(--color-fg)]">
                Sign out
              </button>
            </form>
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10">{children}</main>
      <SiteFooter />
    </div>
  );
}
