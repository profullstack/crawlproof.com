// Domain Rating tracker data access, shared by the REST API, the dashboard
// actions, the CLI (through the API) and the MCP tools. Callers pass an owner
// id they have already authenticated; the service client is used because the
// tables are not writable from the browser.

import { resolve4, resolve6, resolveNs } from "node:dns/promises";
import { serviceClient } from "@/lib/supabase/service";
import { consumeCredit, refundCredit } from "@/lib/rateLimit";
import {
  AHREFS_ATTRIBUTION,
  AHREFS_URL,
  RATING_ADVANCED_CREDITS,
  RATING_ANON_DAILY_CHECKS,
  RATING_FREE_DOMAINS,
  RATING_GITHUB_STALE_MS,
  RATING_MAX_DOMAINS,
  RATING_REFRESH_MIN_MS,
  deltaOver,
  goalProgress,
  headline,
  normaliseDomain,
  openScore,
  periodEnd,
  type RatingTier,
  type Snapshot,
} from "./core";
import { measure, type EvidenceMap } from "./sources";

export class RatingError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

export type DomainRow = {
  domain: string;
  dr: number | string | null;
  open_score: number | null;
  tranco_rank: number | null;
  wiki_links: number | null;
  hn_stories: number | null;
  github_repos: number | null;
  evidence: EvidenceMap | null;
  checked_at: string | null;
  github_checked_at: string | null;
  hidden?: boolean;
};

export type TrackRow = {
  id: string;
  owner_id: string;
  domain: string;
  tier: RatingTier;
  paid_until: string | null;
  goal: number | null;
  notify: boolean;
  listed: boolean;
  last_notified: number | string | null;
  last_notified_source: string | null;
  active: boolean;
  paused_reason: string | null;
  created_at: string;
};

const DOMAIN_COLUMNS =
  "domain, dr, open_score, tranco_rank, wiki_links, hn_stories, github_repos, evidence, checked_at, github_checked_at, hidden";
const TRACK_COLUMNS =
  "id, owner_id, domain, tier, paid_until, goal, notify, listed, last_notified, last_notified_source, active, paused_reason, created_at";
const SNAPSHOT_COLUMNS = "domain, day, dr, open_score, tranco_rank";

const today = (now = new Date()) => now.toISOString().slice(0, 10);
const daysAgo = (n: number, now = new Date()) => new Date(now.getTime() - n * 86_400_000).toISOString().slice(0, 10);

/** The shape every public surface returns for one domain. */
export function publicRating(row: DomainRow) {
  const h = headline(row);
  return {
    domain: row.domain,
    rating: h?.value ?? null,
    source: h?.source ?? null,
    dr: row.dr === null ? null : Number(row.dr),
    open_score: row.open_score,
    tranco_rank: row.tranco_rank,
    wikipedia_links: row.wiki_links,
    hacker_news_stories: row.hn_stories,
    github_repos: row.github_repos,
    checked_at: row.checked_at,
    ...(h?.source === "ahrefs" ? { attribution: AHREFS_ATTRIBUTION, attribution_url: AHREFS_URL } : {}),
  };
}

/** True when the name exists in DNS. A lookup error other than "no such name" counts as yes. */
async function resolves(domain: string): Promise<boolean> {
  const tries = await Promise.allSettled([resolve4(domain), resolve6(domain), resolveNs(domain)]);
  if (tries.some((t) => t.status === "fulfilled" && t.value.length > 0)) return true;
  const gone = ["ENOTFOUND", "ENODATA", "NXDOMAIN"];
  return !tries.every((t) => t.status === "rejected" && gone.includes((t.reason as { code?: string })?.code ?? ""));
}

async function loadDomain(domain: string): Promise<DomainRow | null> {
  const { data } = await serviceClient().from("rating_domains").select(DOMAIN_COLUMNS).eq("domain", domain).maybeSingle();
  return (data as DomainRow | null) ?? null;
}

/**
 * Measure one domain and store today's snapshot. Returns the stored row
 * untouched when it was measured inside the last hour, unless `force`.
 * A source that gave no answer keeps the value it had before.
 */
