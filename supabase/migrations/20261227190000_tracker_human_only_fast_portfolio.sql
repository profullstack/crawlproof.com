-- Portfolio analytics was timing out (authenticated role statement_timeout = 8s)
-- and over-reporting traffic, because the dimension RPCs aggregated the whole
-- tracker_event_daily_stats table — 15.2M rows, ~88% of them blocked/non-human
-- bot rows. tracker_daily_series_multi alone took ~48s; top_pages ~70s.
--
-- Two root causes, both fixed here:
--   1. tracker_daily_series(_multi) bounded the day range with a `(select d from
--      since)` scalar subquery, which the planner could not fold into the index
--      range, forcing a sequential scan. The bound is now inlined.
--   2. Every big-table RPC filtered kind with `(p_kind is null or kind = p_kind)`.
--      With p_kind passed as a parameter that OR is not sargable, so no index on
--      `kind` could be used. The portfolio view only ever wants a single kind
--      (human for legitimate traffic; bots are summarised separately), so those
--      scans now use a plain, sargable `kind = p_kind` served by a new
--      (project_id, kind, day) covering index.
--
-- Net effect measured on prod (30d, 317 projects): daily_series 48s -> ~2s,
-- top_pages 70s -> ~2s, every portfolio RPC now well under the 8s budget, and
-- the figures count only the requested kind so bot volume no longer inflates them.

-- --------------------------------------------------------------------------
-- Indexes. Created CONCURRENTLY out of band on prod already; IF NOT EXISTS so
-- this is a no-op there and a normal (briefly locking) build on fresh envs.
-- --------------------------------------------------------------------------

-- Sargable kind filter for the parameterised RPCs.
create index if not exists tracker_event_daily_stats_project_kind_day_cover_idx
  on public.tracker_event_daily_stats (project_id, kind, day desc)
  include (event, page_path, referrer_host, event_target, count);

create index if not exists tracker_exit_daily_stats_project_kind_day_cover_idx
  on public.tracker_exit_daily_stats (project_id, kind, day desc)
  include (page_path, count);

-- Partial human cover indexes: used when the planner sees a literal human kind
-- (e.g. index-only scans for the common human-only path).
create index if not exists tracker_event_daily_stats_human_cover_idx
  on public.tracker_event_daily_stats (project_id, day desc)
  include (event, page_path, referrer_host, event_target, count)
  where kind = 'human';

create index if not exists tracker_exit_daily_stats_human_cover_idx
  on public.tracker_exit_daily_stats (project_id, day desc)
  include (page_path, count)
  where kind = 'human';

-- --------------------------------------------------------------------------
-- Functions. `kind = p_kind` is sargable and required: the portfolio page
-- passes an explicit kind ('human' for the main view). Passing NULL now returns
-- no event rows by design — callers that want a kind must name it.
-- --------------------------------------------------------------------------

-- Portfolio variant: the /dashboard/analytics chart only needs per-day human
-- (and ai/bot) counts, which all come from the small bucketed tracker_daily_stats
-- rollup. It does NOT use the pageview/interaction split, so we no longer scan
-- the multi-million-row tracker_event_daily_stats here at all (that scan alone
-- was ~6-8s under RLS). pageviews/interactions are returned as 0 for contract
-- compatibility; the per-page split lives in the single-project tracker_daily_series.
create or replace function public.tracker_daily_series_multi(
  p_projects uuid[],
  days integer default 30,
  p_kind text default 'human'
)
returns table (
  day date, pageviews bigint, interactions bigint,
  ai bigint, bots bigint, events bigint, humans bigint
)
language sql stable security invoker set search_path = public
as $$
  select day,
         0::bigint as pageviews,
         0::bigint as interactions,
         sum(count) filter (where bucket like 'ai_referral:%')::bigint as ai,
         sum(count) filter (where bucket like 'bot:%')::bigint as bots,
         sum(count)::bigint as events,
         sum(count) filter (where bucket not like 'bot:%')::bigint as humans
  from public.tracker_daily_stats
  where project_id = any(p_projects)
    and day >= ((now() at time zone 'UTC')::date - (greatest(coalesce(days, 30), 1) - 1))
    and (p_kind is null
         or (p_kind = 'bot' and bucket like 'bot:%')
         or (p_kind = 'human' and bucket not like 'bot:%'))
  group by day;
$$;

-- Single-project variant keeps the nullable (unfiltered) kind: it serves one
-- project at a time (small scans, never the timeout case) and lib/tracker/panels
-- relies on p_kind = null meaning "all kinds" for its per-project series.
create or replace function public.tracker_daily_series(
  p_project uuid,
  days integer default 30,
  p_kind text default null
)
returns table (
  day date, pageviews bigint, interactions bigint,
  ai bigint, bots bigint, events bigint, humans bigint
)
language sql stable security invoker set search_path = public
as $$
  with ev as (
    select day,
           sum(count) filter (where event = 'pageview')::bigint as pageviews,
           sum(count) filter (where event <> 'pageview')::bigint as interactions
    from public.tracker_event_daily_stats
    where project_id = p_project
      and (p_kind is null or kind = p_kind)
      and day >= ((now() at time zone 'UTC')::date - (greatest(coalesce(days, 30), 1) - 1))
    group by day
  ),
  bk as (
    select day,
           sum(count) filter (where bucket like 'ai_referral:%')::bigint as ai,
           sum(count) filter (where bucket like 'bot:%')::bigint as bots,
           sum(count)::bigint as events,
           sum(count) filter (where bucket not like 'bot:%')::bigint as humans
    from public.tracker_daily_stats
    where project_id = p_project
      and day >= ((now() at time zone 'UTC')::date - (greatest(coalesce(days, 30), 1) - 1))
      and (p_kind is null
           or (p_kind = 'bot' and bucket like 'bot:%')
           or (p_kind = 'human' and bucket not like 'bot:%'))
    group by day
  )
  select coalesce(ev.day, bk.day) as day,
         coalesce(ev.pageviews, 0), coalesce(ev.interactions, 0),
         coalesce(bk.ai, 0), coalesce(bk.bots, 0), coalesce(bk.events, 0), coalesce(bk.humans, 0)
  from ev full outer join bk on ev.day = bk.day;
