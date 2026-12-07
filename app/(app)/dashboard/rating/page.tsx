import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getPrefs, getTrack, listTracks, RatingError } from "@/lib/rating/store";
import {
  AHREFS_ATTRIBUTION,
  AHREFS_URL,
  RATING_ADVANCED_CREDITS,
  RATING_FREE_DOMAINS,
  RATING_PERIOD_DAYS,
  fmtDelta,
  normaliseDomain,
  sourceLabel,
} from "@/lib/rating/core";
import { spendableCredits, trialStatus } from "@/lib/trial";
import { RankChart, RatingChart } from "@/components/rating/rating-chart";
import {
  addDomainAction,
  refreshDomainAction,
  removeDomainAction,
  setRecapAction,
  updateDomainAction,
} from "@/app/actions/rating";

export const metadata = { title: "Domain rating" };
export const dynamic = "force-dynamic";

type SP = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (typeof v === "string" && v ? v : null);

function Delta({ d }: { d: number | null }) {
  if (d === null) return <span className="text-[var(--color-muted)]">n/a</span>;
  const cls = d > 0 ? "text-[var(--color-pass)]" : d < 0 ? "text-[var(--color-fail)]" : "text-[var(--color-muted)]";
  return <span className={cls}>{fmtDelta(d)}</span>;
}

const EVIDENCE_LABELS = { wikipedia: "Wikipedia articles", hackernews: "Hacker News stories", github: "GitHub repositories" } as const;

