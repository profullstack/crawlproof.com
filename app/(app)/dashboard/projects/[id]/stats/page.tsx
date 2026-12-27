import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { ProjectShell } from "@/components/project-shell";
import { env } from "@/lib/env";
import { DEFAULT_PROJECT_ENGINES, type Engine } from "@/lib/credits";
import type { ProjectStatus } from "@/app/actions/projects";
import {
  TrackerAnalytics,
  type TrackerPanels,
} from "@/components/charts/tracker-analytics";
import { fetchPanels, PANEL_KEYS, resolveDays, rollupDays } from "@/lib/tracker/panels";
import { DEFAULT_TRACKER_RANGE, trackerRange } from "@/lib/tracker/ranges";
import { headlineTiles, whoOrDefault, whoToKind } from "@/lib/tracker/who";
import {
  VISITORS_CAPTION,
  fetchVisitorTotals,
  visitorsPartial,
} from "@/lib/tracker/visitors";
import { ENGAGED_CAPTION, engagedPartial } from "@/lib/tracker/engaged";
import { InstallSnippet } from "./install-snippet";
import { TrackerToggle } from "./tracker-toggle";
import { CareersToggle } from "./careers-toggle";
import { FeedbackToggle } from "./feedback-toggle";
import { WebmcpToggle } from "./webmcp-toggle";
import { ChatSettings } from "./chat-settings";
import { AutoInstall } from "./auto-install";
import { LiveVisitors } from "./live-visitors";
import { StatsSubnav } from "./stats-subnav";
import { WhoToggle } from "./who-toggle";
import { DeclaredCard } from "./declared-card";
import { serviceClient } from "@/lib/supabase/service";
import { declaredSummary } from "@/lib/tracker/actorStore";
import { DECLARED_DEFINITION } from "@/lib/tracker/actors";
import { getOrMintInstallationToken } from "@/lib/github/installations";
import { listInstallationRepos } from "@/lib/github/app";

type BoundRepo = {
  id: string;
  full_name: string;
  installation_id: number;
  default_branch: string | null;
  added_at: string;
};

