import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * The four per-beacon daily counters (bucket, event, device, geo) in one call.
 *
 * tracker_bump_rollups (supabase/migrations/20261202170000_tracker_bump_rollups.sql)
 * increments all four with INSERT .. ON CONFLICT DO UPDATE: one PostgREST round
 * trip instead of a select and an update/insert per table, and no lost updates
 * on busy rows. A plain PostgREST upsert (resolution=merge-duplicates) cannot
 * do this: it overwrites `count`, it does not add to it.
 *
 * Deploys can run ahead of migrations, so if the function is missing the old
 * read-then-write path runs instead, and the RPC is retried a few minutes later.
 */

export interface RollupInput {
  project: string;
  day: string;
  bucket: string;
  kind: string;
  event: string;
  pagePath: string;
  referrerHost: string;
  eventTarget: string;
  device: { deviceType: string; browser: string; os: string } | null;
  geo: {
    countryCode: string;
    countryName: string;
    regionCode: string;
    regionName: string;
    city: string;
    timezone: string;
  } | null;
}

const RPC_RETRY_MS = 5 * 60 * 1000;
let rpcMissingUntil = 0;

type Sb = SupabaseClient<any>;

function isMissingFunction(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  return (
    error.code === "PGRST202" ||
    error.code === "42883" ||
    /could not find the function/i.test(error.message ?? "")
  );
}

export async function bumpRollups(sb: Sb, input: RollupInput): Promise<void> {
  if (Date.now() >= rpcMissingUntil) {
    const { error } = await sb.rpc("tracker_bump_rollups", {
      p_project: input.project,
      p_day: input.day,
      p_bucket: input.bucket,
      p_kind: input.kind,
      p_event: input.event,
      p_page_path: input.pagePath,
      p_referrer_host: input.referrerHost,
      p_event_target: input.eventTarget,
      p_device: Boolean(input.device),
      p_device_type: input.device?.deviceType ?? "",
      p_browser: input.device?.browser ?? "",
      p_os: input.device?.os ?? "",
      p_geo: Boolean(input.geo),
      p_country_code: input.geo?.countryCode ?? "",
      p_country_name: input.geo?.countryName ?? "",
      p_region_code: input.geo?.regionCode ?? "",
      p_region_name: input.geo?.regionName ?? "",
      p_city: input.geo?.city ?? "",
      p_timezone: input.geo?.timezone ?? "",
    });
    if (!isMissingFunction(error)) return;
    rpcMissingUntil = Date.now() + RPC_RETRY_MS;
  }
  await legacyBump(sb, input);
}

/** Test seam. */
export function resetRollupRpcState(): void {
  rpcMissingUntil = 0;
}

async function bumpOne(
  sb: Sb,
  table: string,
  key: Record<string, string>,
  extra: Record<string, string> = {},
): Promise<void> {
  let q = sb.from(table).select("count");
  for (const [k, v] of Object.entries(key)) q = q.eq(k, v);
  const { data: existing } = await q.maybeSingle();
  if (existing) {
    let u = sb
      .from(table)
      .update({ ...extra, count: (existing.count ?? 0) + 1, updated_at: new Date().toISOString() });
    for (const [k, v] of Object.entries(key)) u = u.eq(k, v);
    await u;
  } else {
    await sb.from(table).insert({ ...key, ...extra, count: 1 });
  }
}

async function legacyBump(sb: Sb, i: RollupInput): Promise<void> {
  const base = { project_id: i.project, day: i.day };
  await bumpOne(sb, "tracker_daily_stats", { ...base, bucket: i.bucket });
  await bumpOne(sb, "tracker_event_daily_stats", {
    ...base,
    event: i.event,
    page_path: i.pagePath,
    referrer_host: i.referrerHost,
    event_target: i.eventTarget,
    kind: i.kind,
  });
  if (i.device) {
    await bumpOne(sb, "tracker_device_daily_stats", {
      ...base,
      device_type: i.device.deviceType,
      browser: i.device.browser,
      os: i.device.os,
      kind: i.kind,
    });
  }
  if (i.geo) {
    await bumpOne(
      sb,
      "tracker_geo_daily_stats",
      {
        ...base,
        country_code: i.geo.countryCode,
        region_code: i.geo.regionCode,
        city: i.geo.city,
        timezone: i.geo.timezone,
        kind: i.kind,
      },
      { country_name: i.geo.countryName, region_name: i.geo.regionName },
    );
  }
}