export default async function RatingDashboard({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login?redirect=/dashboard/rating");
  const { data: profile } = await supabase
    .from("profiles")
    .select("trial_credits, trial_ends_at, credits_balance")
    .eq("id", user.id)
    .maybeSingle();
  const trial = trialStatus(profile);
  const credits = spendableCredits(profile);

  const [tracks, prefs] = await Promise.all([listTracks(user.id), getPrefs(user.id)]);
  const selectedDomain = normaliseDomain(one(sp.domain));
  const selected = selectedDomain && tracks.some((t) => t.domain === selectedDomain)
    ? await getTrack(user.id, selectedDomain).catch((e) => {
        if (e instanceof RatingError) return null;
        throw e;
      })
    : null;
  const notice = one(sp.notice);
  const error = one(sp.error);
  const prefill = normaliseDomain(one(sp.add)) ?? "";
  const basicUsed = tracks.filter((t) => t.tier === "basic" && t.active).length;
  const freeLeft = Math.max(0, RATING_FREE_DOMAINS - basicUsed);
  const anyAhrefs = tracks.some((t) => t.source === "ahrefs");

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-extrabold">Domain rating</h1>
          <p className="mt-1 max-w-2xl text-[var(--color-muted)]">
            Track the rating of every site you run in one place. Updated daily, with an email when it moves and a recap
            every week. {RATING_FREE_DOMAINS} domains free; more domains and advanced tracking are {RATING_ADVANCED_CREDITS}{" "}
            credit per domain per {RATING_PERIOD_DAYS} days, pay as you go.
          </p>
        </div>
        <span className="badge" title="Trial credits are spent before your own">
          {trial.active ? `Free trial: ${trial.daysLeft} days · ` : ""}
          {credits} credits
        </span>
      </div>

      {notice && <p className="card mt-6 p-3 text-sm text-[var(--color-pass)]">{notice}</p>}
      {error && (
        <p className="card mt-6 p-3 text-sm text-[var(--color-fail)]">
          {error}{" "}
          {error.includes("/pricing") && (
            <Link href="/pricing" className="underline">
              Buy credits
            </Link>
          )}
        </p>
      )}

      <form action={addDomainAction} className="card mt-6 flex flex-wrap items-end gap-3 p-4">
        <label className="grow text-sm">
          <span className="mb-1 block font-semibold">Add a domain</span>
          <input name="domain" required defaultValue={prefill} placeholder="example.com" className="input w-full" autoComplete="off" />
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="advanced" /> Advanced ({RATING_ADVANCED_CREDITS} credit / {RATING_PERIOD_DAYS} days)
        </label>
        <button className="btn btn-primary">Track it</button>
        <p className="basis-full text-xs text-[var(--color-muted)]">
          {freeLeft > 0
            ? `${freeLeft} of ${RATING_FREE_DOMAINS} free slots left.`
            : `All ${RATING_FREE_DOMAINS} free slots are in use, so the next domain is advanced (${RATING_ADVANCED_CREDITS} credit per ${RATING_PERIOD_DAYS} days).`}{" "}
          Advanced adds the links we found to your site, milestones, and a do-follow listing on the public{" "}
          <Link href="/rating/leaderboard" className="underline">
            leaderboard
          </Link>{" "}
          and{" "}
          <Link href="/rating/directory" className="underline">
            directory
          </Link>
          .
        </p>
      </form>

      {tracks.length === 0 ? (
        <p className="card mt-6 p-6 text-[var(--color-muted)]">No domains yet. Add your first one above; the first reading takes a few seconds.</p>
      ) : (
        <div className="card mt-6 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase tracking-wider text-[var(--color-muted)]">
              <tr>
                <th className="p-3">Domain</th>
                <th className="p-3">Rating</th>
                <th className="p-3">7 days</th>
                <th className="p-3">30 days</th>
                <th className="p-3">Trend</th>
                <th className="p-3">Tranco rank</th>
                <th className="p-3">Goal</th>
                <th className="p-3"></th>
              </tr>
            </thead>
            <tbody>
              {tracks.map((t) => (
                <tr key={t.id} className={`border-t border-[var(--color-border)] ${selected?.domain === t.domain ? "bg-[var(--color-surface-2,transparent)]" : ""}`}>
                  <td className="p-3">
                    <Link href={`/dashboard/rating?domain=${t.domain}`} className="font-semibold hover:underline">
                      {t.domain}
                    </Link>{" "}
                    {t.tier === "advanced" && <span className="badge badge-pass">advanced</span>}
                    {!t.active && <span className="badge badge-warn">paused</span>}
                  </td>
                  <td className="p-3">
                    <strong className="text-lg">{t.rating ?? "n/a"}</strong>{" "}
                    <span className="text-xs text-[var(--color-muted)]">{t.source ? sourceLabel(t.source) : ""}</span>
                  </td>
                  <td className="p-3"><Delta d={t.change_7d} /></td>
                  <td className="p-3"><Delta d={t.change_30d} /></td>
                  <td className="p-3"><RatingChart history={t.history} compact width={112} height={32} /></td>
                  <td className="p-3">{t.tranco_rank ?`#${t.tranco_rank.toLocaleString("en-US")}` : "not in top 1M"}</td>
                  <td className="p-3">{t.goal ? `${t.goal} (${t.goal_progress ?? 0}%)` : ""}</td>
                  <td className="p-3 text-right">
                    <form action={refreshDomainAction} className="inline">
                      <input type="hidden" name="domain" value={t.domain} />
                      <button className="btn" disabled={!t.active} title="Free. A domain updates at most once an hour.">
                        Update
                      </button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {anyAhrefs && (
        <p className="mt-2 text-xs text-[var(--color-muted)]">
          <a href={AHREFS_URL} target="_blank" rel="noreferrer" className="underline">
            {AHREFS_ATTRIBUTION}
          </a>
          . Open rating, Tranco rank and link counts are CrawlProof&apos;s own, from open data.
        </p>
      )}

      {selected && (
        <section className="card mt-8 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-xl font-bold">
              {selected.domain}{" "}
              <span className="text-[var(--color-muted)]">
                {selected.rating ?? "n/a"} {selected.source ? sourceLabel(selected.source) : ""}
              </span>
            </h2>
            <div className="flex flex-wrap gap-2">
              {selected.tier === "basic" ? (
                <form action={updateDomainAction}>
                  <input type="hidden" name="domain" value={selected.domain} />
                  <input type="hidden" name="tier" value="advanced" />
                  <button className="btn btn-primary">
                    Make advanced ({RATING_ADVANCED_CREDITS} credit / {RATING_PERIOD_DAYS} days)
                  </button>
                </form>
              ) : (
                <form action={updateDomainAction}>
                  <input type="hidden" name="domain" value={selected.domain} />
                  <input type="hidden" name="tier" value="basic" />
                  <button className="btn" title="Moves to a free slot if one is open. No refund for the current period.">
                    Back to basic
                  </button>
                </form>
              )}
              <form action={removeDomainAction}>
                <input type="hidden" name="domain" value={selected.domain} />
                <button className="btn">Stop tracking</button>
              </form>
            </div>
          </div>
          {selected.tier === "advanced" && selected.paid_until && (
            <p className="mt-1 text-xs text-[var(--color-muted)]">
              Advanced until {selected.paid_until.slice(0, 10)}, then {RATING_ADVANCED_CREDITS} credit renews it for {RATING_PERIOD_DAYS} more days. With no
              credits it drops back to basic; nothing is ever owed.
            </p>
          )}
          {!selected.active && (
            <p className="mt-2 text-sm text-[var(--color-warn)]">
              Paused: the advanced period ended with no credits and all free slots were in use. Make it advanced again or remove another domain.
            </p>
          )}

          <div className="mt-4">
            <RatingChart history={selected.history} goal={selected.goal} />
          </div>
          <div className="mt-4">
            <h3 className="mb-1 text-sm font-semibold">Tranco rank (top 1M sites by traffic, lower is better)</h3>
            {selected.history.some((s) => s.tranco_rank) ? (
              <RankChart history={selected.history} />
            ) : (
              <p className="text-sm text-[var(--color-muted)]">Not in the Tranco top 1M yet.</p>
            )}
          </div>

          <div className="mt-6 grid gap-4 sm:grid-cols-3">
            <form action={updateDomainAction} className="text-sm">
              <input type="hidden" name="domain" value={selected.domain} />
              <label className="mb-1 block font-semibold" htmlFor="goal">
                Goal
              </label>
              <div className="flex gap-2">
                <input id="goal" name="goal" type="number" min={1} max={100} defaultValue={selected.goal ?? ""} placeholder="e.g. 40" className="input w-24" />
                <button className="btn">Save</button>
              </div>
              {selected.goal_progress !== null && (
                <div className="mt-2 h-2 overflow-hidden rounded bg-[var(--color-border)]" role="progressbar" aria-valuenow={selected.goal_progress} aria-valuemin={0} aria-valuemax={100}>
                  <div className="h-full bg-[var(--color-accent)]" style={{ width: `${selected.goal_progress}%` }} />
                </div>
              )}
            </form>
            <form action={updateDomainAction} className="text-sm">
              <input type="hidden" name="domain" value={selected.domain} />
              <input type="hidden" name="notify" value={selected.notify ? "false" : "true"} />
              <span className="mb-1 block font-semibold">Change alerts</span>
              <button className="btn">{selected.notify ? "On: email me when it moves" : "Off: turn on"}</button>
            </form>
            <form action={updateDomainAction} className="text-sm">
              <input type="hidden" name="domain" value={selected.domain} />
              <input type="hidden" name="listed" value={selected.listed ? "false" : "true"} />
              <span className="mb-1 block font-semibold">Public listing</span>
              <button className="btn" disabled={selected.tier !== "advanced"} title={selected.tier !== "advanced" ? "Advanced domains only" : undefined}>
                {selected.listed ? "Listed: remove from leaderboard" : "List on leaderboard + directory"}
              </button>
            </form>
          </div>

          <h3 className="mt-6 text-sm font-semibold">Links we found to {selected.domain}</h3>
          {selected.evidence === null ? (
            <p className="mt-1 text-sm text-[var(--color-muted)]">
              {selected.wikipedia_links ?? 0} Wikipedia articles, {selected.hacker_news_stories ?? 0} Hacker News stories and{" "}
              {selected.github_repos ?? 0} GitHub repositories mention this domain. Make it advanced to see which ones.
            </p>
          ) : (
            <div className="mt-2 grid gap-4 sm:grid-cols-3">
              {(Object.keys(EVIDENCE_LABELS) as Array<keyof typeof EVIDENCE_LABELS>).map((k) => {
                const items = selected.evidence?.[k] ?? [];
                return (
                  <div key={k} className="text-sm">
                    <div className="font-semibold">{EVIDENCE_LABELS[k]}</div>
                    {items.length === 0 ? (
                      <p className="text-[var(--color-muted)]">None found.</p>
                    ) : (
                      <ul className="mt-1 space-y-1">
                        {items.map((e) => (
                          <li key={e.url} className="truncate">
                            <a href={e.url} target="_blank" rel="noreferrer nofollow" className="hover:underline">
                              {e.title}
                            </a>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      <form action={setRecapAction} className="mt-8 text-sm text-[var(--color-muted)]">
        <input type="hidden" name="weekly_recap" value={prefs.weekly_recap ? "false" : "true"} />
        Weekly recap email is {prefs.weekly_recap ? "on" : "off"}.{" "}
        <button className="underline">{prefs.weekly_recap ? "Turn off" : "Turn on"}</button>
      </form>
      <p className="mt-2 text-sm text-[var(--color-muted)]">
        Also on the API (<code>/api/rating/v1</code>), the CLI (<code>crawlproof rating</code>) and MCP.{" "}
        <Link href="/rating#how" className="underline">
          How the rating is worked out
        </Link>
        .
      </p>
    </div>
  );
}
