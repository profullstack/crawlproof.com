-- Conversions: a default-on module of the drop-in tracker (/stats.js).
--
-- At the moment a visitor has accomplished something useful it offers ONE next
-- step: a paid upgrade, a claim, or a referral that earns ad credit. Money rules
-- live here, in functions that lock the rows they change, so a replayed webhook,
-- two workers or a crash between steps can never move a balance twice.
--
-- What is reused rather than duplicated:
--   * profiles.ad_bonus_credits IS the promotional balance. It is already ad-only,
--     spent first and never turned into publisher cash (see ad_charge_click).
--     cv_rewards tracks which part of it came from a referral, so that part can
--     expire or be reversed; it is never a second spendable balance.
--   * 1 credit = 5 cents of ad spend (lib/ads/pricing CREDIT_CENTS).
--
-- Additive and idempotent. Nothing pays out until an operator gives a program a
-- budget and sets it active: the seeded program starts 'draft' with budget 0.
-- Apply one file at a time by hand (prod history diverged), not `db push`.
-- Undo: supabase/rollback/20270101180000_conversions.down.sql

set lock_timeout = '5s';

alter table public.projects
  add column if not exists conversions_enabled boolean not null default true,
  add column if not exists conversions_enabled_at timestamptz,
  add column if not exists conversions_last_load_at timestamptz;

-- ── operator controls ──────────────────────────────────────────────────────
-- One row per paused thing. scope global/key '*' stops every new offer.
create table if not exists public.cv_controls (
  scope text not null check (scope in ('global','host','offer','partner','program','rail')),
  key text not null check (length(key) between 1 and 200),
  paused boolean not null default true,
  reason text,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  primary key (scope, key)
);

create table if not exists public.cv_audit (
  id bigserial primary key,
  at timestamptz not null default now(),
  actor uuid,
  action text not null,
  target text not null,
  before jsonb,
  after jsonb,
  reason text
);

-- ── hosts ──────────────────────────────────────────────────────────────────
-- Only hosts listed here can show anything. A customer's site is never added
-- without explicit enrolment, so unrelated projects get no promotions.
create table if not exists public.cv_hosts (
  host text primary key check (host = lower(host) and host !~ '[/:]'),
  project_id uuid references public.projects(id) on delete set null,
  canonical_host text,
  enrolled boolean not null default false,
  mode text not null default 'observe' check (mode in ('off','observe','pilot','expand')),
  cohort text,
  sensitive boolean not null default false,
  routes jsonb not null default '[]'::jsonb,
  policy_version integer not null default 1,
  disposition text,
  verified_at timestamptz,
  last_health_at timestamptz,
  updated_at timestamptz not null default now()
);
create index if not exists cv_hosts_project on public.cv_hosts (project_id);

-- ── programs, merchants, destinations ──────────────────────────────────────
create table if not exists public.cv_programs (
  id text primary key,
  name text not null,
  status text not null default 'draft' check (status in ('draft','active','paused','ended')),
  sandbox boolean not null default false,
  policy_version integer not null default 1,
  terms text not null,
  reward_cents integer not null check (reward_cents > 0 and reward_cents % 5 = 0),
  min_order_cents integer not null check (min_order_cents > 0),
  hold_days integer not null default 14 check (hold_days >= 14),
  risk_days integer not null default 0 check (risk_days >= 0),
  window_days integer not null default 30 check (window_days between 1 and 90),
  expiry_days integer not null default 90 check (expiry_days between 1 and 365),
  budget_cents integer not null default 0 check (budget_cents >= 0),
  daily_cents integer not null default 0 check (daily_cents >= 0),
  monthly_cents integer not null default 0 check (monthly_cents >= 0),
  per_referrer_cents integer not null default 0 check (per_referrer_cents >= 0),
  updated_at timestamptz not null default now()
);

create table if not exists public.cv_merchants (
  id text primary key,
  name text not null,
  project_id uuid references public.projects(id) on delete set null,
  program_id text references public.cv_programs(id),
  sandbox boolean not null default false,
  active boolean not null default true,
  -- Products whose first purchase counts. Anything else (deposits, top-ups,
  -- donations, renewals) is recorded as a sale and never earns a reward.
  eligible_products text[] not null default '{}',
  key_version integer not null default 1
);

create table if not exists public.cv_destinations (
  key text primary key,
  merchant_id text not null references public.cv_merchants(id),
  label text not null,
  url text not null check (url ~ '^https://'),
  active boolean not null default true
);

-- ── offers and experiments ─────────────────────────────────────────────────
create table if not exists public.cv_offers (
  id text primary key,
  kind text not null check (kind in ('upgrade','complement','referral','claim','cashback','retry')),
  status text not null default 'draft' check (status in ('draft','active','paused')),
  title text not null check (length(title) <= 120),
  body text not null check (length(body) <= 280),
  cta text not null check (length(cta) <= 40),
  terms text check (length(terms) <= 400),
  sponsored boolean not null default false,
  action_url text not null check (action_url ~ '^https://'),
  price_cents integer,
  price_source text,
  hosts text[] not null default '{}',
  routes text[] not null default '{}',
  slot text,
  rank integer not null default 100,
  daily_cap integer,
  starts_at timestamptz,
  ends_at timestamptz,
  program_id text references public.cv_programs(id),
  partner_id text,
  updated_at timestamptz not null default now()
);

create table if not exists public.cv_experiments (
  id text primary key,
  offer_id text not null references public.cv_offers(id) on delete cascade,
  status text not null default 'running' check (status in ('running','stopped')),
  control_pct integer not null default 50 check (control_pct between 0 and 100),
  min_detectable_pct numeric,
  sample_per_arm integer,
  attribution_days integer not null default 7,
  starts_at timestamptz not null default now(),
  ends_at timestamptz
);
create unique index if not exists cv_experiments_one_running
  on public.cv_experiments (offer_id) where status = 'running';

-- ── decisions and events (raw rows live 30 days, cv_daily keeps the counts) ─
create table if not exists public.cv_decisions (
  id uuid primary key default gen_random_uuid(),
  at timestamptz not null default now(),
  project_id uuid not null references public.projects(id) on delete cascade,
  host text not null,
  session_hash text not null,
  route_key text not null,
  offer_id text,
  experiment_id text,
  variant text not null default 'none' check (variant in ('none','treatment','control')),
  mode text not null,
  outcome text not null check (outcome in ('eligible','suppressed')),
  reason text,
  device text
);
create unique index if not exists cv_decisions_once
  on public.cv_decisions (project_id, session_hash, coalesce(offer_id, ''), outcome);
create index if not exists cv_decisions_at on public.cv_decisions (at);

create table if not exists public.cv_events (
  project_id uuid not null references public.projects(id) on delete cascade,
  event_id text not null check (length(event_id) between 8 and 80),
  decision_id uuid,
  at timestamptz not null default now(),
  type text not null,
  host text,
  offer_id text,
  variant text,
  device text,
  reason text,
  primary key (project_id, event_id)
);
create index if not exists cv_events_at on public.cv_events (at);

create table if not exists public.cv_daily (
  day date not null,
  project_id uuid not null references public.projects(id) on delete cascade,
  host text not null default '',
  offer_id text not null default '',
  variant text not null default 'none',
  device text not null default '',
  metric text not null,
  n bigint not null default 0,
  cents bigint not null default 0,
  primary key (day, project_id, host, offer_id, variant, device, metric)
);

-- ── referrals ──────────────────────────────────────────────────────────────
-- Keyed hashes of a referrer's own verified addresses, to refuse self-referral.
create table if not exists public.cv_identities (
  user_id uuid not null references auth.users(id) on delete cascade,
  buyer_key text not null,
  primary key (user_id, buyer_key)
);