export async function measureDomain(
  domain: string,
  opts: { force?: boolean; github?: boolean; fetcher?: typeof fetch } = {},
): Promise<{ row: DomainRow; measured: boolean }> {
  const svc = serviceClient();
  const prev = await loadDomain(domain);
  const now = new Date();
  if (prev?.checked_at && !opts.force && now.getTime() - Date.parse(prev.checked_at) < RATING_REFRESH_MIN_MS) {
    return { row: prev, measured: false };
  }
  const githubDue =
    opts.github ?? (!prev?.github_checked_at || now.getTime() - Date.parse(prev.github_checked_at) > RATING_GITHUB_STALE_MS);
  if (!prev && !opts.fetcher && !(await resolves(domain))) {
    throw new RatingError(`${domain} does not resolve. Check the spelling.`, 422);
  }
  const m = await measure(domain, { github: githubDue, fetcher: opts.fetcher });
  // The rank carries most of the score. Without it a first reading would be
  // wrong by up to 60 points, so refuse to store one; later readings keep
  // yesterday's rank instead.
  if (m.tranco_rank === undefined && !prev?.checked_at) {
    throw new RatingError("The rank source is busy. Try again in a minute.", 503);
  }

  const keep = <T,>(next: T | undefined, old: T | null | undefined): T | null => (next === undefined ? (old ?? null) : next);
  const signals = {
    dr: keep(m.dr, prev?.dr === null || prev?.dr === undefined ? null : Number(prev.dr)),
    tranco_rank: keep(m.tranco_rank, prev?.tranco_rank),
    wiki_links: keep(m.wiki_links, prev?.wiki_links),
    hn_stories: keep(m.hn_stories, prev?.hn_stories),
    github_repos: keep(m.github_repos, prev?.github_repos),
  };
  const row: DomainRow = {
    domain,
    ...signals,
    open_score: openScore(signals),
    evidence: { ...(prev?.evidence ?? {}), ...m.evidence },
    checked_at: now.toISOString(),
    github_checked_at: m.github_repos === undefined ? (prev?.github_checked_at ?? null) : now.toISOString(),
  };
  const { error } = await svc.from("rating_domains").upsert(row, { onConflict: "domain" });
  if (error) throw new RatingError(error.message, 500);

  const snap = {
    domain,
    day: today(now),
    dr: row.dr,
    open_score: row.open_score,
    tranco_rank: row.tranco_rank,
    wiki_links: row.wiki_links,
    hn_stories: row.hn_stories,
    github_repos: row.github_repos,
  };
  await svc.from("rating_snapshots").upsert(snap, { onConflict: "domain,day" });

  // First sight of a domain: Tranco hands us a month of daily ranks, so the
  // rank chart is not empty on day one. Only the rank is backfilled; we never
  // invent a rating for a day we did not measure.
  if (!prev?.checked_at && m.tranco_history.length > 1) {
    const past = m.tranco_history
      .filter((t) => t.date < snap.day)
      .slice(0, 45)
      .map((t) => ({ domain, day: t.date, tranco_rank: t.rank }));
    if (past.length) await svc.from("rating_snapshots").upsert(past, { onConflict: "domain,day", ignoreDuplicates: true });
  }
  return { row: { ...row, hidden: prev?.hidden }, measured: true };
}

/** Anonymous instant check on /rating: bounded per IP, served from the shared row when fresh. */
export async function checkDomain(input: unknown, who: { ownerId?: string | null; ipHash?: string | null } = {}) {
  const domain = normaliseDomain(input);
  if (!domain) throw new RatingError("Enter a domain like example.com.");
  const svc = serviceClient();
  if (!who.ownerId && who.ipHash) {
    const since = new Date(Date.now() - 86_400_000).toISOString();
    const { count } = await svc
      .from("usage_events")
      .select("id", { count: "exact", head: true })
      .eq("ip_hash", who.ipHash)
      .eq("kind", "rating_check")
      .gte("created_at", since);
    if ((count ?? 0) >= RATING_ANON_DAILY_CHECKS) {
      throw new RatingError(`That is ${RATING_ANON_DAILY_CHECKS} checks today. Sign up free to track domains without a limit.`, 429);
    }
  }
  const { row, measured } = await measureDomain(domain);
  if (measured) {
    await svc.from("usage_events").insert({ owner_id: who.ownerId ?? null, ip_hash: who.ipHash ?? null, kind: "rating_check", meta: { domain } });
  }
  return publicRating(row);
}

