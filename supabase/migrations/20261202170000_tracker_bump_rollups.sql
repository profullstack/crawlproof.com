-- One round trip for every per-beacon counter.
--
-- /api/track used to read-then-write each of the four daily rollups
-- (bucket, event, device, geo): eight PostgREST calls per beacon, and a
-- lost-update race on every busy row. Under a 150 req/s headless-browser flood
-- (2026-12-02) those calls queued behind each other, requests piled up in the
-- app until its 3 GiB cgroup OOM-killed it every 6-10 minutes, and PostgREST
-- burned half the box. This does the same four increments atomically with
-- INSERT .. ON CONFLICT DO UPDATE in a single call.
--
-- Empty strings mean "skip": a beacon with no parsed device skips the device
-- rollup (p_device = false), no geo skips the geo rollup (p_geo = false),
-- exactly as the route did before.

create or replace function public.tracker_bump_rollups(
  p_project uuid,
  p_day date,
  p_bucket text,
  p_kind text,
  p_event text,
  p_page_path text,
  p_referrer_host text,
  p_event_target text,
  p_device boolean,
  p_device_type text,
  p_browser text,
  p_os text,
  p_geo boolean,
  p_country_code text,
  p_country_name text,
  p_region_code text,
  p_region_name text,
  p_city text,
  p_timezone text
)
returns void
language plpgsql
volatile
security invoker
set search_path = public
as $$
begin
  insert into public.tracker_daily_stats as t (project_id, day, bucket, count)
  values (p_project, p_day, p_bucket, 1)
  on conflict (project_id, day, bucket)
  do update set count = t.count + 1, updated_at = now();

  insert into public.tracker_event_daily_stats as t
    (project_id, day, event, page_path, referrer_host, event_target, kind, count)
  values (p_project, p_day, p_event, p_page_path, p_referrer_host, p_event_target, p_kind, 1)
  on conflict (project_id, day, event, page_path, referrer_host, event_target, kind)
  do update set count = t.count + 1, updated_at = now();

  if p_device then
    insert into public.tracker_device_daily_stats as t
      (project_id, day, device_type, browser, os, kind, count)
    values (p_project, p_day, p_device_type, p_browser, p_os, p_kind, 1)
    on conflict (project_id, day, device_type, browser, os, kind)
    do update set count = t.count + 1, updated_at = now();
  end if;

  if p_geo then
    insert into public.tracker_geo_daily_stats as t
      (project_id, day, country_code, country_name, region_code, region_name, city, timezone, kind, count)
    values (p_project, p_day, p_country_code, p_country_name, p_region_code, p_region_name, p_city, p_timezone, p_kind, 1)
    on conflict (project_id, day, country_code, region_code, city, timezone, kind)
    do update set
      count = t.count + 1,
      country_name = excluded.country_name,
      region_name = excluded.region_name,
      updated_at = now();
  end if;
end;
$$;

revoke all on function public.tracker_bump_rollups(uuid, date, text, text, text, text, text, text, boolean, text, text, text, boolean, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.tracker_bump_rollups(uuid, date, text, text, text, text, text, text, boolean, text, text, text, boolean, text, text, text, text, text, text) to service_role;