export default async function ProjectStatsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ who?: string }>;
}) {
  const { id } = await params;
  // The page-wide Humans / Bots / All toggle. Lives in the URL so a link to
  // the page carries the reader's choice; junk falls back to humans, the
  // side the page leads with. See lib/tracker/who.ts.
  const who = whoOrDefault((await searchParams).who);
  const kind = whoToKind(who);
  const supabase = await createClient();
  const { data: project } = await supabase
    .from("projects")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (!project) notFound();

  // All stats are aggregated server-side (see the tracker_* RPCs). The page
  // used to fetch raw rollup rows and bucket them in JS, but PostgREST caps a
  // response at 1000 rows — busy projects blew past that and the newest-first
  // ordering silently dropped older history, so charts looked like tracking
  // "just started". Aggregating in Postgres returns at most (days) or (lim)
  // rows per call, so history is always complete.
  //
  // This renders every panel at the default range. Each card then owns its own
  // timeframe tabs and re-fetches just itself from
  // /api/projects/:id/tracker-stats, so narrowing one chart to the last hour
  // does not re-run the other eleven.
  //
  // Every panel is fetched at the toggle's `kind`, so a card and the tiles
  // above it never disagree on who they are counting.
  const range = trackerRange(DEFAULT_TRACKER_RANGE);
  // The visitor rollup is day-resolution, so a sub-day range reads today's
  // rollup — the same rule the device and exit-page cards apply.
  const visitorDays = rollupDays(range, await resolveDays(supabase, id, range));
  const [panels, visitorTotals] = await Promise.all([
    fetchPanels(supabase, id, PANEL_KEYS, range, kind) as unknown as Promise<TrackerPanels>,
    fetchVisitorTotals(supabase, [id], visitorDays, kind),
  ]);

  // Headline metrics: the people first. Distinct visitors and their page
  // views come from the visitor rollup (lib/tracker/visitors.ts); the event
  // figures come straight from the series so they stay exact even though Top
  // sources below is truncated to the top 10 buckets. The event count used to
  // be labelled "Human visits" and ran ~100x above the number of people — it
  // is stats.js firing several beacons per page view — so it now sits after
  // the visitor tiles under its real name. Under Humans or Bots only that
  // side's tiles are shown (lib/tracker/who.ts).
  const points = panels.series.points;
  const totalAi = points.reduce((s, p) => s + p.ai, 0);
  const totalBot = points.reduce((s, p) => s + p.bots, 0);
  const totalHuman = points.reduce((s, p) => s + p.humans, 0);
  const grandTotal = points.reduce((s, p) => s + p.events, 0);
  const eventTotal = points.reduce((s, p) => s + p.pageviews + p.interactions, 0);
  const visitors = visitorTotals?.get(id) ?? (visitorTotals ? { visitors: 0, pageviews: 0, engaged: 0 } : null);
  const tiles = headlineTiles(who, {
    visitors: visitors ? visitors.visitors : null,
    pageviews: visitors ? visitors.pageviews : null,
    engaged: visitors ? visitors.engaged : null,
    humans: totalHuman,
    ai: totalAi,
    bots: totalBot,
  });
  const visitorsCaption = visitors === null
    ? "Visitor counts are unavailable right now; the figures below count events."
    : [
        visitorsPartial(visitorDays) ? VISITORS_CAPTION : null,
        who !== "bots" && engagedPartial(visitorDays) ? ENGAGED_CAPTION : null,
      ].filter(Boolean).join(" ") || null;

  // Older projects have rollup rows in tracker_daily_stats but nothing in
  // tracker_event_daily_stats, which would leave Event mix empty on a page
  // that is plainly showing traffic. Fall back to a single Pageview row.
  if (!panels.events.length && grandTotal) {
    panels.events = [{ label: "Pageview", value: grandTotal }];
  }

  const trackerEnabled = !!(project as { tracker_enabled?: boolean })
    .tracker_enabled;
  const careersEnabled = !!(project as { careers_enabled?: boolean })
    .careers_enabled;
  // Defaults ON: the column default is true, and a row from before the
  // migration (undefined) should read as on too — only an explicit false is off.
  const feedbackEnabled =
    (project as { feedback_enabled?: boolean }).feedback_enabled !== false;
  const webmcpEnabled = !!(project as { webmcp_enabled?: boolean })
    .webmcp_enabled;
  const chatRow = project as {
    chat_enabled?: boolean;
    chat_config?: Record<string, unknown> | null;
    chat_about?: string | null;
    chat_human_phone?: string | null;
  };
  const chatCfg = chatRow.chat_config ?? {};
  const chatStr = (k: string) => (typeof chatCfg[k] === "string" ? (chatCfg[k] as string) : "");
  const chatInitial = {
    enabled: !!chatRow.chat_enabled,
    title: chatStr("title"),
    greeting: chatStr("greeting"),
    about: chatRow.chat_about ?? "",
    humanPhone: chatRow.chat_human_phone ?? "",
    accent: chatStr("accent"),
    position: (chatCfg.position === "left" ? "left" : "right") as "left" | "right",
  };

  // GitHub auto-install: best-effort. If env is missing or the user has
  // no connected installations, we just hide the button.
  const ghConfigured = !!(env.githubAppId && env.githubAppPrivateKey);
  const { data: { user } } = await supabase.auth.getUser();

  // Declared actors (opt-in, self-reported). Read with the service client
  // because naming an actor needs a join the viewer's RLS cannot see;
  // declaredSummary itself filters names to the viewer's own or public ones.
  // Best-effort: a failure hides the card instead of breaking the page.
  const declared = user
    ? await declaredSummary(serviceClient(), user.id, id, range, DECLARED_DEFINITION).catch(() => null)
    : null;
  const installations: Array<{ installation_id: number; account_login: string }> = [];
  const ghRepos: Array<{
    full_name: string;
    installation_id: number;
    default_branch?: string | null;
  }> = [];
  let boundRepos: BoundRepo[] = [];
  if (ghConfigured && user) {
    const { data: rows } = await supabase
      .from("github_installations")
      .select("installation_id, account_login")
      .is("removed_at", null);
    for (const r of (rows ?? []) as Array<{ installation_id: number; account_login: string }>) {
      installations.push(r);
      try {
        const token = await getOrMintInstallationToken(r.installation_id);
        const repos = await listInstallationRepos(token);
        for (const repo of repos) {
          ghRepos.push({
            full_name: repo.full_name,
            installation_id: r.installation_id,
            default_branch: repo.default_branch,
          });
        }
      } catch {
        // Skip this installation if listing fails; the settings page will
        // show the error.
      }
    }
    const { data: boundData } = await supabase
      .from("project_repos")
      .select("id, installation_id, repo_owner, repo_name, default_branch, added_at")
      .eq("project_id", id);
    boundRepos = ((boundData ?? []) as Array<{
      id: string;
      installation_id: number;
      repo_owner: string;
      repo_name: string;
      default_branch: string | null;
      added_at: string;
    }>).map((b) => ({
      id: b.id,
      full_name: `${b.repo_owner}/${b.repo_name}`,
      installation_id: b.installation_id,
      default_branch: b.default_branch,
      added_at: b.added_at,
    }));
  }

  return (
    <ProjectShell
      project={{
        id: project.id,
        name: project.name,
        url: project.url,
        schedule: project.schedule,
        status: (project.status ?? "active") as ProjectStatus,
        engines: (project.engines ?? DEFAULT_PROJECT_ENGINES) as Engine[],
        logo_url: (project as { logo_url?: string | null }).logo_url ?? null,
      }}
      currentTab="stats"
    >
      <div className="space-y-6">
        <StatsSubnav projectId={id} />

        <LiveVisitors projectId={id} who={who} />

        <section className="card p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
            <div>
              <h2 className="text-lg font-semibold">Drop-in stats tracker</h2>
              <p className="text-sm text-[var(--color-muted)]">
                {trackerEnabled
                  ? "Live and accepting pageviews."
                  : "Disabled. Enable to start receiving events."}
              </p>
            </div>
            <TrackerToggle projectId={id} initialEnabled={trackerEnabled} />
          </div>
          {trackerEnabled && (
            <>
              <InstallSnippet
                projectId={id}
                projectName={project.name}
                projectUrl={project.url}
                siteUrl={env.siteUrl}
              />
              <p className="mt-2 text-xs text-[var(--color-muted)]">
                Tracking from a server, cron, mobile app, or CLI?{" "}
                <a
                  href="/docs/statistics#server-side"
                  target="_blank"
                  rel="noreferrer"
                  className="underline hover:text-[var(--color-foreground)]"
                >
                  See the programmatic / CLI docs →
                </a>
              </p>
              <div className="mt-3">
                <AutoInstall
                  projectId={id}
                  projectName={project.name}
                  projectUrl={project.url}
                  installations={installations}
                  repos={ghRepos}
                  boundRepos={boundRepos}
                  notConfigured={!ghConfigured}
                />
              </div>
            </>
          )}
          {ghConfigured && (
            <ConnectedRepos projectId={id} repos={boundRepos} />
          )}
        </section>

        {trackerEnabled && (
          <section className="card p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h2 className="text-lg font-semibold">Careers widget</h2>
                <p className="text-sm text-[var(--color-muted)]">
                  {careersEnabled ? (
                    <>
                      Loaded — your snippet paints a job board on /careers.{" "}
                      <a
                        href={`/dashboard/projects/${id}/stats/careers`}
                        className="underline hover:text-[var(--color-foreground)]"
                      >
                        Manage roles and applicants →
                      </a>
                    </>
                  ) : (
                    "Optional module. Publish job openings through the snippet you already installed — no second script tag."
                  )}
                </p>
              </div>
              <CareersToggle projectId={id} initialEnabled={careersEnabled} />
            </div>
          </section>
        )}

        {trackerEnabled && (
          <section className="card p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h2 className="text-lg font-semibold">Feedback survey</h2>
                <p className="text-sm text-[var(--color-muted)]">
                  {feedbackEnabled ? (
                    <>
                      On — your snippet shows visitors one quick question (a
                      random one each time, multiple choice plus “Other”) and
                      emails you each answer.{" "}
                      <a
                        href={`/dashboard/projects/${id}/stats/feedback`}
                        className="underline hover:text-[var(--color-foreground)]"
                      >
                        View responses →
                      </a>
                    </>
                  ) : (
                    "Optional module. Ask your visitors one quick multiple-choice question through the snippet you already installed — answers are emailed to you."
                  )}
                </p>
              </div>
              <FeedbackToggle projectId={id} initialEnabled={feedbackEnabled} />
            </div>
          </section>
        )}

        {trackerEnabled && (
          <section className="card p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h2 className="text-lg font-semibold">WebMCP plugin</h2>
                <p className="text-sm text-[var(--color-muted)]">
                  {webmcpEnabled
                    ? "On. In browsers with WebMCP, your snippet gives AI agents tools for this site (site info, pages, search, forms, and your MCP server), and each tool an agent runs shows up here as a webmcp_tool event."
                    : "Optional module. Let AI agents in your visitors' browsers use your site through tools instead of clicks. Only loads in browsers that ship WebMCP."}{" "}
                  <a href="/docs/statistics#webmcp" className="underline hover:text-[var(--color-foreground)]">
                    How it works
                  </a>
                </p>
              </div>
              <WebmcpToggle projectId={id} initialEnabled={webmcpEnabled} />
            </div>
          </section>
        )}

        {trackerEnabled && (
          <section className="card p-4 space-y-3">
            <div>
              <h2 className="text-lg font-semibold">AI chat</h2>
              <p className="text-sm text-[var(--color-muted)]">
                {chatInitial.enabled
                  ? "On. Your snippet shows a chat bubble answered by AI on c0mpute. \u201cText a human\u201d texts the phone below through smshub, and your SMS replies appear in the visitor's chat."
                  : "Optional module. A chat bubble on every page with your snippet, answered by AI on c0mpute, with a \u201cText a human\u201d hand-off to your phone by SMS."}{" "}
                <a href="/docs/statistics#chat" className="underline hover:text-[var(--color-foreground)]">
                  How it works
                </a>
              </p>
            </div>
            <ChatSettings projectId={id} initial={chatInitial} />
          </section>
        )}

        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold">Traffic</h2>
            <p className="text-sm text-[var(--color-muted)]">
              {range.description}. Every figure below counts{" "}
              {who === "humans"
                ? "people only"
                : who === "bots"
                  ? "crawlers only"
                  : "people and crawlers together"}
              .
            </p>
          </div>
          <WhoToggle value={who} />
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {tiles.map((tile) => (
            <Metric
              key={tile.key}
              label={tile.label}
              value={tile.value}
              tone={tile.tone}
              hint={tile.hint}
              sub={tile.sub}
            />
          ))}
        </div>
        {visitorsCaption && (
          <p className="-mt-1 text-xs text-[var(--color-muted)]">{visitorsCaption}</p>
        )}

        <DeclaredCard summary={declared} rangeLabel={range.description} />

        {grandTotal === 0 && eventTotal === 0 ? (
          <section className="card p-4">
            <p className="text-sm text-[var(--color-muted)]">
              {trackerEnabled
                ? who === "all"
                  ? "No events yet. Once the snippet is installed and your site gets traffic, sources will appear here."
                  : `No ${who === "humans" ? "human" : "bot"} events in this window. Switch to All to see everything the tracker has recorded.`
                : "Enable the tracker to start collecting events."}
            </p>
          </section>
        ) : (
          /* Keyed on the toggle: a change re-renders this page with panels
             fetched at the new filter, and the remount hands every card that
             fresh initial data instead of a stale cache. */
          <TrackerAnalytics
            key={who}
            projectId={id}
            initial={panels}
            initialRange={range.key}
            who={who}
          />
        )}
      </div>
    </ProjectShell>
  );
}