async function historyFor(domains: string[], days: number): Promise<Map<string, Snapshot[]>> {
  const out = new Map<string, Snapshot[]>();
  if (!domains.length) return out;
  const svc = serviceClient();
  const since = daysAgo(days);
  // PostgREST answers at most 1,000 rows a request and says nothing when it
  // truncates, which would silently drop the newest days. Page until short.
  const PAGE = 1000;
  for (let i = 0; i < domains.length; i += 50) {
    const chunk = domains.slice(i, i + 50);
    for (let from = 0; from < 200_000; from += PAGE) {
      const { data, error } = await svc
        .from("rating_snapshots")
        .select(SNAPSHOT_COLUMNS)
        .in("domain", chunk)
        .gte("day", since)
        .order("domain", { ascending: true })
        .order("day", { ascending: true })
        .range(from, from + PAGE - 1);
      if (error) throw new RatingError(error.message, 500);
      const rows = (data ?? []) as Array<Snapshot & { domain: string }>;
      for (const s of rows) {
        const list = out.get(s.domain) ?? [];
        list.push(s);
        out.set(s.domain, list);
      }
      if (rows.length < PAGE) break;
    }
  }
  return out;
}

const NO_READING: DomainRow = {
  domain: "",
  dr: null,
  open_score: null,
  tranco_rank: null,
  wiki_links: null,
  hn_stories: null,
  github_repos: null,
  evidence: null,
  checked_at: null,
  github_checked_at: null,
};

function trackView(t: TrackRow, d: DomainRow | undefined, history: Snapshot[]) {
  const h = headline(d);
  return {
    id: t.id,
    tier: t.tier,
    paid_until: t.paid_until,
    active: t.active,
    paused_reason: t.paused_reason,
    goal: t.goal,
    goal_progress: goalProgress(h?.value ?? null, t.goal),
    notify: t.notify,
    listed: t.listed,
    created_at: t.created_at,
    ...publicRating(d ?? { ...NO_READING, domain: t.domain }),
    change_7d: deltaOver(history, 7),
    change_30d: deltaOver(history, 30),
    history,
  };
}
export type TrackView = ReturnType<typeof trackView>;

export async function listTracks(ownerId: string, days = 90): Promise<TrackView[]> {
  const svc = serviceClient();
  const { data, error } = await svc.from("rating_tracks").select(TRACK_COLUMNS).eq("owner_id", ownerId).order("created_at", { ascending: true });
  if (error) throw new RatingError(error.message, 500);
  const tracks = (data ?? []) as TrackRow[];
  if (!tracks.length) return [];
  const domains = tracks.map((t) => t.domain);
  const [{ data: rows }, history] = await Promise.all([
    svc.from("rating_domains").select(DOMAIN_COLUMNS).in("domain", domains),
    historyFor(domains, days),
  ]);
  const byDomain = new Map(((rows ?? []) as DomainRow[]).map((r) => [r.domain, r]));
  return tracks.map((t) => trackView(t, byDomain.get(t.domain), history.get(t.domain) ?? []));
}

async function ownTrack(ownerId: string, domainInput: unknown): Promise<TrackRow> {
  const domain = normaliseDomain(domainInput);
  if (!domain) throw new RatingError("Enter a domain like example.com.");
  const { data } = await serviceClient().from("rating_tracks").select(TRACK_COLUMNS).eq("owner_id", ownerId).eq("domain", domain).maybeSingle();
  if (!data) throw new RatingError("You are not tracking that domain.", 404);
  return data as TrackRow;
}

