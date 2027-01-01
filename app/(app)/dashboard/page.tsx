import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { chunk, selectIn } from "@/lib/supabase/inChunks";
import { rpcFailed, type Loaded } from "@/lib/loaded";
import { ScoreBadge } from "@/components/score-badge";
import { FontSparkline } from "@/components/font-sparkline";
import { BOTS_DEFINITION, HUMANS_DEFINITION, VISITORS_DEFINITION } from "@/lib/tracker/humans";
import { fetchVisitorDailySeries } from "@/lib/tracker/visitors";
import { ProjectLogo } from "@/components/project-logo";
import { StatsUnavailable } from "@/components/stats-unavailable";
import {
  ListFilter,
  ListFilterBar,
  ListFilterEmpty,
  ListFilterRow,
  ListPager,
} from "@/components/list-filter";
import { FIELD_SEPARATOR, parseListQuery, type ListRow } from "@/lib/list-filter";
import { backfillProjectLogo } from "@/app/actions/createProject";
import { getOrCreateDefaultOrg, isOrgWideRole, listUserOrgs, missingOrgSchema } from "@/lib/orgs";
import { listOrgTeam } from "@/app/actions/org-members";
import {
  OrgDashboardControls,
  ProjectOrgMoveControl,
  type DashboardSenderConfig,
  type DashboardOrg,
  type DashboardOrgTeam,
} from "./org-controls";

export const metadata = { title: "Dashboard" };

// The traffic RPCs answer one row per project per day, and PostgREST cuts every
// answer at 1,000 rows without saying so: 100 projects x 7 days stays under it.
const TRAFFIC_CHUNK = 100;
// Logo lookups started by one visit. Each is up to 8 requests to another site.
const LOGOS_PER_VISIT = 12;

type StatusFilter = "active" | "paused" | "archived";
type DashboardProject = {
  id: string;
  name: string;
  url: string;
  schedule: string;
  next_run_at: string | null;
  status: string;
  logo_url: string | null;
  organization_id?: string | null;
};