function ConnectedRepos({
  projectId,
  repos,
}: {
  projectId: string;
  repos: BoundRepo[];
}) {
  return (
    <div className="mt-4 rounded-md border border-[var(--color-border)] bg-[var(--color-bg)] p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">Connected repos</h3>
          <p className="text-xs text-[var(--color-muted)]">
            These repos stay attached to this project and appear first in GitHub actions.
          </p>
        </div>
        <a
          href={`/dashboard/projects/${projectId}/repos`}
          className="text-xs text-[var(--color-muted)] underline hover:text-[var(--color-fg)]"
        >
          Manage repos
        </a>
      </div>

      {repos.length === 0 ? (
        <p className="mt-3 text-sm text-[var(--color-muted)]">
          No repo connected yet. Install via GitHub or add one on the Repos tab.
        </p>
      ) : (
        <ul className="mt-3 grid gap-2 sm:grid-cols-2">
          {repos.map((repo) => (
            <li
              key={repo.id}
              className="rounded border border-[var(--color-border)] px-3 py-2"
            >
              <p className="truncate text-sm font-medium">{repo.full_name}</p>
              <p className="text-xs text-[var(--color-muted)]">
                {repo.default_branch ?? "default branch"} · connected{" "}
                {new Date(repo.added_at).toLocaleDateString()}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Metric({
  label,
  value,
  tone,
  hint,
  sub,
}: {
  label: string;
  value: number;
  tone: "accent" | "pass" | "warn" | "muted";
  /** What this number counts; shown on hover and under the figure. */
  hint?: string;
  /** A short second line under the figure, e.g. the active rate. */
  sub?: string;
}) {
  const color =
    tone === "pass"
      ? "text-green-600"
      : tone === "warn"
        ? "text-yellow-600"
        : "text-[var(--color-foreground)]";
  return (
    <div className="card p-4" title={hint}>
      <p className="text-xs text-[var(--color-muted)]">{label}</p>
      <p className={`mt-1 text-2xl font-bold ${color}`}>
        {value.toLocaleString()}
      </p>
      {sub && <p className="mt-1 text-xs font-medium text-[var(--color-muted)]">{sub}</p>}
      {hint && (
        <p className="mt-1 text-[11px] leading-snug text-[var(--color-muted)]">
          {hint}
        </p>
      )}
    </div>
  );
}
