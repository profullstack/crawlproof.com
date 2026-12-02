// Public ingest for the drop-in tracker (/stats.js). Accepts a minimal
// JSON payload, categorizes the event, and bumps the matching counter row
// in tracker_daily_stats. Idempotent under load via ON CONFLICT.

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { serviceClient } from "@/lib/supabase/service";
import { categorize } from "@/lib/tracker/categorize";
import {
  SCRIPTED_CAP_EVENTS,
  SCRIPTED_CAP_PAGEVIEWS,
  applyScriptedDemotion,
  parseVisitorTouch,
  type VisitorTouch,
} from "@/lib/tracker/scripted";
import { parseDevice } from "@/lib/tracker/device";
import { clientIpFromHeaders, lookupGeo } from "@/lib/tracker/geo";
import { enqueuePostHogEvent } from "@/lib/posthog/events";
import { pruneExitSessions, updateExitRollup } from "@/lib/tracker/exit";
import { gateAgent } from "@/lib/tracker/agent-gate";
import { refuse } from "@/lib/tracker/agent-response";
import { engagedFromBeacon } from "@/lib/tracker/engaged";
import { actorTokenFrom, applyDeclaration, resolveActor, type ResolvedActor } from "@/lib/tracker/actors";
import { bumpRollups } from "@/lib/tracker/rollups";
import { TtlCache, acquireSlot, release, shouldRunEvery } from "@/lib/tracker/ingest-guard";

export const runtime = "nodejs";

const bodySchema = z.object({
  site: z.guid().optional(),
  websiteId: z.guid().optional(),
  event: z.string().max(80).optional(),
  type: z.string().max(80).optional(),
  ref: z.string().max(2048).nullable().optional(),
  referrer: z.string().max(2048).nullable().optional(),
  url: z.string().max(2048).optional(),
  href: z.string().max(2048).optional(),
  path: z.string().max(2048).optional(),
  domain: z.string().max(255).optional(),
  target: z.string().max(255).optional(),
  language: z.string().max(64).optional(),
  timezone: z.string().max(128).optional(),
  visitorId: z.string().max(128).optional(),
  sessionId: z.string().max(128).optional(),
  // Opt-in declared actor token (cpa_…), see lib/tracker/actors.ts.
  actor: z.string().max(128).nullable().optional(),
  viewport: z
    .object({
      width: z.number().int().nonnegative().optional(),
      height: z.number().int().nonnegative().optional(),
    })
    .optional(),
  screenWidth: z.number().int().nonnegative().optional(),
  screenHeight: z.number().int().nonnegative().optional(),
});

function corsHeaders(request: Request) {
  const origin = request.headers.get("origin");
  const requestHeaders = request.headers.get("access-control-request-headers");
  const headers: Record<string, string> = {
    "access-control-allow-origin": origin ?? "*",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": requestHeaders ?? "content-type",
    "access-control-max-age": "86400",
    "cache-control": "no-store",
    vary: "Origin",
  };

  if (origin) {
    headers["access-control-allow-credentials"] = "true";
  }

  return headers;
}

// Always 204. Even on bad input we don't want to surface details to the
// client — this endpoint is public and we treat it as a black hole.
function ok(request: Request) {
  return new NextResponse(null, {
    status: 204,
    headers: corsHeaders(request),
  });
}

function textOrNull(value: string | null | undefined) {
  return value && value.trim() ? value : null;
}

function textOrUndefined(value: string | null | undefined) {
  return value && value.trim() ? value : undefined;
}

function cleanEvent(value: string | null | undefined) {
  const raw = textOrNull(value)?.toLowerCase() ?? "pageview";
  const clean = raw.replace(/[^a-z0-9_.:-]+/g, "_").slice(0, 80);
  return clean || "pageview";
}

