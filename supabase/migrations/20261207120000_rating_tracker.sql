-- Domain Rating tracker (/rating, /dashboard/rating).
--
-- rating_domains / rating_snapshots hold ONE measurement per domain per day,
-- shared by every account that tracks it and by anonymous checks on /rating,
-- so a popular domain costs one round of lookups a day however many people
-- watch it. rating_tracks is the per-account part: which domains, the goal,
-- alerts, the public listing and the pay-as-you-go advanced period.
--
-- Money: the first 6 domains per account are free (basic). Every other domain,
-- and any domain that wants the advanced features, costs 1 credit per 30 days,
-- spent through consume_credit like every other metered feature. Nothing
-- renews without credits: an unpaid advanced domain drops back to basic or
-- pauses. Keep the numbers in step with lib/rating/core.ts.

create table if not exists public.rating_domains (
  domain text primary key,
  dr numeric(5,1),
  open_score integer,
  tranco_rank integer,
  wiki_links integer,
  hn_stories integer,
  github_repos integer,
  evidence jsonb not null default '{}'::jsonb,
  checked_at timestamptz,
  github_checked_at timestamptz,
  -- Admin switch: keep a domain out of the public leaderboard and directory.
  hidden boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.rating_snapshots (
  domain text not null references public.rating_domains(domain) on delete cascade,
  day date not null,
  dr numeric(5,1),
  open_score integer,
  tranco_rank integer,
  wiki_links integer,
  hn_stories integer,
  github_repos integer,
  primary key (domain, day)
);

create table if not exists public.rating_tracks (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  domain text not null references public.rating_domains(domain) on delete cascade,
  tier text not null default 'basic' check (tier in ('basic', 'advanced')),
  paid_until timestamptz,
  goal integer check (goal between 1 and 100),
  notify boolean not null default true,
  listed boolean not null default false,
  last_notified numeric(5,1),
  last_notified_source text,
  active boolean not null default true,
  paused_reason text,
  created_at timestamptz not null default now(),
  unique (owner_id, domain)
);
create index if not exists rating_tracks_owner on public.rating_tracks (owner_id);
create index if not exists rating_tracks_domain on public.rating_tracks (domain) where active;
create index if not exists rating_tracks_renewal on public.rating_tracks (paid_until) where tier = 'advanced';
create index if not exists rating_tracks_listed on public.rating_tracks (domain) where listed and active;

create table if not exists public.rating_prefs (
  owner_id uuid primary key references public.profiles(id) on delete cascade,
  weekly_recap boolean not null default true,
  last_recap_at timestamptz
);

alter table public.rating_domains enable row level security;
alter table public.rating_snapshots enable row level security;
alter table public.rating_tracks enable row level security;
alter table public.rating_prefs enable row level security;

drop policy if exists "own rating tracks" on public.rating_tracks;
create policy "own rating tracks" on public.rating_tracks
  for select using (owner_id = auth.uid());
drop policy if exists "own rating prefs" on public.rating_prefs;
create policy "own rating prefs" on public.rating_prefs
  for select using (owner_id = auth.uid());

-- Everything is read and written by server routes with the service role.
revoke all on public.rating_domains from anon, authenticated;
revoke all on public.rating_snapshots from anon, authenticated;
revoke all on public.rating_prefs from anon;
revoke all on public.rating_tracks from anon;
revoke insert, update, delete on public.rating_tracks from authenticated;
revoke insert, update, delete on public.rating_prefs from authenticated;

-- Domains with at least one active tracker that have not been measured since
-- p_before, stalest first. One statement, so the refresher does not page
-- through every track to find its work.
create or replace function public.rating_due_domains(p_before timestamptz, p_limit integer default 100)
returns table (domain text, github_checked_at timestamptz)
language sql
stable
set search_path to 'public'
as $function$
  select d.domain, d.github_checked_at
  from public.rating_domains d
  where (d.checked_at is null or d.checked_at < p_before)
    and exists (select 1 from public.rating_tracks t where t.domain = d.domain and t.active)
  order by d.checked_at asc nulls first
  limit greatest(1, least(p_limit, 500));
$function$;
revoke execute on function public.rating_due_domains(timestamptz, integer) from public, anon, authenticated;
grant execute on function public.rating_due_domains(timestamptz, integer) to service_role;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'crawlproof-rating-refresh') then
    perform cron.unschedule('crawlproof-rating-refresh');
  end if;
end $$;

select cron.schedule(
  'crawlproof-rating-refresh',
  '7,22,37,52 * * * *',
  $$
  select net.http_post(
    url := (select value from public.cron_config where key = 'site_url') || '/api/cron/rating-refresh',
    headers := jsonb_build_object(
      'content-type', 'application/json',
      'x-cron-secret', (select value from public.cron_config where key = 'cron_secret')
    ),
    body := '{}'::jsonb
  );
  $$
);
