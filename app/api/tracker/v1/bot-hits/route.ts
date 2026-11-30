// /api/tracker/v1/bot-hits — server-side bot counts from a site's own gateway.
//
//   POST { site, hits: [{ bucket: "bot:swarm", path: "/i/123", count: 40 }] }
//
// With a full-access bearer token, `site` is any of the owner's projects (id,
// hostname or name). Without one it is like the beacon, which is anonymous
// too: `site` must be a tracker-enabled project's id or hostname, and a call
// carries at most ANON_MAX_TOTAL hits. Either way only `bot:` buckets and the
// fixed `x402:` funnel events (lib/tracker/botHits.ts X402_EVENTS) are
// accepted, so the worst a forged call can do is what a forged beacon with a
// GPTBot user agent already does: add to a bot count or an event count. It
// cannot invent people: x402 events never reach tracker_daily_stats.

import { NextResponse, type NextRequest } from "next/server";

import { serviceClient } from "@/lib/supabase/service";
import { authenticateBearer } from "@/lib/sp/apiAuth";
import { resolveProject } from "@/lib/tracker/apiStats";
import { ANON_MAX_TOTAL, isX402Bucket, parseBotHits, resolveTrackedSite } from "@/lib/tracker/botHits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Body is not JSON." }, { status: 400 });
  }
  const parsed = parseBotHits(body);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });

  const sb = serviceClient();
  let site: string;
  if (req.headers.get("authorization")) {
    const auth = await authenticateBearer(req);
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const resolved = await resolveProject(sb, auth.userId, parsed.site);
    if (!resolved.ok) return NextResponse.json({ error: resolved.error }, { status: resolved.status });
    site = resolved.project.id;
  } else {
    const sum = parsed.hits.reduce((a, h) => a + h.count, 0);
    if (sum > ANON_MAX_TOTAL) {
      return NextResponse.json({ error: `At most ${ANON_MAX_TOTAL} hits per call without a token.` }, { status: 413 });
    }
    const found = parsed.site ? await resolveTrackedSite(sb, parsed.site) : null;
    if (!found) return NextResponse.json({ error: "Unknown or untracked site." }, { status: 404 });
    site = found;
  }
  const today = new Date().toISOString().slice(0, 10);

  const buckets = new Map<string, number>();
  for (const h of parsed.hits) {
    // x402 funnel events are counted as events only (below), never as visits.
    if (isX402Bucket(h.bucket)) continue;
    buckets.set(h.bucket, (buckets.get(h.bucket) ?? 0) + h.count);
  }

  for (const [bucket, count] of buckets) {
    const { data: existing } = await sb
      .from("tracker_daily_stats")
      .select("count")
      .eq("project_id", site)
      .eq("day", today)
      .eq("bucket", bucket)
      .maybeSingle();
    if (existing) {
      await sb
        .from("tracker_daily_stats")
        .update({ count: (existing.count ?? 0) + count, updated_at: new Date().toISOString() })
        .eq("project_id", site)
        .eq("day", today)
        .eq("bucket", bucket);
    } else {
      await sb.from("tracker_daily_stats").insert({ project_id: site, day: today, bucket, count });
    }
  }

  const x402 = new Map<string, number>();
  for (const h of parsed.hits) {
    // A bot hit is a bot pageview. An x402 event is an event named after its
    // bucket with the path as its target, so it shows under Actions too.
    const funnel = isX402Bucket(h.bucket);
    if (funnel) x402.set(h.bucket, (x402.get(h.bucket) ?? 0) + h.count);
    const match = funnel
      ? { project_id: site, day: today, event: h.bucket, page_path: h.path, referrer_host: "", event_target: h.path, kind: "bot" }
      : { project_id: site, day: today, event: "pageview", page_path: h.path, referrer_host: "", event_target: "", kind: "bot" };
    const { data: existing } = await sb.from("tracker_event_daily_stats").select("count").match(match).maybeSingle();
    if (existing) {
      await sb
        .from("tracker_event_daily_stats")
        .update({ count: (existing.count ?? 0) + h.count, updated_at: new Date().toISOString() })
        .match(match);
    } else {
      await sb.from("tracker_event_daily_stats").insert({ ...match, count: h.count });
    }
  }

  const total = [...buckets.values(), ...x402.values()].reduce((a, b) => a + b, 0);
  return NextResponse.json({
    ok: true,
    site,
    recorded: total,
    buckets: Object.fromEntries(buckets),
    events: Object.fromEntries(x402),
  });
}