create table if not exists public.cv_links (
  code text primary key check (code ~ '^[A-Za-z0-9]{10,32}$'),
  program_id text not null references public.cv_programs(id),
  owner_id uuid not null references auth.users(id) on delete cascade,
  destination_key text not null references public.cv_destinations(key),
  policy_version integer not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  revoked_at timestamptz
);
create index if not exists cv_links_owner on public.cv_links (owner_id);

create table if not exists public.cv_tokens (
  token_hash text primary key,
  code text not null references public.cv_links(code) on delete cascade,
  merchant_id text not null references public.cv_merchants(id),
  expires_at timestamptz not null,
  used_at timestamptz
);
create index if not exists cv_tokens_expiry on public.cv_tokens (expires_at);

create table if not exists public.cv_referrals (
  id uuid primary key default gen_random_uuid(),
  program_id text not null references public.cv_programs(id),
  code text not null references public.cv_links(code) on delete cascade,
  referrer_id uuid not null references auth.users(id) on delete cascade,
  merchant_id text not null references public.cv_merchants(id),
  buyer_key text,
  status text not null default 'visited'
    check (status in ('visited','reserved','review','rewarded','rejected','expired')),
  reason text,
  policy jsonb not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
-- The first accepted referral owns the buyer; a later one cannot take them over.
create unique index if not exists cv_referrals_one_buyer
  on public.cv_referrals (program_id, buyer_key)
  where buyer_key is not null and status in ('reserved','review','rewarded');
create index if not exists cv_referrals_referrer on public.cv_referrals (referrer_id, created_at desc);

create table if not exists public.cv_reservations (
  referral_id uuid primary key references public.cv_referrals(id) on delete cascade,
  program_id text not null references public.cv_programs(id),
  referrer_id uuid not null,
  amount_cents integer not null check (amount_cents > 0),
  status text not null default 'held' check (status in ('held','consumed','released')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index if not exists cv_reservations_program on public.cv_reservations (program_id, status, created_at);

-- ── orders (one canonical row per merchant order) ──────────────────────────
create table if not exists public.cv_orders (
  merchant_id text not null references public.cv_merchants(id),
  order_id text not null check (length(order_id) between 1 and 200),
  buyer_key text,
  prior_orders integer,
  product text,
  currency text,
  eligible_cents integer not null default 0 check (eligible_cents >= 0),
  refunded_cents integer not null default 0 check (refunded_cents >= 0),
  referral_id uuid references public.cv_referrals(id) on delete set null,
  decision_id uuid,
  offer_id text,
  experiment_id text,
  variant text,
  internal boolean not null default false,
  status text not null default 'created' check (status in ('created','failed','settled')),
  outcome text,
  occurred_at timestamptz,
  created_at timestamptz not null default now(),
  settled_at timestamptz,
  fulfilled_at timestamptz,
  primary key (merchant_id, order_id)
);

-- Persisted before the sender is answered; processed after, with retries.
create table if not exists public.cv_order_events (
  id bigserial primary key,
  merchant_id text not null references public.cv_merchants(id),
  event_id text not null check (length(event_id) between 1 and 200),
  payload jsonb not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  attempts integer not null default 0,
  error text,
  unique (merchant_id, event_id)
);
create index if not exists cv_order_events_todo on public.cv_order_events (id) where processed_at is null;

create table if not exists public.cv_refunds (
  merchant_id text not null,
  refund_id text not null check (length(refund_id) between 1 and 200),
  order_id text not null,
  amount_cents integer not null check (amount_cents > 0),
  created_at timestamptz not null default now(),
  -- Per order: a person types some of these, and the same id on two orders must not
  -- make the second refund disappear.
  primary key (merchant_id, order_id, refund_id)
);

-- A buyer's first eligible purchase, once per program across every merchant.
create table if not exists public.cv_buyers (
  program_id text not null references public.cv_programs(id),
  buyer_key text not null,
  merchant_id text not null,
  order_id text not null,
  created_at timestamptz not null default now(),
  primary key (program_id, buyer_key)
);

-- ── rewards and their append-only ledger ───────────────────────────────────
create table if not exists public.cv_rewards (
  id uuid primary key default gen_random_uuid(),
  program_id text not null references public.cv_programs(id),
  referral_id uuid not null unique references public.cv_referrals(id) on delete cascade,
  referrer_id uuid not null references auth.users(id) on delete cascade,
  merchant_id text not null,
  order_id text not null,
  amount_cents integer not null check (amount_cents > 0),
  credits integer not null check (credits > 0),
  status text not null check (status in ('review','pending','available','spent','reversed','expired','denied')),
  reason text,
  sandbox boolean not null default false,
  -- What was actually added to ad_bonus_credits (less than credits after an offset).
  granted integer not null default 0,
  used integer not null default 0,
  created_at timestamptz not null default now(),
  release_at timestamptz not null,
  available_at timestamptz,
  expires_at timestamptz,
  unique (merchant_id, order_id),
  check (used >= 0 and used <= granted and granted <= credits)
);
create index if not exists cv_rewards_referrer on public.cv_rewards (referrer_id, created_at desc);
create index if not exists cv_rewards_due on public.cv_rewards (release_at) where status = 'pending';

create table if not exists public.cv_ledger (
  id bigserial primary key,
  at timestamptz not null default now(),
  reward_id uuid not null references public.cv_rewards(id) on delete cascade,
  referrer_id uuid not null,
  transition text not null,
  balance_credits integer not null default 0,
  debt_credits integer not null default 0,
  note text,
  unique (reward_id, transition)
);

-- Reversed credit that was already spent. Comes out of later promotional
-- earnings only, never out of anything the account paid for.
create table if not exists public.cv_debts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  credits integer not null default 0 check (credits >= 0)
);

-- Effects outside this database (today: cashback payouts), written in the same
-- transaction as the change that causes them.
create table if not exists public.cv_outbox (
  id bigserial primary key,
  topic text not null,
  idempotency_key text not null unique,
  payload jsonb not null,
  status text not null default 'pending' check (status in ('pending','done','dead')),
  attempts integer not null default 0,
  next_at timestamptz not null default now(),
  error text,
  created_at timestamptz not null default now()
);
create index if not exists cv_outbox_due on public.cv_outbox (next_at) where status = 'pending';

create table if not exists public.cv_alerts (
  key text primary key,
  severity text not null default 'warn',
  detail jsonb not null,
  first_at timestamptz not null default now(),
  last_at timestamptz not null default now(),
  resolved_at timestamptz
);

-- ── affiliate cashback ─────────────────────────────────────────────────────
create table if not exists public.cv_partners (
  id text primary key,
  name text not null,
  status text not null default 'inactive' check (status in ('inactive','active','paused')),
  sandbox boolean not null default false,
  destination_hosts text[] not null default '{}',
  channels text[] not null default '{}',
  countries text[] not null default '{}',
  plans text[] not null default '{}',
  incentive_permitted boolean not null default false,
  permission_ref text,
  sub_id_param text not null default 'subid' check (sub_id_param ~ '^[A-Za-z0-9_]{1,40}$'),
  currency text not null default 'USD',
  min_commission_cents integer not null default 0 check (min_commission_cents >= 0),
  rebate_cents integer not null default 0 check (rebate_cents >= 0),
  hold_days integer not null default 30 check (hold_days >= 0),
  cap_cents integer not null default 0 check (cap_cents >= 0),
  per_user_cents integer not null default 0 check (per_user_cents >= 0),
  payout_method text not null default 'none',
  disclosure text,
  starts_at timestamptz,
  ends_at timestamptz,
  key_version integer not null default 1,
  -- Cashback cannot be switched on without written permission and a margin.
  constraint cv_partner_active_needs_terms check (
    status <> 'active' or (
      incentive_permitted and permission_ref is not null and disclosure is not null
      and rebate_cents > 0 and rebate_cents < min_commission_cents
      and payout_method <> 'none' and cap_cents > 0
    )
  )
);

create table if not exists public.cv_aff_clicks (
  id text primary key,
  partner_id text not null references public.cv_partners(id),
  user_id uuid not null references auth.users(id) on delete cascade,
  plan text,
  rebate_cents integer not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create table if not exists public.cv_aff_claims (
  id uuid primary key default gen_random_uuid(),
  partner_id text not null references public.cv_partners(id),
  click_id text not null unique references public.cv_aff_clicks(id) on delete cascade,
  external_id text not null check (length(external_id) between 1 and 200),
  user_id uuid not null references auth.users(id) on delete cascade,
  status text not null check (status in
    ('reported','approved','commission_received','review','payable','paid','rejected','expired','disputed','reversed')),
  reason text,
  commission_cents integer not null default 0,
  rebate_cents integer not null,
  currency text not null,
  hold_until timestamptz,
  payout_key text unique,
  payout_ref text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (partner_id, external_id)
);

create table if not exists public.cv_aff_events (
  partner_id text not null references public.cv_partners(id),
  event_id text not null check (length(event_id) between 1 and 200),
  payload jsonb not null,
  result text,
  at timestamptz not null default now(),
  primary key (partner_id, event_id)
);

-- "I bought this and it is missing": a reference and a date, no receipt.
create table if not exists public.cv_aff_disputes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  partner_id text not null references public.cv_partners(id),
  reference text not null check (length(reference) between 1 and 120),
  purchased_on date not null,
  status text not null default 'open' check (status in ('open','matched','closed')),
  created_at timestamptz not null default now(),
  unique (user_id, partner_id, reference)
);

-- ── functions ──────────────────────────────────────────────────────────────

create or replace function public.cv_paused(p_scope text, p_key text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.cv_controls c
    where c.paused and ((c.scope = 'global' and c.key = '*') or (c.scope = p_scope and c.key = p_key)));
$$;

create or replace function public.cv_bump(
  p_project uuid, p_host text, p_offer text, p_variant text, p_device text, p_metric text, p_cents bigint default 0)
returns void language sql security definer set search_path = '' as $$
  insert into public.cv_daily (day, project_id, host, offer_id, variant, device, metric, n, cents)
  values ((now() at time zone 'utc')::date, p_project, coalesce(p_host, ''), coalesce(p_offer, ''),
          coalesce(p_variant, 'none'), coalesce(p_device, ''), p_metric, 1, p_cents)
  on conflict (day, project_id, host, offer_id, variant, device, metric)
  do update set n = public.cv_daily.n + 1, cents = public.cv_daily.cents + excluded.cents;
$$;

-- One decision per session and offer. A reload gets the same id and the same arm.
create or replace function public.cv_decide(
  p_project uuid, p_host text, p_session text, p_route text, p_offer text, p_experiment text,
  p_variant text, p_mode text, p_outcome text, p_reason text, p_device text)
returns table (decision_id uuid, decision_variant text, fresh boolean)
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_variant text;
begin
  insert into public.cv_decisions (project_id, host, session_hash, route_key, offer_id, experiment_id,
                                   variant, mode, outcome, reason, device)
  values (p_project, p_host, p_session, p_route, p_offer, p_experiment, p_variant, p_mode, p_outcome, p_reason, p_device)
  on conflict (project_id, session_hash, coalesce(offer_id, ''), outcome) do nothing
  returning id, variant into v_id, v_variant;
  if v_id is not null then
    perform public.cv_bump(p_project, p_host, p_offer, p_variant, p_device,
      case when p_outcome = 'eligible' then 'eligible_session' else 'suppressed' end);
    return query select v_id, v_variant, true;
    return;
  end if;
  return query select d.id, d.variant, false from public.cv_decisions d
    where d.project_id = p_project and d.session_hash = p_session
      and coalesce(d.offer_id, '') = coalesce(p_offer, '') and d.outcome = p_outcome;
end $$;

-- Browser events: analytics only. The decision supplies host, offer and arm, so
-- a page cannot claim someone else's; the type list has nothing financial in it.
create or replace function public.cv_record_event(
  p_project uuid, p_event_id text, p_decision uuid, p_type text, p_reason text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare d public.cv_decisions%rowtype;
begin
  if p_type not in ('offer_view','offer_click','dismiss') then return false; end if;
  select * into d from public.cv_decisions where id = p_decision and project_id = p_project;
  if not found or d.outcome <> 'eligible' then return false; end if;
  -- The control arm is never shown anything, so it cannot have seen or clicked.
  if d.variant <> 'treatment' then return false; end if;
  insert into public.cv_events (project_id, event_id, decision_id, type, host, offer_id, variant, device, reason)
  values (p_project, p_event_id, p_decision, p_type, d.host, d.offer_id, d.variant, d.device, p_reason)
  on conflict do nothing;
  if not found then return false; end if;
  perform public.cv_bump(p_project, d.host, d.offer_id, d.variant, d.device, p_type);
  return true;
end $$;

-- Reserve one reward against every cap. Caller holds no lock; this takes the
-- program row, so two requests for the last $5 are served one after the other.
create or replace function public.cv_reserve(p_referral uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare r public.cv_referrals%rowtype; p public.cv_programs%rowtype;
        v_all bigint; v_day bigint; v_month bigint; v_mine bigint;
begin
  select * into r from public.cv_referrals where id = p_referral;
  select * into p from public.cv_programs where id = r.program_id for update;
  if p.status <> 'active' or public.cv_paused('program', p.id) then return 'program_closed'; end if;
  select coalesce(sum(amount_cents), 0),
         coalesce(sum(amount_cents) filter (where created_at >= date_trunc('day', now(), 'UTC')), 0),
         coalesce(sum(amount_cents) filter (where created_at >= date_trunc('month', now(), 'UTC')), 0),
         coalesce(sum(amount_cents) filter (where referrer_id = r.referrer_id), 0)
    into v_all, v_day, v_month, v_mine
    from public.cv_reservations
   where program_id = p.id and status in ('held','consumed') and referral_id <> p_referral;
  if v_mine + p.reward_cents > p.per_referrer_cents then return 'referrer_cap'; end if;
  if v_all + p.reward_cents > p.budget_cents
     or v_day + p.reward_cents > p.daily_cents
     or v_month + p.reward_cents > p.monthly_cents then return 'budget_exhausted'; end if;
  insert into public.cv_reservations (referral_id, program_id, referrer_id, amount_cents, expires_at)
  values (p_referral, p.id, r.referrer_id, p.reward_cents, r.expires_at)
  on conflict (referral_id) do update set status = 'held', created_at = now(), expires_at = excluded.expires_at;
  return 'ok';
end $$;

-- Swap a one-time handoff token for a referral, for the one merchant it names.
create or replace function public.cv_exchange(p_token_hash text, p_merchant text)
returns table (referral_id uuid, reason text, expires_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare t public.cv_tokens%rowtype; l public.cv_links%rowtype; p public.cv_programs%rowtype; v uuid; v_exp timestamptz;
begin
  select * into t from public.cv_tokens where token_hash = p_token_hash for update;
  if not found or t.merchant_id <> p_merchant then return query select null::uuid, 'unknown_token', null::timestamptz; return; end if;
  if t.used_at is not null then return query select null::uuid, 'token_used', null::timestamptz; return; end if;
  if t.expires_at <= now() then return query select null::uuid, 'token_expired', null::timestamptz; return; end if;
  update public.cv_tokens set used_at = now() where token_hash = p_token_hash;
  select * into l from public.cv_links where code = t.code;
  if l.revoked_at is not null or l.expires_at <= now() then return query select null::uuid, 'link_closed', null::timestamptz; return; end if;
  select * into p from public.cv_programs where id = l.program_id;
  if p.status <> 'active' then return query select null::uuid, 'program_closed', null::timestamptz; return; end if;
  v_exp := now() + make_interval(days => p.window_days);
  insert into public.cv_referrals (program_id, code, referrer_id, merchant_id, policy, expires_at)
  values (p.id, l.code, l.owner_id, p_merchant,
          jsonb_build_object('version', p.policy_version, 'reward_cents', p.reward_cents, 'min_order_cents', p.min_order_cents,
                             'hold_days', greatest(p.hold_days, p.risk_days), 'expiry_days', p.expiry_days), v_exp)
  returning id into v;
  return query select v, 'ok'::text, v_exp;
end $$;

-- A code typed in before payment gives the same thing as following the link.
create or replace function public.cv_referral_from_code(p_code text, p_merchant text)
returns table (referral_id uuid, reason text, expires_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare l public.cv_links%rowtype; v_hash text := 'manual:' || gen_random_uuid()::text;
begin
  select li.* into l from public.cv_links li
    join public.cv_destinations d on d.key = li.destination_key and d.active
   where li.code = p_code and d.merchant_id = p_merchant;
  if not found then return query select null::uuid, 'unknown_code', null::timestamptz; return; end if;
  insert into public.cv_tokens (token_hash, code, merchant_id, expires_at) values (v_hash, l.code, p_merchant, now() + interval '1 minute');
  return query select * from public.cv_exchange(v_hash, p_merchant);
end $$;

-- Tie a referral to the signed-in buyer, before they pay, and reserve the reward.
create or replace function public.cv_bind(p_referral uuid, p_merchant text, p_buyer text, p_prior_orders integer, p_internal boolean)
returns table (referral_id uuid, status text, reason text)
language plpgsql security definer set search_path = '' as $$
declare r public.cv_referrals%rowtype; f public.cv_referrals%rowtype; v_reason text; v_review text;
begin
  select * into r from public.cv_referrals c where c.id = p_referral and c.merchant_id = p_merchant for update;
  if not found then return query select null::uuid, 'rejected'::text, 'unknown_referral'::text; return; end if;
  if r.status <> 'visited' then
    if r.buyer_key is distinct from p_buyer then return query select null::uuid, 'rejected'::text, 'referral_taken'::text; return; end if;
    return query select r.id, r.status, r.reason; return;
  end if;
  if p_buyer is null then return query select r.id, 'visited'::text, 'identity_missing'::text; return; end if;

  -- Serialize on the buyer: two tabs, two sites, one winner.
  perform pg_advisory_xact_lock(hashtextextended('cv:' || r.program_id || ':' || p_buyer, 0));
  select * into f from public.cv_referrals c
   where c.program_id = r.program_id and c.buyer_key = p_buyer and c.status in ('reserved','review','rewarded');
  if found then
    update public.cv_referrals c set status = 'rejected', reason = 'earlier_referral', buyer_key = p_buyer where c.id = r.id;
    if f.expires_at > now() and f.merchant_id = p_merchant then return query select f.id, f.status, f.reason;
    else return query select null::uuid, 'rejected'::text, 'earlier_referral'::text; end if;
    return;
  end if;

  if r.expires_at <= now() then v_reason := 'referral_expired';
  elsif p_internal then v_reason := 'internal_account';
  elsif exists (select 1 from public.cv_identities i where i.user_id = r.referrer_id and i.buyer_key = p_buyer) then v_reason := 'self_referral';
  elsif coalesce(p_prior_orders, 0) > 0
     or exists (select 1 from public.cv_buyers b where b.program_id = r.program_id and b.buyer_key = p_buyer) then v_reason := 'not_a_new_customer';
  end if;
  if v_reason is null then
    v_reason := public.cv_reserve(r.id);
    if v_reason = 'ok' then
      -- The merchant could not say whether this buyer has paid before: a person decides.
      v_review := case when p_prior_orders is null then 'history_unknown' end;
      update public.cv_referrals c set buyer_key = p_buyer, reason = v_review,
             status = case when v_review is null then 'reserved' else 'review' end where c.id = r.id;
      return query select r.id, case when v_review is null then 'reserved' else 'review' end, v_review; return;
    end if;
  end if;
  update public.cv_referrals c set buyer_key = p_buyer, status = 'rejected', reason = v_reason where c.id = r.id;
  return query select r.id, 'rejected'::text, v_reason;
end $$;

-- Take a reward back once. Unused credit first; what was spent becomes an offset
-- against later promotional earnings. Paid credits are never touched.
create or replace function public.cv_reverse_reward(p_reward uuid, p_reason text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare w public.cv_rewards%rowtype; v_user uuid; v_bonus integer; v_take integer := 0; v_debt integer := 0;
begin
  -- Lock order everywhere: profile, then reward. An ad click already holds the
  -- profile when cv_track_bonus_spend reaches for the reward.
  select referrer_id into v_user from public.cv_rewards where id = p_reward;
  select coalesce(ad_bonus_credits, 0) into v_bonus from public.profiles where id = v_user for update;
  select * into w from public.cv_rewards where id = p_reward for update;
  if not found or w.status in ('reversed','denied') then return false; end if;
  if w.status in ('available','spent','expired') and not w.sandbox then
    if w.status = 'available' then v_take := least(w.granted - w.used, coalesce(v_bonus, 0)); end if;
    -- credits - granted went to paying off an older debt when this was released;
    -- without the reward that debt is open again.
    v_debt := w.credits - w.granted + case when w.status = 'expired' then w.used else w.granted - v_take end;
    if v_take > 0 then
      perform set_config('cv.internal', '1', true);
      update public.profiles set ad_bonus_credits = ad_bonus_credits - v_take where id = w.referrer_id;
      perform set_config('cv.internal', '', true);
    end if;
    if v_debt > 0 then
      insert into public.cv_debts (user_id, credits) values (w.referrer_id, v_debt)
      on conflict (user_id) do update set credits = public.cv_debts.credits + excluded.credits;
    end if;
  end if;
  update public.cv_rewards set status = 'reversed', reason = p_reason where id = p_reward;
  insert into public.cv_ledger (reward_id, referrer_id, transition, balance_credits, debt_credits, note)
  values (p_reward, w.referrer_id, 'reversed', -v_take, v_debt, p_reason);
  update public.cv_reservations set status = 'released' where referral_id = w.referral_id and w.status in ('pending','review');
  return true;
end $$;

-- Decide, once, what a settled order is worth to whoever referred the buyer.
create or replace function public.cv_evaluate_order(p_merchant text, p_order text)
returns text language plpgsql security definer set search_path = '' as $$
declare o public.cv_orders%rowtype; m public.cv_merchants%rowtype; r public.cv_referrals%rowtype; p public.cv_programs%rowtype;
        v_reason text; v_min integer; v_cents integer; v_review boolean; v_reward uuid; v_res text;
begin
  select * into o from public.cv_orders where merchant_id = p_merchant and order_id = p_order;
  select * into m from public.cv_merchants where id = p_merchant;
  if m.program_id is null then return 'no_program'; end if;
  select * into p from public.cv_programs where id = m.program_id;
  if o.internal then return 'internal_account'; end if;
  if o.product is null or not (o.product = any (m.eligible_products)) then return 'product_not_eligible'; end if;

  if o.buyer_key is not null then
    perform pg_advisory_xact_lock(hashtextextended('cv:' || p.id || ':' || o.buyer_key, 0));
  end if;
  select * into r from public.cv_referrals c
   where c.program_id = p.id and c.merchant_id = p_merchant and c.status in ('reserved','review')
     and ((o.buyer_key is not null and c.buyer_key = o.buyer_key)
       or (o.buyer_key is null and c.id = o.referral_id))
   limit 1 for update;

  -- Every first eligible purchase is remembered, referred or not, big enough or
  -- not: a $10 first order means a later $19 order is a repeat.
  if o.buyer_key is not null then
    insert into public.cv_buyers (program_id, buyer_key, merchant_id, order_id)
    values (p.id, o.buyer_key, p_merchant, p_order) on conflict do nothing;
    if not found then v_reason := 'repeat_buyer'; end if;
  end if;
  if r.id is null then return coalesce(v_reason, 'no_referral'); end if;

  v_min := (r.policy->>'min_order_cents')::int;
  v_cents := (r.policy->>'reward_cents')::int;
  if v_reason is null and coalesce(o.prior_orders, 0) > 0 then v_reason := 'repeat_buyer'; end if;
  if v_reason is null and r.expires_at < coalesce(o.occurred_at, now()) then v_reason := 'referral_expired'; end if;
  if v_reason is null and o.currency is distinct from 'USD' then v_reason := 'currency_not_supported'; end if;
  if v_reason is null and o.eligible_cents - o.refunded_cents < v_min then v_reason := 'below_threshold'; end if;
  if v_reason is null and not exists (select 1 from public.cv_reservations s where s.referral_id = r.id and s.status = 'held') then
    v_res := public.cv_reserve(r.id);
    if v_res <> 'ok' then v_reason := v_res; end if;
  end if;
  if v_reason is not null then
    update public.cv_referrals set status = 'rejected', reason = v_reason where id = r.id;
    update public.cv_reservations set status = 'released' where referral_id = r.id and status = 'held';
    return v_reason;
  end if;

  v_review := r.status = 'review' or o.buyer_key is null;
  insert into public.cv_rewards (program_id, referral_id, referrer_id, merchant_id, order_id, amount_cents, credits,
                                 status, reason, sandbox, release_at)
  values (p.id, r.id, r.referrer_id, p_merchant, p_order, v_cents, v_cents / 5,
          case when v_review then 'review' else 'pending' end, case when v_review then coalesce(r.reason, 'identity_unlinked') end,
          p.sandbox or m.sandbox, o.settled_at + make_interval(days => (r.policy->>'hold_days')::int))
  returning id into v_reward;
  insert into public.cv_ledger (reward_id, referrer_id, transition, note) values (v_reward, r.referrer_id, 'pending', p_merchant || ':' || p_order);
  update public.cv_reservations set status = 'consumed' where referral_id = r.id;
  update public.cv_referrals set status = 'rewarded' where id = r.id;
  return case when v_review then 'reward_in_review' else 'reward_pending' end;
end $$;

-- Apply one stored merchant event. Safe to call again: a processed event is a no-op.
create or replace function public.cv_process_order_event(p_id bigint)
returns text language plpgsql security definer set search_path = '' as $$
declare e public.cv_order_events%rowtype; o public.cv_orders%rowtype; j jsonb; s text; v_refund integer; v_out text;
        w public.cv_rewards%rowtype; v_project uuid; v_first boolean := false; v_new boolean;
begin
  select * into e from public.cv_order_events where id = p_id for update;
  if not found then return 'missing'; end if;
  if e.processed_at is not null then return 'duplicate'; end if;
  j := e.payload; s := j->>'status';

  insert into public.cv_orders (merchant_id, order_id) values (e.merchant_id, j->>'orderId') on conflict do nothing;
  v_new := found;
  select * into o from public.cv_orders where merchant_id = e.merchant_id and order_id = j->>'orderId' for update;

  -- The first value wins for everything that decides money, so a late or stale
  -- event cannot rewrite a settled order.
  if o.settled_at is null then
    update public.cv_orders set
      buyer_key = coalesce(buyer_key, j->>'buyerKey'),
      prior_orders = coalesce(prior_orders, (j->>'priorOrders')::int),
      product = coalesce(product, j->>'product'),
      currency = coalesce(currency, j->>'currency'),
      eligible_cents = case when s in ('created','settled') then coalesce((j->>'eligibleNetMinor')::int, eligible_cents) else eligible_cents end,
      referral_id = coalesce(referral_id, (select c.id from public.cv_referrals c
                                            where c.id::text = j->>'referralId' and c.merchant_id = e.merchant_id)),
      decision_id = coalesce(decision_id, (j->>'decisionId')::uuid),
      internal = internal or coalesce((j->>'internal')::boolean, false),
      occurred_at = coalesce(occurred_at, (j->>'occurredAt')::timestamptz)
    where merchant_id = e.merchant_id and order_id = o.order_id;
    -- The arm comes from our own decision, not from what the merchant says it was.
    update public.cv_orders x set offer_id = d.offer_id, experiment_id = d.experiment_id, variant = d.variant
      from public.cv_decisions d
      where x.merchant_id = e.merchant_id and x.order_id = o.order_id and x.variant is null and d.id = x.decision_id;
  end if;

  select * into o from public.cv_orders where merchant_id = e.merchant_id and order_id = o.order_id;
  -- The shop could not reach us to tie the referral to its buyer before checkout. This
  -- event is just as signed and says the same things, so nobody loses a reward to a
  -- timeout. A referral already tied to someone is left exactly as it is.
  if s in ('created','settled') and o.settled_at is null and o.referral_id is not null and o.buyer_key is not null
     and exists (select 1 from public.cv_referrals c where c.id = o.referral_id and c.status = 'visited') then
    perform 1 from public.cv_bind(o.referral_id, e.merchant_id, o.buyer_key, o.prior_orders, o.internal);
  end if;
  select m.project_id into v_project from public.cv_merchants m where m.id = e.merchant_id;

  if s = 'refunded' then
    insert into public.cv_refunds (merchant_id, refund_id, order_id, amount_cents)
    values (e.merchant_id, j->>'refundId', o.order_id, (j->>'refundMinor')::int) on conflict do nothing;
    v_first := found;
    select coalesce(sum(amount_cents), 0) into v_refund from public.cv_refunds where merchant_id = e.merchant_id and order_id = o.order_id;
    update public.cv_orders set refunded_cents = v_refund where merchant_id = e.merchant_id and order_id = o.order_id returning * into o;
    v_out := case when v_first then 'refund_recorded' else 'refund_duplicate' end;
    select * into w from public.cv_rewards where merchant_id = e.merchant_id and order_id = o.order_id;
    if found and o.eligible_cents - o.refunded_cents <
         (select (c.policy->>'min_order_cents')::int from public.cv_referrals c where c.id = w.referral_id) then
      if public.cv_reverse_reward(w.id, 'order_refunded') then v_out := 'reward_reversed'; end if;
    end if;
    if v_first and v_project is not null then
      perform public.cv_bump(v_project, '', o.offer_id, o.variant, '', 'refunded', (j->>'refundMinor')::bigint);
    end if;
  elsif s = 'settled' then
    if o.settled_at is not null then v_out := 'already_settled';
    else
      update public.cv_orders set status = 'settled', settled_at = now() where merchant_id = e.merchant_id and order_id = o.order_id returning * into o;
      v_out := public.cv_evaluate_order(e.merchant_id, o.order_id);
      update public.cv_orders set outcome = v_out where merchant_id = e.merchant_id and order_id = o.order_id;
      if v_project is not null and not o.internal then
        perform public.cv_bump(v_project, '', o.offer_id, o.variant, '', 'settled', o.eligible_cents);
        if exists (select 1 from public.cv_buyers b where b.merchant_id = e.merchant_id and b.order_id = o.order_id) then
          perform public.cv_bump(v_project, '', o.offer_id, o.variant, '', 'first_buyer', o.eligible_cents);
        end if;
        if o.referral_id is not null then perform public.cv_bump(v_project, '', o.offer_id, o.variant, '', 'settled_referred', o.eligible_cents); end if;
      end if;
    end if;
  elsif s = 'fulfilled' then
    update public.cv_orders set fulfilled_at = now() where merchant_id = e.merchant_id and order_id = o.order_id and fulfilled_at is null;
    v_out := case when found then 'fulfilled' else 'already_fulfilled' end;
    if v_out = 'fulfilled' and v_project is not null then perform public.cv_bump(v_project, '', o.offer_id, o.variant, '', 'fulfilled'); end if;
  elsif s = 'failed' then
    update public.cv_orders set status = 'failed', outcome = left(coalesce(j->>'reason', 'unknown'), 40)
     where merchant_id = e.merchant_id and order_id = o.order_id and settled_at is null and status <> 'failed';
    v_out := case when found then 'failed' else 'stale_ignored' end;
    if v_out = 'failed' and v_project is not null then perform public.cv_bump(v_project, '', o.offer_id, o.variant, '', 'payment_failed'); end if;
  else
    v_out := case when o.settled_at is null then 'created' else 'stale_ignored' end;
    if v_out = 'created' and v_new and v_project is not null then perform public.cv_bump(v_project, '', o.offer_id, o.variant, '', 'checkout_started'); end if;
  end if;

  update public.cv_order_events set processed_at = now(), attempts = attempts + 1, error = null where id = p_id;
  return v_out;
end $$;

-- Hand one reward over: only after the hold, only once.
create or replace function public.cv_release_reward(p_reward uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare w public.cv_rewards%rowtype; v_user uuid; v_debt integer := 0; v_grant integer;
begin
  select referrer_id into v_user from public.cv_rewards where id = p_reward;
  perform 1 from public.profiles where id = v_user for update;
  select * into w from public.cv_rewards where id = p_reward for update;
  if not found or w.status <> 'pending' or w.release_at > now() then return false; end if;
  if not w.sandbox then
    select credits into v_debt from public.cv_debts where user_id = w.referrer_id for update;
    v_debt := least(coalesce(v_debt, 0), w.credits);
    if v_debt > 0 then update public.cv_debts set credits = credits - v_debt where user_id = w.referrer_id; end if;
    v_grant := w.credits - v_debt;
    update public.profiles set ad_bonus_credits = coalesce(ad_bonus_credits, 0) + v_grant where id = w.referrer_id;
    if not found then raise exception 'cv_release_reward: no profile for %', w.referrer_id; end if;
  else
    v_grant := w.credits;
  end if;
  update public.cv_rewards
     set status = case when v_grant = 0 then 'spent' else 'available' end, granted = v_grant, available_at = now(),
         expires_at = now() + make_interval(days => (select (c.policy->>'expiry_days')::int from public.cv_referrals c where c.id = w.referral_id))
   where id = p_reward;
  insert into public.cv_ledger (reward_id, referrer_id, transition, balance_credits, debt_credits, note)
  values (p_reward, w.referrer_id, 'available', case when w.sandbox then 0 else v_grant end, -v_debt, case when w.sandbox then 'sandbox: no balance moved' end);
  return true;
end $$;

create or replace function public.cv_expire_reward(p_reward uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare w public.cv_rewards%rowtype; v_user uuid; v_bonus integer; v_take integer := 0;
begin
  select referrer_id into v_user from public.cv_rewards where id = p_reward;
  select coalesce(ad_bonus_credits, 0) into v_bonus from public.profiles where id = v_user for update;
  select * into w from public.cv_rewards where id = p_reward for update;
  if not found or w.status <> 'available' or w.expires_at > now() then return false; end if;
  if not w.sandbox then
    v_take := least(w.granted - w.used, v_bonus);
    if v_take > 0 then
      perform set_config('cv.internal', '1', true);
      update public.profiles set ad_bonus_credits = ad_bonus_credits - v_take where id = w.referrer_id;
      perform set_config('cv.internal', '', true);
    end if;
  end if;
  update public.cv_rewards set status = 'expired' where id = p_reward;
  insert into public.cv_ledger (reward_id, referrer_id, transition, balance_credits) values (p_reward, w.referrer_id, 'expired', -v_take);
  return true;
end $$;

-- When an ad click spends bonus credit, charge it to referral credit first
-- (soonest to expire), so the dashboard can say what is left and a reversal
-- knows what is still there. Fires only when the bonus goes down, and never
-- blocks the click: a failure here is caught by cv_reconcile.
create or replace function public.cv_track_bonus_spend()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_left integer := old.ad_bonus_credits - new.ad_bonus_credits; w record; v_take integer;
begin
  if coalesce(current_setting('cv.internal', true), '') = '1' then return null; end if;
  for w in select id, granted - used as remaining from public.cv_rewards
            where referrer_id = new.id and status = 'available' and not sandbox and granted > used order by expires_at, id loop
    exit when v_left <= 0;
    v_take := least(v_left, w.remaining);
    update public.cv_rewards set used = used + v_take,
           status = case when used + v_take = granted then 'spent' else status end where id = w.id;
    if v_take = w.remaining then
      insert into public.cv_ledger (reward_id, referrer_id, transition, note) values (w.id, new.id, 'spent', 'used on ads') on conflict do nothing;
    end if;
    v_left := v_left - v_take;
  end loop;
  return null;
exception when others then
  raise warning 'cv_track_bonus_spend: %', sqlerrm;
  return null;
end $$;
drop trigger if exists cv_track_bonus_spend on public.profiles;
create trigger cv_track_bonus_spend after update of ad_bonus_credits on public.profiles
  for each row when (new.ad_bonus_credits < old.ad_bonus_credits) execute function public.cv_track_bonus_spend();

-- A person settles a held reward. The audit row is part of the same transaction.
create or replace function public.cv_review_reward(p_reward uuid, p_approve boolean, p_actor uuid, p_reason text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare w public.cv_rewards%rowtype;
begin
  if coalesce(length(trim(p_reason)), 0) < 3 then raise exception 'a reason is required'; end if;
  if not exists (select 1 from public.profiles where id = p_actor and is_admin) then raise exception 'admin only' using errcode = '42501'; end if;
  select * into w from public.cv_rewards where id = p_reward for update;
  if not found or w.status <> 'review' then return false; end if;
  update public.cv_rewards set status = case when p_approve then 'pending' else 'denied' end, reason = p_reason where id = p_reward;
  if not p_approve then update public.cv_reservations set status = 'released' where referral_id = w.referral_id; end if;
  insert into public.cv_ledger (reward_id, referrer_id, transition, note)
  values (p_reward, w.referrer_id, case when p_approve then 'approved' else 'denied' end, p_reason);
  insert into public.cv_audit (actor, action, target, before, after, reason)
  values (p_actor, 'reward.review', p_reward::text, jsonb_build_object('status', w.status), jsonb_build_object('approved', p_approve), p_reason);
  return true;
end $$;

-- One partner event (signed postback or a reconciled settlement row).
create or replace function public.cv_aff_event(p_partner text, p_event_id text, p_payload jsonb)
returns text language plpgsql security definer set search_path = '' as $$
declare pr public.cv_partners%rowtype; k public.cv_aff_clicks%rowtype; c public.cv_aff_claims%rowtype;
        s text := p_payload->>'status'; v_ext text := p_payload->>'externalId'; v_com integer := (p_payload->>'commissionMinor')::int;
        v_sum bigint; v_mine bigint; v_out text; v_seen text;
begin
  select * into pr from public.cv_partners where id = p_partner for update;
  if not found then return 'unknown_partner'; end if;
  insert into public.cv_aff_events (partner_id, event_id, payload) values (p_partner, p_event_id, p_payload) on conflict do nothing;
  if not found then
    select result into v_seen from public.cv_aff_events where partner_id = p_partner and event_id = p_event_id;
    return 'duplicate';
  end if;

  select * into c from public.cv_aff_claims where partner_id = p_partner and external_id = v_ext for update;
  if not found then
    select * into k from public.cv_aff_clicks where id = p_payload->>'clickId' and partner_id = p_partner;
    if not found then v_out := 'unknown_click';
    elsif s not in ('reported','approved','commission_received') then v_out := 'nothing_to_' || s;
    elsif k.expires_at < now() then v_out := 'click_expired';
    elsif pr.status <> 'active' then v_out := 'partner_inactive';
    elsif coalesce(p_payload->>'currency', '') <> pr.currency then v_out := 'currency_not_supported';
    elsif cardinality(pr.plans) > 0 and not (coalesce(p_payload->>'plan', k.plan, '') = any (pr.plans)) then v_out := 'plan_not_eligible';
    else
      select coalesce(sum(rebate_cents), 0), coalesce(sum(rebate_cents) filter (where user_id = k.user_id), 0) into v_sum, v_mine
        from public.cv_aff_claims where partner_id = p_partner and status not in ('rejected','expired','reversed');
      if v_sum + k.rebate_cents > pr.cap_cents or v_mine + k.rebate_cents > pr.per_user_cents then v_out := 'cap_reached';
      else
        insert into public.cv_aff_claims (partner_id, click_id, external_id, user_id, status, commission_cents, rebate_cents, currency)
        values (p_partner, k.id, v_ext, k.user_id, 'reported', coalesce(v_com, 0), k.rebate_cents, pr.currency)
        on conflict do nothing returning * into c;
        if c.id is null then v_out := 'click_already_used'; end if;
      end if;
    end if;
    if v_out is not null then
      update public.cv_aff_events set result = v_out where partner_id = p_partner and event_id = p_event_id;
      return v_out;
    end if;
  end if;

  if s in ('rejected','expired') and c.status in ('reported','approved','disputed','review') then v_out := s;
  elsif s = 'disputed' and c.status in ('reported','approved','commission_received','review','payable') and c.payout_key is null then v_out := s;
  elsif s = 'reversed' and c.status not in ('rejected','expired','reversed') then
    -- Money already sent is an operator's problem, never an automatic debit.
    v_out := case when c.status = 'paid' or c.payout_key is not null then 'review' else 'reversed' end;
  elsif s = 'approved' and c.status in ('reported','disputed') then v_out := s;
  elsif s = 'commission_received' and c.status in ('reported','approved','disputed') then
    -- The merchant paid less than the rebate we promised: a person decides.
    v_out := case when coalesce(v_com, 0) <= c.rebate_cents then 'review' else 'commission_received' end;
  elsif s = c.status then v_out := c.status;
  else
    update public.cv_aff_events set result = 'stale_ignored' where partner_id = p_partner and event_id = p_event_id;
    return 'stale_ignored';
  end if;

  update public.cv_aff_claims set status = v_out, updated_at = now(),
         commission_cents = coalesce(v_com, commission_cents),
         reason = case when v_out = 'review' then case when s = 'reversed' then 'reversed_after_payout' else 'merchant_underpaid' end end,
         hold_until = case when v_out = 'commission_received' then now() + make_interval(days => pr.hold_days) else hold_until end
   where id = c.id;
  update public.cv_aff_events set result = v_out where partner_id = p_partner and event_id = p_event_id;
  return v_out;
end $$;

-- A person settles a cashback claim the rules could not (underpaid, disputed).
create or replace function public.cv_aff_review(p_claim uuid, p_approve boolean, p_actor uuid, p_reason text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare c public.cv_aff_claims%rowtype;
begin
  if coalesce(length(trim(p_reason)), 0) < 3 then raise exception 'a reason is required'; end if;
  if not exists (select 1 from public.profiles where id = p_actor and is_admin) then raise exception 'admin only' using errcode = '42501'; end if;
  select * into c from public.cv_aff_claims where id = p_claim for update;
  -- A claim that already has a payout key has been sent to the rail: not here.
  if not found or c.status not in ('review','disputed') or c.payout_key is not null then return false; end if;
  update public.cv_aff_claims set status = case when p_approve then 'commission_received' else 'rejected' end,
         reason = p_reason, hold_until = coalesce(hold_until, now()), updated_at = now() where id = p_claim;
  insert into public.cv_audit (actor, action, target, before, after, reason)
  values (p_actor, 'cashback.review', p_claim::text, jsonb_build_object('status', c.status), jsonb_build_object('approved', p_approve), p_reason);
  return true;
end $$;

-- Record what the payout rail says. The key is fixed per claim, so a timeout
-- followed by a retry asks the rail about the same payout, not a new one.
create or replace function public.cv_aff_paid(p_claim uuid, p_payout_ref text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update public.cv_aff_claims set status = 'paid', payout_ref = p_payout_ref, updated_at = now()
   where id = p_claim and status = 'payable' and payout_key is not null;
  return found;
end $$;

-- Cross-checks. Anything wrong becomes one open row in cv_alerts, closed again
-- when it stops being true.
create or replace function public.cv_reconcile()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v jsonb := '{}'::jsonb; r record;
begin
  for r in
    select 'ledger_mismatch' as key, count(*) as n from public.cv_rewards w
      where w.status in ('available','spent') and not w.sandbox
        and w.granted <> coalesce((select sum(balance_credits) from public.cv_ledger l where l.reward_id = w.id), 0)
    union all
    select 'credit_lots_exceed_balance', count(*) from (
      select w.referrer_id from public.cv_rewards w join public.profiles p on p.id = w.referrer_id
      where w.status = 'available' and not w.sandbox group by w.referrer_id, p.ad_bonus_credits
      having sum(w.granted - w.used) > p.ad_bonus_credits) x
    union all select 'order_events_stuck', count(*) from public.cv_order_events where processed_at is null and attempts >= 5
    union all select 'outbox_dead', count(*) from public.cv_outbox where status = 'dead'
    union all select 'settled_not_fulfilled', count(*) from public.cv_orders
      where settled_at < now() - interval '1 day' and fulfilled_at is null and refunded_cents = 0 and not internal
    union all select 'settled_without_outcome', count(*) from public.cv_orders where settled_at is not null and outcome is null
    union all select 'over_budget', count(*) from public.cv_programs p where p.budget_cents <
      (select coalesce(sum(amount_cents), 0) from public.cv_reservations s where s.program_id = p.id and s.status in ('held','consumed'))
    union all select 'budget_exhausted', count(*) from public.cv_programs p where p.status = 'active' and p.budget_cents - p.reward_cents <
      (select coalesce(sum(amount_cents), 0) from public.cv_reservations s where s.program_id = p.id and s.status in ('held','consumed'))
    union all select 'cashback_in_review', count(*) from public.cv_aff_claims where status = 'review'
  loop
    if r.n > 0 then
      insert into public.cv_alerts (key, detail) values (r.key, jsonb_build_object('count', r.n))
      on conflict (key) do update set detail = excluded.detail, last_at = now(), resolved_at = null,
        first_at = case when public.cv_alerts.resolved_at is null then public.cv_alerts.first_at else now() end;
      v := v || jsonb_build_object(r.key, r.n);
    else
      update public.cv_alerts set resolved_at = now() where key = r.key and resolved_at is null;
    end if;
  end loop;
  return v;
end $$;

-- Everything that happens by clock. One item failing never stops the rest.
-- Pausing offers does not pause this: what was promised is still honoured.
create or replace function public.cv_maintain()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r record; n_ev integer := 0; n_rel integer := 0; n_exp integer := 0; n_res integer := 0; n_pay integer := 0; v_err text;
begin
  for r in select id from public.cv_order_events where processed_at is null and attempts < 10 order by id limit 500 loop
    begin
      perform public.cv_process_order_event(r.id); n_ev := n_ev + 1;
    exception when others then
      v_err := sqlerrm;
      update public.cv_order_events set attempts = attempts + 1, error = left(v_err, 300) where id = r.id;
    end;
  end loop;
  for r in select id from public.cv_rewards where status = 'pending' and release_at <= now() order by release_at limit 500 loop
    begin
      if public.cv_release_reward(r.id) then n_rel := n_rel + 1; end if;
    exception when others then raise warning 'cv_release_reward %: %', r.id, sqlerrm;
    end;
  end loop;
  for r in select id from public.cv_rewards where status = 'available' and expires_at <= now() limit 500 loop
    begin
      if public.cv_expire_reward(r.id) then n_exp := n_exp + 1; end if;
    exception when others then raise warning 'cv_expire_reward %: %', r.id, sqlerrm;
    end;
  end loop;
  -- An order placed inside the window may settle a little later: keep the
  -- reservation two days past its date before giving the money back.
  with gone as (
    update public.cv_reservations set status = 'released'
     where status = 'held' and expires_at <= now() - interval '2 days' returning referral_id)
  update public.cv_referrals c set status = 'expired' from gone where c.id = gone.referral_id and c.status in ('reserved','review');
  get diagnostics n_res = row_count;
  for r in select c.id from public.cv_aff_claims c join public.cv_partners p on p.id = c.partner_id
            where c.status = 'commission_received' and c.hold_until <= now() and not public.cv_paused('rail', p.payout_method)
            for update of c loop
    update public.cv_aff_claims set status = 'payable', payout_key = 'cv-cashback-' || r.id, updated_at = now() where id = r.id;
    insert into public.cv_outbox (topic, idempotency_key, payload) values ('cashback.payout', 'cv-cashback-' || r.id, jsonb_build_object('claim_id', r.id))
    on conflict do nothing;
    n_pay := n_pay + 1;
  end loop;
  delete from public.cv_tokens where expires_at < now() - interval '1 day';
  delete from public.cv_referrals where status = 'visited' and expires_at < now();
  delete from public.cv_events where at < now() - interval '30 days';
  delete from public.cv_decisions where at < now() - interval '30 days';
  return jsonb_build_object('events', n_ev, 'released', n_rel, 'expired', n_exp, 'reservations_freed', n_res, 'payable', n_pay,
                            'alerts', public.cv_reconcile());
end $$;

-- Everything the public config needs, in one round trip (the app caches it for
-- 30 seconds). Nothing here is trusted for money: cv_bind checks budgets again.
create or replace function public.cv_snapshot()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'hosts', coalesce((select jsonb_agg(jsonb_build_object('host', h.host, 'project_id', h.project_id, 'mode', h.mode,
                'cohort', h.cohort, 'routes', h.routes, 'sensitive', h.sensitive))
              from public.cv_hosts h where h.enrolled and h.verified_at is not null and h.project_id is not null), '[]'::jsonb),
    'offers', coalesce((select jsonb_agg(to_jsonb(o)) from public.cv_offers o where o.status = 'active'), '[]'::jsonb),
    'experiments', coalesce((select jsonb_agg(to_jsonb(e)) from public.cv_experiments e
              where e.status = 'running' and e.starts_at <= now() and (e.ends_at is null or e.ends_at > now())), '[]'::jsonb),
    'paused', coalesce((select jsonb_agg(c.scope || ':' || c.key) from public.cv_controls c where c.paused), '[]'::jsonb),
    'open_programs', coalesce((select jsonb_agg(p.id) from public.cv_programs p
              cross join lateral (select coalesce(sum(s.amount_cents), 0) as total,
                       coalesce(sum(s.amount_cents) filter (where s.created_at >= date_trunc('day', now(), 'UTC')), 0) as today,
                       coalesce(sum(s.amount_cents) filter (where s.created_at >= date_trunc('month', now(), 'UTC')), 0) as month
                     from public.cv_reservations s where s.program_id = p.id and s.status in ('held','consumed')) u
              where p.status = 'active' and not p.sandbox and u.total + p.reward_cents <= p.budget_cents
                and u.today + p.reward_cents <= p.daily_cents and u.month + p.reward_cents <= p.monthly_cents), '[]'::jsonb),
    'active_partners', coalesce((select jsonb_agg(a.id) from public.cv_partners a where a.status = 'active' and not a.sandbox
              and (a.starts_at is null or a.starts_at <= now()) and (a.ends_at is null or a.ends_at > now())), '[]'::jsonb),
    'views_today', coalesce((select jsonb_object_agg(v.offer_id, v.n) from (select d.offer_id, sum(d.n) as n from public.cv_daily d
              where d.day = (now() at time zone 'utc')::date and d.metric = 'offer_view' group by d.offer_id) v), '{}'::jsonb));
$$;

-- ── access: the server only ────────────────────────────────────────────────
do $$
declare t text; f text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' and tablename like 'cv\_%' loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
    execute format('grant all on table public.%I to service_role', t);
  end loop;
  for t in select sequencename from pg_sequences where schemaname = 'public' and sequencename like 'cv\_%' loop
    execute format('revoke all on sequence public.%I from anon, authenticated', t);
    execute format('grant usage, select on sequence public.%I to service_role', t);
  end loop;
  for f in select format('public.%I(%s)', p.proname, pg_get_function_identity_arguments(p.oid))
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'cv\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

-- ── seed: the pilot, switched off ──────────────────────────────────────────
insert into public.cv_programs (id, name, terms, reward_cents, min_order_cents)
values ('ads-credit-pilot', 'Refer a paying customer',
  'You get $5 in CrawlProof ad credit when someone you refer makes their first eligible purchase of $15 or more (after discounts, before tax) within 30 days of using your link. The credit is pending for at least 14 days and is taken back if the order is refunded below $15. It then lasts 90 days, pays for CrawlProof ads only, and cannot be withdrawn, transferred or exchanged for cash. One reward per new customer. Your own purchases do not count. Rewards are limited by a budget and reserved when your referral signs in to buy.',
  500, 1500)
on conflict (id) do nothing;

insert into public.cv_merchants (id, name, program_id, project_id, eligible_products)
values ('pwamart', 'PWAmart', 'ads-credit-pilot', (select id from public.projects where id = '64571694-195a-41ae-bce3-b415ec0afb76'), '{featured_week}')
on conflict (id) do nothing;
insert into public.cv_destinations (key, merchant_id, label, url)
values ('pwamart-featured', 'pwamart', 'Get an app featured on PWAmart', 'https://pwamart.com/featured')
on conflict (key) do nothing;

-- The clock. Pure SQL, so it needs no HTTP call and no shared secret.
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crawlproof-conversions', '*/5 * * * *', 'select public.cv_maintain()');
    -- Payouts leave through the app. Same secret and shape as the other web jobs.
    perform cron.schedule('crawlproof-conversions-outbox', '7,22,37,52 * * * *', $job$
      select net.http_post(
        url := (select value from public.cron_config where key = 'site_url') || '/api/cron/conversions',
        headers := jsonb_build_object('content-type', 'application/json',
          'x-cron-secret', (select value from public.cron_config where key = 'cron_secret')),
        body := '{}'::jsonb, timeout_milliseconds := 60000)
      where exists (select 1 from public.cv_outbox where status = 'pending' and next_at <= now());
    $job$);
  end if;
end $$;

reset lock_timeout;
notify pgrst, 'reload schema';