function cleanPage(value: string | null | undefined) {
  const raw = textOrNull(value);
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return (url.pathname || "/").slice(0, 2048);
  } catch {
    return raw.startsWith("/") ? raw.split(/[?#]/, 1)[0].slice(0, 2048) : null;
  }
}

function cleanTarget(value: string | null | undefined) {
  return textOrNull(value)?.replace(/\s+/g, " ").slice(0, 255) ?? "";
}

function hostFromUrl(value: string | null | undefined) {
  const raw = textOrNull(value);
  if (!raw) return null;
  try {
    return new URL(raw).hostname.toLowerCase().replace(/^www\./, "").slice(0, 255);
  } catch {
    return null;
  }
}

function payloadFromUrl(request: Request) {
  const url = new URL(request.url);
  return bodySchema.safeParse({
    site: textOrUndefined(url.searchParams.get("site")),
    websiteId: textOrUndefined(url.searchParams.get("websiteId")),
    event: textOrUndefined(url.searchParams.get("event")),
    type: textOrUndefined(url.searchParams.get("type")),
    ref: textOrNull(url.searchParams.get("ref")),
    referrer: textOrNull(url.searchParams.get("referrer")),
    url: textOrUndefined(url.searchParams.get("url")),
    href: textOrUndefined(url.searchParams.get("href")),
    path: textOrUndefined(url.searchParams.get("path")),
    domain: textOrUndefined(url.searchParams.get("domain")),
    target: textOrUndefined(url.searchParams.get("target")),
  });
}

async function payloadFromBody(request: Request) {
  try {
    const json = await request.json();
    return bodySchema.safeParse(json);
  } catch {
    return payloadFromUrl(request);
  }
}

type ProjectRow = {
  id: string;
  owner_id: string | null;
  organization_id: string | null;
  url: string | null;
  tracker_enabled: boolean | null;
};

const PROJECT_TTL_MS = 30_000;
const projectCache = new TtlCache<ProjectRow | null>(PROJECT_TTL_MS, 5_000);
const PRUNE_EVERY_MS = 5 * 60 * 1000;

async function loadProject(sb: ReturnType<typeof serviceClient>, site: string) {
  const cached = projectCache.get(site);
  if (cached !== undefined) return cached;
  const { data, error } = await sb
    .from("projects")
    .select("id, owner_id, organization_id, url, tracker_enabled")
    .eq("id", site)
    .maybeSingle();
  // A failed read is not a verdict: don't cache it as "no such project".
  if (!error) projectCache.set(site, (data as ProjectRow | null) ?? null);
  return (data as ProjectRow | null) ?? null;
}

/*
 * Every beacon holds a slot until its writes finish; past the cap the beacon
 * is answered 204 at once and not counted (lib/tracker/ingest-guard.ts). This
 * is what bounds the process's memory when the database falls behind: before
 * it, a 150 req/s headless-browser flood left tens of thousands of abandoned
 * requests running and OOM-killed the app every few minutes (2026-12-02).
 */
async function ingest(request: NextRequest, parseBody: boolean) {
  if (!acquireSlot()) return ok(request);
  try {
    return await ingestOne(request, parseBody);
  } finally {
    release();
  }
}

async function ingestOne(request: NextRequest, parseBody: boolean) {
  const parsed = parseBody
    ? await payloadFromBody(request)
    : payloadFromUrl(request);
  if (!parsed.success) return ok(request);

  const site = parsed.data.site ?? parsed.data.websiteId;
  if (!site) return ok(request);

  const event = cleanEvent(parsed.data.event ?? parsed.data.type);
  const eventTarget = cleanTarget(parsed.data.target);
  // stats.js always sends `referrer`, null for a direct visit. Falling back to
  // the beacon's own Referer header there turned every direct visit into
  // "referral:<the site itself>", so only beacons that never send the field
  // (pixel / GET integrations) borrow the header.
  const bodyHasReferrer = parsed.data.ref !== undefined || parsed.data.referrer !== undefined;
  const referrer =
    textOrNull(parsed.data.ref) ??
    textOrNull(parsed.data.referrer) ??
    (bodyHasReferrer ? null : textOrNull(request.headers.get("referer")));
  const pageUrl =
    textOrNull(parsed.data.url) ??
    textOrNull(parsed.data.href) ??
    textOrNull(parsed.data.path) ??
    textOrNull(request.headers.get("referer"));
  const pagePath = cleanPage(pageUrl) ?? "";
  const referrerHost = hostFromUrl(referrer) ?? "";
  const userAgent = request.headers.get("user-agent");

  const sb = serviceClient();

  // Confirm the project exists and has the tracker enabled. We avoid
  // leaking which check failed; 204 either way. Cached briefly (misses too),
  // since every beacon for a site asks the same question.
  const project = await loadProject(sb, site);
  if (!project || !project.tracker_enabled) return ok(request);

  /*
   * Ban / throttle / backoff, before anything is counted.
   *
   * Placed here on purpose: after the project is known (rules are per-project)
   * and before the first rollup write, so a refused agent costs one read and
   * leaves no trace in anyone's numbers. gateAgent never throws and falls open
   * on error -- an analytics beacon that starts refusing real traffic because a
   * counter table hiccuped is a worse outage than one that over-counts.
   */
  const gate = await gateAgent(sb, site, userAgent);
  if (gate.action !== "allow") return refuse(gate);

  const categorized = categorize({ referrer, userAgent, url: pageUrl });

  // Declared actor, before the visitor rollup: a declared agent in a stock
  // Chrome must not be counted as a human visitor. The rule only ever moves a
  // hit toward the bot side (applyDeclaration). No token, or a failed lookup,
  // is simply undeclared.
  const actorToken = actorTokenFrom(request.headers, parsed.data.actor);
  const actor: ResolvedActor | null = actorToken ? await resolveActor(sb, actorToken) : null;
  const declared = applyDeclaration(categorized.bucket, actor?.kind ?? null);
  const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD UTC

  // Visitor rollup: one row per (project, day, visitor id), bumped per beacon.
  // It is the only place the tracker counts people rather than events, and
  // its answer can demote this hit: a visitor past the scripted cap for the
  // day is a driven browser, not a reader, whatever its user agent claims
  // (lib/tracker/scripted.ts). Read before the first counter write so every
  // rollup below lands on the same side. Best-effort: no visitor id, or a
  // failed RPC, leaves the user-agent verdict standing.
  const visitorId = textOrNull(parsed.data.visitorId);
  let touch: VisitorTouch | null = null;
  if (visitorId) {
    try {
      const { data } = await sb.rpc("tracker_touch_visitor", {
        p_project: site,
        p_day: today,
        p_visitor: visitorId.slice(0, 128),
        p_kind: declared.kind,
        p_pageview: event === "pageview",
        p_cap_events: SCRIPTED_CAP_EVENTS,
        p_cap_pageviews: SCRIPTED_CAP_PAGEVIEWS,
        // Only the `engaged` beacon from the human side may mark the visitor;
        // the RPC also refuses it for a row that is, or becomes, a bot.
        p_engaged: engagedFromBeacon(event, declared.kind),
      });
      touch = parseVisitorTouch(data);
    } catch {
      // Silent — the beacon must never fail closed on a counter table.
    }
  }
  const demotion = applyScriptedDemotion(declared.bucket, touch);
  const bucket = demotion.bucket;
  const isAi = demotion.demoted || declared.bucket !== categorized.bucket ? false : categorized.isAi;
  // Which side of the human / bot line this hit counts on. The bucket table
  // carries the whole bucket; the other rollups record only this, so the
  // stats page can split every breakdown, not just the headline.
  const kind = demotion.kind;

  // Per-actor rollup. A declared human that detection (user agent or the
  // scripted cap) still calls a bot is a contradiction: the token is being
  // used by something that does not look like its owner.
  if (actor) {
    try {
      await sb.rpc("tracker_touch_actor", {
        p_project: site,
        p_day: today,
        p_actor: actor.actorId,
        p_declared_kind: actor.kind,
        p_pageview: event === "pageview",
        p_contradiction: actor.kind === "human" && kind === "bot",
      });
    } catch {
      // Silent — the beacon must never fail closed on a counter table.
    }
  }

  // Every daily counter in one round trip (lib/tracker/rollups.ts). It used to
  // be a select plus an update or insert per table, eight calls per beacon.
  const device = parseDevice(userAgent);
  const geo = await lookupGeo(clientIpFromHeaders(request.headers));
  await bumpRollups(sb, {
    project: site,
    day: today,
    bucket,
    kind,
    event,
    pagePath,
    referrerHost,
    eventTarget,
    device: device.deviceType || device.browser || device.os ? device : null,
    geo,
  });

  // Exit-page rollup: move this session's exit marker to the current pageview.
  // Best-effort — analytics writes must never break the beacon response. The
  // stale-session prune is housekeeping, so once per project every few minutes
  // rather than a DELETE on every pageview.
  if (event === "pageview" && parsed.data.sessionId) {
    try {
      await updateExitRollup(sb, site, parsed.data.sessionId, pagePath, today, kind);
      if (shouldRunEvery(`exit:${site}`, PRUNE_EVERY_MS)) await pruneExitSessions(sb, site);
    } catch {
      // Silent — never affect the 204.
    }
  }

  // Write a raw event row for the real-time "active in last 30 min" view.
  // Fire-and-forget — never delays the 204 response — but it holds a slot like
  // any beacon, so background writes cannot pile up without bound either. The
  // 24 h prune runs once per project every few minutes, not on every hit.
  if (acquireSlot()) {
    void (async () => {
      try {
        await sb.from("tracker_events").insert({
          project_id: site,
          event,
          page_path: pagePath,
          referrer_host: referrerHost,
          event_target: eventTarget,
          bucket,
          country_code: geo?.countryCode ?? "",
          country_name: geo?.countryName ?? "",
          city: geo?.city ?? "",
          lat: geo?.lat ?? null,
          lng: geo?.lng ?? null,
          visitor_id: parsed.data.visitorId ?? "",
          session_id: parsed.data.sessionId ?? "",
          // Retained now, truncated by the gate. Without it a dashboard can say a
          // bot came and never which one, which is the question every customer
          // actually asks.
          user_agent: gate.userAgent,
          // Only when declared, so an undeclared beacon never names a column
          // the database may not have yet (deploys run ahead of migrations).
          ...(actor ? { actor_id: actor.actorId } : {}),
        });
        if (shouldRunEvery(`events:${site}`, PRUNE_EVERY_MS)) {
          await sb
            .from("tracker_events")
            .delete()
            .eq("project_id", site)
            .lt("occurred_at", new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString());
        }
      } catch {
        // Silent — analytics writes must never break the beacon response.
      } finally {
        release();
      }
    })();
  }

  // Bounded like the raw event write: under a bot flood this is one insert per
  // hit, and an unbounded pile of them is the same OOM by another route.
  if (bucket.startsWith("bot:") && acquireSlot()) {
    void enqueuePostHogEvent({
      event: isAi ? "ai_bot_detected" : "crawler_detected",
      distinctId: project.organization_id
        ? `org_${project.organization_id}`
        : `project_${site}`,
      orgId: project.organization_id ?? null,
      userId: project.owner_id ?? null,
      domain: hostFromUrl(project.url),
      category: "bot",
      sourceRecordId: `${site}:${today}:${bucket}:${pagePath}:${event}`,
      properties: {
        project_id: site,
        crawler_name: bucket.split(":", 2)[1] ?? "unknown",
        crawler_category: isAi ? "ai_agent" : "crawler",
        user_agent: userAgent,
        path: pagePath || "/",
        method: request.method,
        country: geo?.countryCode ?? null,
        confidence: bucket === "bot:other" ? 0.65 : 0.9,
        action: "observe",
        source_event: event,
      },
    })
      .catch(() => {
        // PostHog delivery is best-effort and must never affect beacons.
      })
      .finally(release);
  }

  return ok(request);
}

export async function OPTIONS(request: NextRequest) {
  return new NextResponse(null, {
    status: 204,
    headers: corsHeaders(request),
  });
}

export async function GET(request: NextRequest) {
  return ingest(request, false);
}

export async function POST(request: NextRequest) {
  return ingest(request, true);
}