const FILTERS: { id: StatusFilter; label: string }[] = [
  { id: "active", label: "Active" },
  { id: "paused", label: "Paused" },
  { id: "archived", label: "Archived" },
];

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{
    status?: string;
    org?: string;
    q?: string;
    page?: string;
  }>;
}) {
  const params = await searchParams;
  const { status: statusParam, org: orgParam } = params;
  const listQuery = parseListQuery(params);
  const status: StatusFilter =
    statusParam === "paused" || statusParam === "archived"
      ? statusParam
      : "active";

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { data: memberRows } = await supabase
    .from("project_members")
    .select("project_id")
    .eq("user_id", user!.id);
  const memberIds = (memberRows ?? []).map((r: { project_id: string }) => r.project_id);

  let orgs = await listUserOrgs(supabase, user!.id);
  if (orgs.length === 0) {
    const org = await getOrCreateDefaultOrg({
      userId: user!.id,
      email: user!.email,
    });
    orgs = org.id ? [org] : [];
  }
  const { data: profile } = await supabase
    .from("profiles")
    .select("default_org_id")
    .eq("id", user!.id)
    .maybeSingle();
  const selectedOrg =
    orgs.find((org) => org.id === orgParam) ??
    orgs.find((org) => org.id === profile?.default_org_id) ??
    orgs[0] ??
    null;
  const selectedOrgId = selectedOrg?.id ?? null;
  const orgWideIds = orgs.filter((org) => isOrgWideRole(org.role)).map((org) => org.id);
  const accessFilter = buildProjectAccessFilter(user!.id, memberIds, orgWideIds);
  const orgSchemaReady = orgs.length > 0;

  const projectColumns = orgSchemaReady
    ? "id,name,url,schedule,next_run_at,status,logo_url,organization_id"
    : "id,name,url,schedule,next_run_at,status,logo_url";

  const projectsQuery = supabase
    .from("projects")
    .select(projectColumns)
    .eq("status", status)
    .order("created_at", { ascending: false });

  const scopedProjectsQuery = selectedOrgId
    ? projectsQuery.eq("organization_id", selectedOrgId).or(accessFilter)
    : projectsQuery.or(accessFilter);

  const ownerOrgId = selectedOrg?.role === "owner" ? selectedOrgId : null;
  const [
    { data: projectsRaw },
    { data: audits },
    counts,
    senderConfigs,
    orgTeam,
  ] = await Promise.all([
    scopedProjectsQuery,
    supabase
      .from("audits")
      .select("id,target_url,status,score,created_at,share_token")
      .eq("owner_id", user!.id)
      .order("created_at", { ascending: false })
      .limit(10),
    countByStatus(supabase, user!.id, accessFilter, selectedOrgId),
    fetchSenderConfigs(supabase, ownerOrgId),
    fetchOrgTeam(selectedOrg && isOrgWideRole(selectedOrg.role) ? selectedOrgId : null),
  ]);
  const projects = ((projectsRaw ?? []) as unknown) as DashboardProject[];

  // Search over the list the query already returned, narrowed in the browser
  // (the descriptors are built below, once the badges are known). Status stays in
  // SQL — the tablist above, which is also what `counts` describes — and these
  // rows carry no status of their own, so the filter leaves `?status=` to those
  // tabs. Search is the dimension that cannot be a tab, because a project is
  // found by name.

  // Per-project autoblog/social enablement. Autoblog is "on" when the
  // project has an lx_site row in status=active; social is "on" when at
  // least one social account is linked at the project level.
  const projectIds = (projects ?? []).map((p) => p.id);
  const [autoblogIds, socialIds, latestPosts, traffic, visitorsByProject] = await Promise.all([
    fetchEnabledProjectIds(supabase, "lx_site", projectIds, { status: "active" }),
    fetchEnabledProjectIds(supabase, "sp_site_account", projectIds),
    fetchLatestBlogPostByProject(supabase, projectIds),
    fetchSevenDayTraffic(supabase, projectIds),
    fetchSevenDayVisitors(supabase, projectIds),
  ]);
  const trafficByProject = traffic.data;
  const trafficFailed = traffic.failed;

  // What the filter box matches on: everything the card shows apart from the
  // traffic figures. The badges are in the text too, so "autoblog" narrows to
  // the projects that have it on.
  const filterRows: ListRow[] = projects.map((p) => ({
    id: p.id,
    text: [
      p.name,
      p.url,
      p.schedule,
      autoblogIds.has(p.id) ? "autoblog" : "",
      socialIds.has(p.id) ? "social" : "",
    ]
      .filter(Boolean)
      .join(FIELD_SEPARATOR),
  }));

  // Lazy backfill: any project still missing a logo gets one scraped
  // in the background on this dashboard hit. Fire-and-forget — the
  // tile shows a letter avatar until the next render after the write
  // lands, so a slow third-party fetch never delays the page. A few per visit,
  // from a random point in the list, so sites that have no logo at all do not
  // keep the others waiting.
  const noLogo = projects.filter((p) => !p.logo_url);
  const from = Math.floor(Math.random() * noLogo.length);
  for (const p of [...noLogo.slice(from), ...noLogo.slice(0, from)].slice(0, LOGOS_PER_VISIT)) {
    void backfillProjectLogo(p.id, p.url);
  }

  return (
    <div className="space-y-10">
      <section className="flex items-center justify-between">
        <h1 className="text-3xl font-bold">Dashboard</h1>
        <Link href="/dashboard/projects/new" className="btn btn-primary">
          New project
        </Link>
      </section>

      {orgSchemaReady && (
        <OrgDashboardControls
          orgs={orgs as DashboardOrg[]}
          selectedOrgId={selectedOrgId}
          senderConfigs={senderConfigs}
          orgTeam={orgTeam}
        />
      )}

      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">Projects</h2>
          <div
            role="tablist"
            className="flex gap-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] p-1 text-sm"
          >
            {FILTERS.map((f) => {
              const active = f.id === status;
              const n = counts[f.id];
              return (
                <Link
                  key={f.id}
                  href={dashboardHref(f.id, selectedOrgId)}
                  role="tab"
                  aria-selected={active}
                  className={`rounded-md px-3 py-1 ${
                    active
                      ? "bg-[var(--color-bg)] font-semibold"
                      : "text-[var(--color-muted)]"
                  }`}
                >
                  {f.label}
                  {n > 0 && (
                    <span className="ml-1.5 text-xs text-[var(--color-muted)]">
                      {n}
                    </span>
                  )}
                </Link>
              );
            })}
          </div>
        </div>

        <ListFilter rows={filterRows} initial={listQuery} perPage={24} label="projects">
        {/* Search sits below the status tabs rather than beside them: the tabs
            are the coarse cut and change what `counts` describes, this is how a
            named project is found inside the cut. */}
        <ListFilterBar className="mb-3" placeholder="Search name or URL…" />

        {projects && projects.length > 0 && trafficFailed && (
          <StatsUnavailable what="traffic for these projects" />
        )}

        <ListFilterEmpty className="card p-8 text-center text-[var(--color-muted)]">
          No projects match that search.
        </ListFilterEmpty>

        {projects && projects.length > 0 ? (
          <>
          <ul className="grid gap-3 md:grid-cols-2">
            {projects.map((p) => (
              <ListFilterRow key={p.id} id={p.id} as="li" className="card p-4">
                <Link href={`/dashboard/projects/${p.id}`} className="block">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <ProjectLogo
                        url={(p as { logo_url: string | null }).logo_url}
                        name={p.name}
                        projectId={p.id}
                      />
                      <div className="min-w-0">
                        <div className="truncate font-semibold">{p.name}</div>
                        <div className="mt-0.5 truncate text-sm text-[var(--color-muted)]">
                          {p.url}
                        </div>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {autoblogIds.has(p.id) && (
                        <span
                          className="badge badge-pass"
                          title="Autoblog campaign is active for this project"
                        >
                          Autoblog on
                        </span>
                      )}
                      {socialIds.has(p.id) && (
                        <span
                          className="badge badge-pass"
                          title="At least one social account is connected"
                        >
                          Social on
                        </span>
                      )}
                      <span className="badge">{p.schedule}</span>
                      {p.status !== "active" && (
                        <span
                          className={
                            p.status === "paused"
                              ? "badge badge-warn"
                              : "badge badge-unknown"
                          }
                        >
                          {p.status}
                        </span>
                      )}
                    </div>
                  </div>
                </Link>
                {latestPosts.get(p.id) && (
                  <div className="mt-2 truncate text-xs text-[var(--color-muted)]">
                    Last blog post:{" "}
                    <a
                      href={latestPosts.get(p.id)!.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline hover:text-[var(--color-fg)]"
                    >
                      {new Date(
                        latestPosts.get(p.id)!.publishedAt,
                      ).toLocaleDateString()}
                    </a>
                  </div>
                )}
                <div className="mt-3 flex items-center justify-between gap-3 border-t border-[var(--color-border)] pt-3">
                  <div>
                    <div
                      className="text-xs font-medium text-[var(--color-fg)]"
                      title={trafficFailed ? undefined : visitorsByProject ? VISITORS_DEFINITION : HUMANS_DEFINITION}
                    >
                      {trafficFailed
                        ? "Traffic unavailable"
                        : visitorsByProject
                          ? `${sum(visitorsByProject.get(p.id)).toLocaleString()} human visitors`
                          : `${totalHumans(trafficByProject.get(p.id) ?? []).toLocaleString()} human events`}
                    </div>
                    <div
                      className="text-[11px] text-[var(--color-muted)]"
                      title={trafficFailed ? undefined : `${HUMANS_DEFINITION} ${BOTS_DEFINITION}`}
                    >
                      {trafficFailed
                        ? "Query failed \u2014 not zero"
                        : `${visitorsByProject ? `${totalHumans(trafficByProject.get(p.id) ?? []).toLocaleString()} human events \u00b7 ` : ""}${totalBots(trafficByProject.get(p.id) ?? []).toLocaleString()} bot hits \u00b7 Past 7 days`}
                    </div>
                  </div>
                  {!trafficFailed && (
                    <FontSparkline
                      samples={visitorsByProject?.get(p.id) ?? humanSamples(trafficByProject.get(p.id))}
                    />
                  )}
                </div>
                {orgSchemaReady && (
                  <ProjectOrgMoveControl
                    projectId={p.id}
                    currentOrgId={(p as { organization_id?: string | null }).organization_id ?? null}
                    orgs={orgs as DashboardOrg[]}
                  />
                )}
              </ListFilterRow>
            ))}
          </ul>
          <ListPager />
          </>
        ) : (
          <p className="text-[var(--color-muted)]">
            {status === "active" ? (
              <>
                No projects yet.{" "}
                <Link href="/dashboard/projects/new" className="underline">
                  Create one
                </Link>
                .
              </>
            ) : (
              `No ${status} projects.`
            )}
          </p>
        )}
        </ListFilter>
      </section>

      <section>
        <h2 className="mb-3 text-lg font-semibold">Recent audits</h2>
        {audits && audits.length > 0 ? (
          <ul className="space-y-2">
            {audits.map((a) => (
              <li key={a.id} className="card flex items-center justify-between p-3">
                <div>
                  <Link href={`/dashboard/audits/${a.id}`} className="font-medium hover:underline">
                    {a.target_url}
                  </Link>
                  <div className="text-xs text-[var(--color-muted)]">
                    {new Date(a.created_at).toLocaleString()} · {a.status}
                  </div>
                </div>
                <ScoreBadge score={a.score} status={a.status} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[var(--color-muted)]">No audits yet.</p>
        )}
      </section>
    </div>
  );
}

type LatestPost = { url: string; publishedAt: string };
// One UTC day of a project's traffic, already split: humans is every bucket
// that is not `bot:` (AI referrals included), bots is the rest. See
// lib/tracker/humans.ts for why the card no longer leads with the sum.
type TrafficPoint = { day: string; humans: number; bots: number };

async function fetchLatestBlogPostByProject(
  supabase: Awaited<ReturnType<typeof createClient>>,
  projectIds: string[],
): Promise<Map<string, LatestPost>> {
  const out = new Map<string, LatestPost>();
  if (projectIds.length === 0) return out;

  const { data: sites } = await selectIn<{ id: string; project_id: string; blog_root_url: string }>(
    projectIds,
    (ids) => supabase.from("lx_site").select("id, project_id, blog_root_url").in("project_id", ids),
  );
  if (!sites || sites.length === 0) return out;

  const siteToProject = new Map<string, { projectId: string; blogRoot: string }>();
  for (const s of sites) {
    siteToProject.set(s.id, { projectId: s.project_id, blogRoot: s.blog_root_url });
  }

  const { data: articles } = await supabase
    .from("lx_article")
    .select("site_id, slug, published_at")
    .in("site_id", Array.from(siteToProject.keys()))
    .eq("status", "published")
    .not("published_at", "is", null)
    .order("published_at", { ascending: false });
  if (!articles) return out;

  for (const a of articles as { site_id: string; slug: string; published_at: string }[]) {
    const site = siteToProject.get(a.site_id);
    if (!site) continue;
    if (out.has(site.projectId)) continue;
    const root = site.blogRoot.replace(/\/$/, "");
    out.set(site.projectId, {
      url: `${root}/${a.slug}`,
      publishedAt: a.published_at,
    });
  }
  return out;
}

async function fetchSevenDayTraffic(
  supabase: Awaited<ReturnType<typeof createClient>>,
  projectIds: string[],
): Promise<Loaded<Map<string, TrafficPoint[]>>> {
  const days = lastSevenDays();
  const out = new Map<string, TrafficPoint[]>();
  for (const projectId of projectIds) {
    out.set(
      projectId,
      days.map((day) => ({ day, humans: 0, bots: 0 })),
    );
  }
  if (projectIds.length === 0) return { data: out, failed: false };

  // Server-side aggregator — selecting raw rows runs into PostgREST's
  // 1000-row response cap and silently truncates whichever projects'
  // rows didn't make the cut.
  //
  // dashboard_project_traffic reads tracker_daily_stats (the bucket rollup,
  // the only one that knows bot from human) rather than the bot-inclusive
  // pageview rollup dashboard_project_pageviews summed. On a crawled site the
  // old number was 99% one AI training bot and read as "80k pageviews a day".
  //
  // The error is checked rather than discarded: when this kind of RPC was
  // cancelled by the 8s statement_timeout the zero-filled map below rendered
  // "0" on every card. That is indistinguishable from a portfolio with no
  // traffic, and was read as a dead tracker three times over.
  const answers = await Promise.all(
    chunk(projectIds, TRAFFIC_CHUNK).map((ids) =>
      supabase.rpc("dashboard_project_traffic", { p_project_ids: ids, p_since: days[0] }),
    ),
  );
  if (answers.some(({ error }) => rpcFailed("tracker", "dashboard_project_traffic", error))) {
    return { data: out, failed: true };
  }

  for (const row of answers.flatMap(({ data }) => data ?? []) as Array<{
    project_id: string;
    day: string;
    humans: number | string;
    bots: number | string;
  }>) {
    const points = out.get(row.project_id);
    if (!points) continue;
    const point = points.find((item) => item.day === row.day);
    if (!point) continue;
    point.humans += Number(row.humans);
    point.bots += Number(row.bots);
  }

  return { data: out, failed: false };
}

// Distinct human visitors per day for the past seven UTC days, per project:
// the number the card leads with. The visitor rollup only began on
// lib/tracker/visitors.ts VISITORS_SINCE, and it counts people where
// dashboard_project_traffic counts beacons (several per page view), which
// is why the two figures on a card differ by a hundredfold and both are
// shown. null when the RPC failed or is not deployed: the card then leads
// with events under their real name rather than showing "0 visitors".
async function fetchSevenDayVisitors(
  supabase: Awaited<ReturnType<typeof createClient>>,
  projectIds: string[],
): Promise<Map<string, number[]> | null> {
  const days = lastSevenDays();
  const out = new Map<string, number[]>();
  const answers = await Promise.all(
    chunk(projectIds, TRAFFIC_CHUNK).map(async (ids) => ({
      ids,
      byProject: await fetchVisitorDailySeries(supabase, ids, 7, "human"),
    })),
  );
  for (const { ids, byProject } of answers) {
    if (!byProject) return null;
    for (const projectId of ids) {
      const byDay = byProject.get(projectId);
      out.set(projectId, days.map((day) => byDay?.get(day) ?? 0));
    }
  }
  return out;
}

function sum(samples: number[] | undefined) {
  return (samples ?? []).reduce((total, n) => total + n, 0);
}

function lastSevenDays() {
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date();
    date.setUTCDate(date.getUTCDate() - (6 - index));
    return date.toISOString().slice(0, 10);
  });
}

function humanSamples(points: TrafficPoint[] | undefined) {
  return points?.map((point) => point.humans) ?? Array(7).fill(0);
}

function totalHumans(points: TrafficPoint[]) {
  return points.reduce((sum, point) => sum + point.humans, 0);
}

function totalBots(points: TrafficPoint[]) {
  return points.reduce((sum, point) => sum + point.bots, 0);
}

function dashboardHref(status: StatusFilter, organizationId: string | null) {
  const params = new URLSearchParams();
  if (status !== "active") params.set("status", status);
  if (organizationId) params.set("org", organizationId);
  const query = params.toString();
  return `/dashboard${query ? `?${query}` : ""}`;
}

async function fetchEnabledProjectIds(
  supabase: Awaited<ReturnType<typeof createClient>>,
  table: "lx_site" | "sp_site_account",
  projectIds: string[],
  filters: Record<string, string> = {},
): Promise<Set<string>> {
  if (projectIds.length === 0) return new Set();
  const { data } = await selectIn<{ project_id: string }>(projectIds, (ids) => {
    let q = supabase.from(table).select("project_id").in("project_id", ids);
    for (const [k, v] of Object.entries(filters)) q = q.eq(k, v);
    return q;
  });
  return new Set((data ?? []).map((r) => r.project_id));
}

async function countByStatus(
  supabase: Awaited<ReturnType<typeof createClient>>,
  ownerId: string,
  accessFilter: string | null,
  organizationId: string | null,
): Promise<Record<StatusFilter, number>> {
  const rows = await Promise.all(
    FILTERS.map(async (f) => {
      let q = supabase
        .from("projects")
        .select("id", { count: "exact", head: true })
        .eq("status", f.id);
      q = organizationId
        ? q.eq("organization_id", organizationId).or(accessFilter ?? `owner_id.eq.${ownerId}`)
        : q.or(accessFilter ?? `owner_id.eq.${ownerId}`);
      const { count } = await q;
      return [f.id, count ?? 0] as const;
    }),
  );
  return Object.fromEntries(rows) as Record<StatusFilter, number>;
}

function buildProjectAccessFilter(
  userId: string,
  projectMemberIds: string[],
  orgWideIds: string[],
) {
  const clauses = [`owner_id.eq.${userId}`];
  if (projectMemberIds.length > 0) clauses.push(`id.in.(${projectMemberIds.join(",")})`);
  if (orgWideIds.length > 0) clauses.push(`organization_id.in.(${orgWideIds.join(",")})`);
  return clauses.join(",");
}

async function fetchOrgTeam(
  organizationId: string | null,
): Promise<DashboardOrgTeam | null> {
  if (!organizationId) return null;
  const result = await listOrgTeam(organizationId);
  if (!result.ok) return null;
  return {
    isOwner: result.isOwner,
    members: result.members,
    invitations: result.invitations,
    projects: result.projects,
  };
}

async function fetchSenderConfigs(
  supabase: Awaited<ReturnType<typeof createClient>>,
  organizationId: string | null,
): Promise<DashboardSenderConfig[]> {
  if (!organizationId) return [];
  const { data, error } = await supabase
    .from("organization_outreach_configs")
    .select("id,label,channel,provider,enabled,is_default,from_email,from_phone,created_at")
    .eq("organization_id", organizationId)
    .order("created_at", { ascending: false });
  if (error) {
    if (missingOrgSchema(error)) return [];
    throw error;
  }
  return ((data ?? []) as unknown) as DashboardSenderConfig[];
}