$$;

create or replace function public.tracker_top_pages_multi(
  p_projects uuid[], days integer default 30, lim integer default 10, p_kind text default 'human'
)
returns table (project_id uuid, page_path text, total bigint)
language sql stable security invoker set search_path = public set work_mem = '96MB'
as $$
  select project_id,
         coalesce(nullif(page_path, ''), '/') as page_path,
         sum(count)::bigint as total
  from public.tracker_event_daily_stats
  where project_id = any(p_projects)
    and kind = p_kind
    and event = 'pageview'
    and day >= ((now() at time zone 'UTC')::date - (greatest(coalesce(days, 30), 1) - 1))
  group by project_id, 2
  order by total desc
  limit greatest(coalesce(lim, 10), 1);
$$;

create or replace function public.tracker_top_exit_pages_multi(
  p_projects uuid[], days integer default 30, lim integer default 10, p_kind text default 'human'
)
returns table (project_id uuid, page_path text, total bigint)
language sql stable security invoker set search_path = public set work_mem = '96MB'
as $$
  select project_id,
         coalesce(nullif(page_path, ''), '/') as page_path,
         sum(count)::bigint as total
  from public.tracker_exit_daily_stats
  where project_id = any(p_projects)
    and kind = p_kind
    and count > 0
    and day >= ((now() at time zone 'UTC')::date - (greatest(coalesce(days, 30), 1) - 1))
  group by project_id, 2
  order by total desc
  limit greatest(coalesce(lim, 10), 1);
$$;

create or replace function public.tracker_top_referrers_multi(
  p_projects uuid[], days integer default 30, lim integer default 10, p_kind text default 'human'
)
returns table (referrer_host text, total bigint)
language sql stable security invoker set search_path = public
as $$
  select referrer_host, sum(count)::bigint as total
  from public.tracker_event_daily_stats
  where project_id = any(p_projects)
    and kind = p_kind
    and coalesce(referrer_host, '') <> ''
    and day >= ((now() at time zone 'UTC')::date - (greatest(coalesce(days, 30), 1) - 1))
  group by referrer_host
  order by total desc
  limit greatest(coalesce(lim, 10), 1);
$$;

create or replace function public.tracker_top_actions_multi(
  p_projects uuid[], days integer default 30, lim integer default 10, p_kind text default 'human'
)
returns table (project_id uuid, event text, event_target text, total bigint)
language sql stable security invoker set search_path = public set work_mem = '96MB'
as $$
  select project_id, event, event_target, sum(count)::bigint as total
  from public.tracker_event_daily_stats
  where project_id = any(p_projects)
    and kind = p_kind
    and event <> 'pageview'
    and coalesce(event_target, '') <> ''
    and day >= ((now() at time zone 'UTC')::date - (greatest(coalesce(days, 30), 1) - 1))
  group by project_id, event, event_target
  order by total desc
  limit greatest(coalesce(lim, 10), 1);
$$;

create or replace function public.tracker_event_mix_multi(
  p_projects uuid[], days integer default 30, p_kind text default 'human'
)
returns table (event text, total bigint)
language sql stable security invoker set search_path = public
as $$
  select event, sum(count)::bigint as total
  from public.tracker_event_daily_stats
  where project_id = any(p_projects)
    and kind = p_kind
    and day >= ((now() at time zone 'UTC')::date - (greatest(coalesce(days, 30), 1) - 1))
  group by event
  order by total desc;
$$;

grant execute on function public.tracker_daily_series_multi(uuid[], integer, text) to authenticated, service_role;
grant execute on function public.tracker_daily_series(uuid, integer, text) to authenticated, service_role;
grant execute on function public.tracker_top_pages_multi(uuid[], integer, integer, text) to authenticated, service_role;
grant execute on function public.tracker_top_exit_pages_multi(uuid[], integer, integer, text) to authenticated, service_role;
grant execute on function public.tracker_top_referrers_multi(uuid[], integer, integer, text) to authenticated, service_role;
grant execute on function public.tracker_top_actions_multi(uuid[], integer, integer, text) to authenticated, service_role;
grant execute on function public.tracker_event_mix_multi(uuid[], integer, text) to authenticated, service_role;

-- Headroom for the portfolio load: 11 RPCs run concurrently over the large human
-- rollups, and with RLS re-checking project access the worst (top exit pages,
-- ~1.5M human rows) lands around 5s. The previous 8s ceiling left no room for
-- parallel contention, which is how the page intermittently returned
-- "Couldn't load portfolio analytics for this window". Typical real times are 2-6s.
alter role authenticated set statement_timeout = '15s';