/** One tracked domain with a year of history. Link evidence is an advanced feature. */
export async function getTrack(ownerId: string, domainInput: unknown) {
  const t = await ownTrack(ownerId, domainInput);
  const [d, history] = await Promise.all([loadDomain(t.domain), historyFor([t.domain], 365)]);
  const view = trackView(t, d ?? undefined, history.get(t.domain) ?? []);
  return { ...view, evidence: t.tier === "advanced" ? (d?.evidence ?? {}) : null };
}

async function counts(ownerId: string): Promise<{ total: number; basic: number }> {
  const { data } = await serviceClient().from("rating_tracks").select("tier, active").eq("owner_id", ownerId);
  const rows = (data ?? []) as Array<{ tier: RatingTier; active: boolean }>;
  return { total: rows.length, basic: rows.filter((r) => r.tier === "basic" && r.active).length };
}

const NEEDS_CREDITS = `Each account tracks ${RATING_FREE_DOMAINS} domains free. More domains, and advanced tracking, cost ${RATING_ADVANCED_CREDITS} credit per domain per 30 days, and you are out of credits. Top up at /pricing.`;

async function chargeAdvanced(ownerId: string): Promise<void> {
  const r = await consumeCredit(ownerId, RATING_ADVANCED_CREDITS);
  if (!r.ok) throw new RatingError(NEEDS_CREDITS, 402);
}

/**
 * Start tracking a domain. The first RATING_FREE_DOMAINS are basic and free;
 * past that (or with `advanced`) the domain is advanced and one period is
 * charged now.
 */
export async function addTrack(ownerId: string, domainInput: unknown, opts: { advanced?: boolean } = {}) {
  const domain = normaliseDomain(domainInput);
  if (!domain) throw new RatingError("Enter a domain like example.com.");
  const svc = serviceClient();
  const { data: existing } = await svc.from("rating_tracks").select("id").eq("owner_id", ownerId).eq("domain", domain).maybeSingle();
  if (existing) throw new RatingError("You already track that domain.", 409);
  const c = await counts(ownerId);
  if (c.total >= RATING_MAX_DOMAINS) throw new RatingError(`Up to ${RATING_MAX_DOMAINS} domains per account.`);
  const advanced = Boolean(opts.advanced) || c.basic >= RATING_FREE_DOMAINS;

  // The domain row must exist before the track (foreign key); measuring makes it.
  const { row } = await measureDomain(domain);
  if (advanced) await chargeAdvanced(ownerId);
  const h = headline(row);
  const { error } = await svc.from("rating_tracks").insert({
    owner_id: ownerId,
    domain,
    tier: advanced ? "advanced" : "basic",
    paid_until: advanced ? periodEnd() : null,
    // Baseline for change alerts: the first email is for a real move, not the first reading.
    last_notified: h?.value ?? null,
    last_notified_source: h?.source ?? null,
  });
  if (error) {
    if (advanced) await refundCredit(ownerId, RATING_ADVANCED_CREDITS);
    throw new RatingError(error.message, 500);
  }
  return getTrack(ownerId, domain);
}

export type TrackPatch = Partial<{ tier: string; goal: number | string | null; notify: boolean | string; listed: boolean | string }>;

function bool(v: unknown): boolean {
  if (typeof v === "boolean") return v;
  return ["1", "true", "on", "yes"].includes(String(v).toLowerCase());
}

export async function updateTrack(ownerId: string, domainInput: unknown, patch: TrackPatch) {
  const t = await ownTrack(ownerId, domainInput);
  const out: Record<string, unknown> = {};
  let tier = t.tier;

  if (patch.tier !== undefined && patch.tier !== t.tier) {
    if (patch.tier === "advanced") {
      // A period already paid for (an advanced domain that was switched off and back on) is not charged twice.
      const stillPaid = t.paid_until && Date.parse(t.paid_until) > Date.now();
      if (!stillPaid) {
        await chargeAdvanced(ownerId);
        out.paid_until = periodEnd();
      }
      out.tier = tier = "advanced";
      out.active = true;
      out.paused_reason = null;
    } else if (patch.tier === "basic") {
      const c = await counts(ownerId);
      if (c.basic >= RATING_FREE_DOMAINS) {
        throw new RatingError(`All ${RATING_FREE_DOMAINS} free slots are in use. Remove a domain first, or keep this one advanced.`);
      }
      out.tier = tier = "basic";
      out.listed = false;
      out.active = true;
      out.paused_reason = null;
    } else {
      throw new RatingError("Tier must be basic or advanced.");
    }
  }
  if (patch.goal !== undefined) {
    if (patch.goal === null || patch.goal === "") out.goal = null;
    else {
      const g = Math.round(Number(patch.goal));
      if (!Number.isFinite(g) || g < 1 || g > 100) throw new RatingError("A goal is a rating from 1 to 100.");
      out.goal = g;
    }
  }
  if (patch.notify !== undefined) out.notify = bool(patch.notify);
  if (patch.listed !== undefined) {
    const want = bool(patch.listed);
    if (want && tier !== "advanced") {
      throw new RatingError(`The public leaderboard and directory are for advanced domains (${RATING_ADVANCED_CREDITS} credit per 30 days).`);
    }
    out.listed = want;
  }
  if (Object.keys(out).length) {
    const { error } = await serviceClient().from("rating_tracks").update(out).eq("id", t.id);
    if (error) throw new RatingError(error.message, 500);
  }
  return getTrack(ownerId, t.domain);
}

export async function removeTrack(ownerId: string, domainInput: unknown): Promise<void> {
  const t = await ownTrack(ownerId, domainInput);
  await serviceClient().from("rating_tracks").delete().eq("id", t.id);
}

/** On-demand update. Free; a domain is re-measured at most once an hour. */
export async function refreshTrack(ownerId: string, domainInput: unknown) {
  const t = await ownTrack(ownerId, domainInput);
  if (!t.active) throw new RatingError("This domain is paused. Make it advanced again or free a basic slot to resume.");
  const { measured } = await measureDomain(t.domain);
  return { measured, ...(await getTrack(ownerId, t.domain)) };
}

export async function getPrefs(ownerId: string): Promise<{ weekly_recap: boolean }> {
  const { data } = await serviceClient().from("rating_prefs").select("weekly_recap").eq("owner_id", ownerId).maybeSingle();
  return { weekly_recap: data?.weekly_recap ?? true };
}

export async function setPrefs(ownerId: string, weeklyRecap: unknown): Promise<{ weekly_recap: boolean }> {
  const weekly_recap = bool(weeklyRecap);
  const { error } = await serviceClient().from("rating_prefs").upsert({ owner_id: ownerId, weekly_recap }, { onConflict: "owner_id" });
  if (error) throw new RatingError(error.message, 500);
  return { weekly_recap };
}

export type ListedDomain = ReturnType<typeof publicRating> & { growth_30d: number | null };

/** Every publicly listed domain (advanced, opted in, not hidden) with its 30-day growth. */
export async function listedDomains(): Promise<ListedDomain[]> {
  const svc = serviceClient();
  const { data: tracks } = await svc.from("rating_tracks").select("domain").eq("listed", true).eq("active", true).eq("tier", "advanced").limit(5000);
  const domains = [...new Set(((tracks ?? []) as Array<{ domain: string }>).map((t) => t.domain))];
  if (!domains.length) return [];
  const [{ data: rows }, history] = await Promise.all([
    svc.from("rating_domains").select(DOMAIN_COLUMNS).in("domain", domains).eq("hidden", false),
    historyFor(domains, 31),
  ]);
  return ((rows ?? []) as DomainRow[])
    .filter((r) => headline(r))
    .map((r) => ({ ...publicRating(r), growth_30d: deltaOver(history.get(r.domain) ?? [], 30) }));
}

/** Ranked by how much the rating grew in 30 days, not by how high it is. */
export async function leaderboard(limit = 20): Promise<ListedDomain[]> {
  return (await listedDomains())
    .sort((a, b) => (b.growth_30d ?? -Infinity) - (a.growth_30d ?? -Infinity) || (b.rating ?? 0) - (a.rating ?? 0))
    .slice(0, Math.max(1, Math.min(limit, 100)));
}
