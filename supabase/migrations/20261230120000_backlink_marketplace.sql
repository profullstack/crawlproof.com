-- Backlink marketplace (/backlinks, /dashboard/backlinks).
--
-- Sellers paste a list of sites, price them in bulk, and sell placements: a
-- link in existing content, a blog post, or a post written for the buyer, plus
-- add-ons. A listing is public only once its owner has proved control of the
-- site (lib/backlinks/verify.ts).
--
-- Money is real cents, never credits: credits are partly promotional and must
-- not turn into withdrawable cash (20260731120000_ad_solvency.sql). A buyer
-- pays through CoinPay (or from their own marketplace balance), the order is
-- held, and the seller is credited after the placement has stayed live for the
-- hold period. bl_ledger is the only source of balances; every movement goes
-- through a function below that locks the row it settles, so a webhook and a
-- poll arriving together cannot pay twice.
--
-- Everything is read and written by server routes with the service role.
-- Apply by hand, one file, like every crawlproof migration. Idempotent.
-- Keep the numbers in step with lib/backlinks/core.ts.

create table if not exists public.bl_sellers (
  owner_id uuid primary key references public.profiles(id) on delete cascade,
  verify_token text not null unique,
  created_at timestamptz not null default now()
);

create table if not exists public.bl_listings (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  url text not null,
  domain text not null,
  niche text,
  notes text,
  rel text not null default 'sponsored' check (rel in ('sponsored', 'nofollow', 'dofollow')),
  turnaround_days int not null default 7 check (turnaround_days between 1 and 60),
  -- Null = not offered.
  link_cents int check (link_cents between 500 and 1000000),
  post_cents int check (post_cents between 500 and 1000000),
  written_cents int check (written_cents between 500 and 1000000),
  extra_link_cents int check (extra_link_cents between 100 and 1000000),
  social_cents int check (social_cents between 100 and 1000000),
  status text not null default 'active' check (status in ('active', 'paused')),
  verified_at timestamptz,
  verified_scope text check (verified_scope in ('domain', 'page')),
  verify_checked_at timestamptz,
  verify_failures int not null default 0,
  verify_error text,
  -- Admin switch: keep a listing off the public market.
  hidden boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, url)
);
create index if not exists bl_listings_owner_idx on public.bl_listings (owner_id, created_at desc);
create index if not exists bl_listings_domain_idx on public.bl_listings (domain);
create index if not exists bl_listings_market_idx on public.bl_listings (verified_at desc)
  where status = 'active' and verified_at is not null and not hidden;
create index if not exists bl_listings_verify_idx on public.bl_listings (verify_checked_at nulls first);

drop trigger if exists bl_listings_set_updated_at on public.bl_listings;
create trigger bl_listings_set_updated_at
  before update on public.bl_listings
  for each row execute function public.lx_set_updated_at();

create table if not exists public.bl_checkouts (
  id uuid primary key default gen_random_uuid(),
  buyer_id uuid not null references public.profiles(id) on delete cascade,
  amount_cents int not null check (amount_cents > 0),
  method text not null default 'coinpay' check (method in ('coinpay', 'balance')),
  coinpay_session_id text unique,
  status text not null default 'pending' check (status in ('pending', 'complete', 'failed')),
  event jsonb,
  completed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists bl_checkouts_buyer_idx on public.bl_checkouts (buyer_id, created_at desc);
create index if not exists bl_checkouts_pending_idx on public.bl_checkouts (created_at) where status = 'pending';

create table if not exists public.bl_orders (
  id uuid primary key default gen_random_uuid(),
  checkout_id uuid not null references public.bl_checkouts(id) on delete cascade,
  buyer_id uuid not null references public.profiles(id) on delete cascade,
  seller_id uuid not null references public.profiles(id) on delete cascade,
  -- Snapshots: the listing can be repriced or deleted while an order is open.
  listing_id uuid references public.bl_listings(id) on delete set null,
  listing_url text not null,
  listing_scope text not null default 'domain' check (listing_scope in ('domain', 'page')),
  rel text not null check (rel in ('sponsored', 'nofollow', 'dofollow')),
  turnaround_days int not null,
  placement text not null check (placement in ('link', 'post', 'written')),
  addons text[] not null default '{}',
  price_cents int not null check (price_cents > 0),
  fee_cents int not null check (fee_cents >= 0),
  target_url text not null,
  anchor text not null,
  extra_target_url text,
  extra_anchor text,
  brief text,
  status text not null default 'pending_payment' check (status in (
    'pending_payment', 'expired', 'paid', 'delivered', 'disputed', 'completed', 'refunded'
  )),
  placed_url text,
  due_at timestamptz,
  delivered_at timestamptz,
  release_at timestamptz,
  next_check_at timestamptz,
  check_failures int not null default 0,
  check_error text,
  closed_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (buyer_id <> seller_id),
  check (fee_cents < price_cents)
);
create index if not exists bl_orders_buyer_idx on public.bl_orders (buyer_id, created_at desc);
create index if not exists bl_orders_seller_idx on public.bl_orders (seller_id, created_at desc);
create index if not exists bl_orders_checkout_idx on public.bl_orders (checkout_id);
create index if not exists bl_orders_open_idx on public.bl_orders (status, next_check_at)
  where status in ('paid', 'delivered', 'disputed');

drop trigger if exists bl_orders_set_updated_at on public.bl_orders;
create trigger bl_orders_set_updated_at
  before update on public.bl_orders
  for each row execute function public.lx_set_updated_at();

create table if not exists public.bl_payouts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  amount_cents int not null check (amount_cents > 0),
  currency text not null,
  address text not null,
  status text not null default 'requested' check (status in ('requested', 'sent', 'confirmed', 'failed')),
  coinpay_payout_id text,
  tx_hash text,
  error text,
  created_at timestamptz not null default now(),
  settled_at timestamptz
);
create index if not exists bl_payouts_owner_idx on public.bl_payouts (owner_id, created_at desc);

-- owner_id null = the platform.
create table if not exists public.bl_ledger (
  id bigserial primary key,
  owner_id uuid references public.profiles(id) on delete set null,
  kind text not null check (kind in ('sale', 'platform_fee', 'refund', 'spend', 'payout', 'payout_reversed')),
  amount_cents int not null,
  order_id uuid references public.bl_orders(id) on delete set null,
  checkout_id uuid references public.bl_checkouts(id) on delete set null,
  payout_id uuid references public.bl_payouts(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists bl_ledger_owner_idx on public.bl_ledger (owner_id, created_at desc);
-- One entry of each kind per order, checkout and payout, whatever calls twice.
create unique index if not exists bl_ledger_order_once on public.bl_ledger (order_id, kind) where order_id is not null;
create unique index if not exists bl_ledger_checkout_once on public.bl_ledger (checkout_id, kind) where checkout_id is not null;
create unique index if not exists bl_ledger_payout_once on public.bl_ledger (payout_id, kind) where payout_id is not null;

alter table public.bl_sellers enable row level security;
alter table public.bl_listings enable row level security;
alter table public.bl_checkouts enable row level security;
alter table public.bl_orders enable row level security;
alter table public.bl_payouts enable row level security;
alter table public.bl_ledger enable row level security;
revoke all on public.bl_sellers, public.bl_listings, public.bl_checkouts,
  public.bl_orders, public.bl_payouts, public.bl_ledger from anon, authenticated;

-- ============================================================
-- The public market: verified, active, priced, with its rating. `in_network`
-- marks a site already in the automatic link exchange (lx_site).
-- ============================================================
create or replace view public.bl_market as
select l.id, l.owner_id, l.url, l.domain, l.niche, l.notes, l.rel, l.turnaround_days,
       l.link_cents, l.post_cents, l.written_cents, l.extra_link_cents, l.social_cents,
       least(l.link_cents, l.post_cents, l.written_cents) as from_cents,
       l.verified_at, l.verified_scope,
       r.dr, r.open_score, r.tranco_rank, r.checked_at as rated_at,
       coalesce(r.dr, r.open_score::numeric) as rating,
       exists (
         select 1 from public.lx_site s
         where s.user_id = l.owner_id
           and regexp_replace(lower(s.domain), '^www\.', '') = l.domain
           and s.backlinks_enabled and s.status = 'active' and not s.inappropriate_content
       ) as in_network
from public.bl_listings l
left join public.rating_domains r on r.domain = l.domain
where l.status = 'active' and not l.hidden and l.verified_at is not null
  and coalesce(l.link_cents, l.post_cents, l.written_cents) is not null;
revoke all on public.bl_market from anon, authenticated;

-- ============================================================
-- Mass create / update / delete. Set-based, so 5,000 rows is one statement and
-- ids never travel in a URL.
-- ============================================================

-- p_rows: [{url, domain, niche, notes, rel, turnaround_days, link_cents, ...}].
-- An existing (owner, url) is left alone unless p_update; then only the keys
-- present in the row change.
create or replace function public.bl_bulk_upsert(p_owner uuid, p_rows jsonb, p_update boolean, p_max int)
returns table (inserted int, updated int, skipped int)
language plpgsql security definer set search_path = public as $$
declare
  v_total int;
  v_ins int := 0;
  v_upd int := 0;
  v_have int;
begin
  perform pg_advisory_xact_lock(hashtextextended('bl_listings:' || p_owner::text, 0));

  create temp table if not exists bl_in (url text primary key, domain text, j jsonb) on commit drop;
  truncate bl_in;
  insert into bl_in
    select distinct on (e->>'url') e->>'url', e->>'domain', e
    from jsonb_array_elements(p_rows) with ordinality as t(e, n)
    order by e->>'url', n desc;
  select count(*) into v_total from bl_in;

  if p_update then
    update public.bl_listings l set
      niche            = case when i.j ? 'niche' then i.j->>'niche' else l.niche end,
      notes            = case when i.j ? 'notes' then i.j->>'notes' else l.notes end,
      rel              = case when i.j ? 'rel' then i.j->>'rel' else l.rel end,
      turnaround_days  = case when i.j ? 'turnaround_days' then (i.j->>'turnaround_days')::int else l.turnaround_days end,
      link_cents       = case when i.j ? 'link_cents' then (i.j->>'link_cents')::int else l.link_cents end,
      post_cents       = case when i.j ? 'post_cents' then (i.j->>'post_cents')::int else l.post_cents end,
      written_cents    = case when i.j ? 'written_cents' then (i.j->>'written_cents')::int else l.written_cents end,
      extra_link_cents = case when i.j ? 'extra_link_cents' then (i.j->>'extra_link_cents')::int else l.extra_link_cents end,
      social_cents     = case when i.j ? 'social_cents' then (i.j->>'social_cents')::int else l.social_cents end
    from bl_in i
    where l.owner_id = p_owner and l.url = i.url;
    get diagnostics v_upd = row_count;
  end if;

  insert into public.bl_listings (owner_id, url, domain, niche, notes, rel, turnaround_days,
      link_cents, post_cents, written_cents, extra_link_cents, social_cents)
    select p_owner, i.url, i.domain, i.j->>'niche', i.j->>'notes',
      coalesce(i.j->>'rel', 'sponsored'), coalesce((i.j->>'turnaround_days')::int, 7),
      (i.j->>'link_cents')::int, (i.j->>'post_cents')::int, (i.j->>'written_cents')::int,
      (i.j->>'extra_link_cents')::int, (i.j->>'social_cents')::int
    from bl_in i
    on conflict (owner_id, url) do nothing;
  get diagnostics v_ins = row_count;

  select count(*) into v_have from public.bl_listings where owner_id = p_owner;
  if v_have > p_max then
    raise exception 'listing limit reached: % of % allowed', v_have, p_max using errcode = 'check_violation';
  end if;

  return query select v_ins, v_upd, v_total - v_ins - v_upd;
end $$;

-- Which of an owner's listings a mass action covers: explicit ids, or every
-- row matching the dashboard's filter (p_ids null).
create or replace function public.bl_selected(p_owner uuid, p_ids uuid[], p_q text, p_state text)
returns setof uuid language sql stable security definer set search_path = public as $$
  select id from public.bl_listings
  where owner_id = p_owner
    and (p_ids is null or id = any(p_ids))
    and (p_ids is not null or coalesce(p_q, '') = ''
         or position(lower(p_q) in lower(url)) > 0 or position(lower(p_q) in lower(coalesce(niche, ''))) > 0)
    and (p_ids is not null or coalesce(p_state, '') = ''
         or (p_state = 'live' and status = 'active' and verified_at is not null and coalesce(link_cents, post_cents, written_cents) is not null)
         or (p_state = 'unverified' and verified_at is null)
         or (p_state = 'unpriced' and coalesce(link_cents, post_cents, written_cents) is null)
         or (p_state = 'paused' and status = 'paused'));
$$;

-- p_set: keys to overwrite (a price may be JSON null = stop offering it).
-- p_percent: then scale every offered price, clamped to the allowed range and
-- rounded to whole dollars once a price is over $10.
create or replace function public.bl_bulk_update(
  p_owner uuid, p_ids uuid[], p_q text, p_state text, p_set jsonb, p_percent numeric
) returns int language plpgsql security definer set search_path = public as $$
declare v_n int;
begin
  update public.bl_listings l set
    niche            = case when p_set ? 'niche' then p_set->>'niche' else l.niche end,
    notes            = case when p_set ? 'notes' then p_set->>'notes' else l.notes end,
    rel              = case when p_set ? 'rel' then p_set->>'rel' else l.rel end,
    status           = case when p_set ? 'status' then p_set->>'status' else l.status end,
    turnaround_days  = case when p_set ? 'turnaround_days' then (p_set->>'turnaround_days')::int else l.turnaround_days end,
    link_cents       = public.bl_scale(case when p_set ? 'link_cents' then (p_set->>'link_cents')::int else l.link_cents end, p_percent, 500),
    post_cents       = public.bl_scale(case when p_set ? 'post_cents' then (p_set->>'post_cents')::int else l.post_cents end, p_percent, 500),
    written_cents    = public.bl_scale(case when p_set ? 'written_cents' then (p_set->>'written_cents')::int else l.written_cents end, p_percent, 500),
    extra_link_cents = public.bl_scale(case when p_set ? 'extra_link_cents' then (p_set->>'extra_link_cents')::int else l.extra_link_cents end, p_percent, 100),
    social_cents     = public.bl_scale(case when p_set ? 'social_cents' then (p_set->>'social_cents')::int else l.social_cents end, p_percent, 100)
  where l.owner_id = p_owner and l.id in (select public.bl_selected(p_owner, p_ids, p_q, p_state));
  get diagnostics v_n = row_count;
  return v_n;
end $$;

create or replace function public.bl_scale(p_cents int, p_percent numeric, p_min int)
returns int language sql immutable set search_path = public as $$
  select case
    when p_cents is null then null
    when p_percent is null or p_percent = 0 then p_cents
    else greatest(p_min, least(1000000, (
      case when p_cents * (1 + p_percent / 100) >= 1000
        then round(p_cents * (1 + p_percent / 100) / 100) * 100
        else round(p_cents * (1 + p_percent / 100)) end)::int))
  end;
$$;

create or replace function public.bl_bulk_delete(p_owner uuid, p_ids uuid[], p_q text, p_state text)
returns int language plpgsql security definer set search_path = public as $$
declare v_n int;
begin
  delete from public.bl_listings l
  where l.owner_id = p_owner and l.id in (select public.bl_selected(p_owner, p_ids, p_q, p_state));
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- ============================================================
-- Money
-- ============================================================

create or replace function public.bl_balance(p_owner uuid)
returns bigint language sql stable security definer set search_path = public as $$
  select coalesce(sum(amount_cents), 0)::bigint from public.bl_ledger where owner_id = p_owner;
$$;

-- A paid checkout puts its orders to work. True only for the call that did it.
-- A late payment on a checkout we had already expired still counts.
create or replace function public.bl_settle_checkout(p_checkout uuid, p_event jsonb)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_status text;
begin
  select status into v_status from public.bl_checkouts where id = p_checkout for update;
  if not found or v_status = 'complete' then return false; end if;
  update public.bl_checkouts set status = 'complete', completed_at = now(), event = p_event where id = p_checkout;
  update public.bl_orders
    set status = 'paid', due_at = now() + make_interval(days => turnaround_days)
    where checkout_id = p_checkout and status in ('pending_payment', 'expired');
  return true;
end $$;

create or replace function public.bl_expire_checkout(p_checkout uuid)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_status text;
begin
  select status into v_status from public.bl_checkouts where id = p_checkout for update;
  if not found or v_status <> 'pending' then return false; end if;
  update public.bl_checkouts set status = 'failed' where id = p_checkout;
  update public.bl_orders set status = 'expired' where checkout_id = p_checkout and status = 'pending_payment';
  return true;
end $$;

-- Pay a pending checkout out of the buyer's own balance (refunds and sales).
create or replace function public.bl_pay_from_balance(p_checkout uuid)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_buyer uuid; v_amount int; v_status text;
begin
  select buyer_id, amount_cents, status into v_buyer, v_amount, v_status
    from public.bl_checkouts where id = p_checkout for update;
  if not found or v_status <> 'pending' then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended('bl_money:' || v_buyer::text, 0));
  if public.bl_balance(v_buyer) < v_amount then return false; end if;
  update public.bl_checkouts set method = 'balance' where id = p_checkout;
  insert into public.bl_ledger (owner_id, kind, amount_cents, checkout_id) values (v_buyer, 'spend', -v_amount, p_checkout);
  return public.bl_settle_checkout(p_checkout, '{"source":"balance"}'::jsonb);
end $$;

-- Release a held order to the seller. p_from: statuses the caller may close.
create or replace function public.bl_release_order(p_order uuid, p_from text[], p_reason text)
returns boolean language plpgsql security definer set search_path = public as $$
declare o public.bl_orders;
begin
  select * into o from public.bl_orders where id = p_order for update;
  if not found or not (o.status = any(p_from)) or o.status not in ('delivered', 'disputed') then return false; end if;
  update public.bl_orders set status = 'completed', closed_reason = p_reason, next_check_at = null where id = p_order;
  insert into public.bl_ledger (owner_id, kind, amount_cents, order_id)
    values (o.seller_id, 'sale', o.price_cents - o.fee_cents, p_order);
  insert into public.bl_ledger (owner_id, kind, amount_cents, order_id)
    values (null, 'platform_fee', o.fee_cents, p_order);
  return true;
end $$;

-- Full refund to the buyer's balance, which they can spend or withdraw.
create or replace function public.bl_refund_order(p_order uuid, p_from text[], p_reason text)
returns boolean language plpgsql security definer set search_path = public as $$
declare o public.bl_orders;
begin
  select * into o from public.bl_orders where id = p_order for update;
  if not found or not (o.status = any(p_from)) or o.status not in ('paid', 'delivered', 'disputed') then return false; end if;
  update public.bl_orders set status = 'refunded', closed_reason = p_reason, next_check_at = null where id = p_order;
  insert into public.bl_ledger (owner_id, kind, amount_cents, order_id)
    values (o.buyer_id, 'refund', o.price_cents, p_order);
  return true;
end $$;

-- Reserve the whole balance for a withdrawal. Null when under the minimum.
create or replace function public.bl_request_payout(p_owner uuid, p_address text, p_currency text, p_min int)
returns table (new_payout uuid, cents int)
language plpgsql security definer set search_path = public as $$
declare v_bal bigint; v_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('bl_money:' || p_owner::text, 0));
  v_bal := public.bl_balance(p_owner);
  if v_bal < p_min then return; end if;
  insert into public.bl_payouts (owner_id, amount_cents, currency, address)
    values (p_owner, v_bal::int, p_currency, p_address) returning id into v_id;
  insert into public.bl_ledger (owner_id, kind, amount_cents, payout_id) values (p_owner, 'payout', -v_bal::int, v_id);
  return query select v_id, v_bal::int;
end $$;

-- The transfer was refused before any money moved: give the balance back.
create or replace function public.bl_fail_payout(p_payout uuid, p_error text)
returns boolean language plpgsql security definer set search_path = public as $$
declare p public.bl_payouts;
begin
  select * into p from public.bl_payouts where id = p_payout for update;
  if not found or p.status <> 'requested' then return false; end if;
  update public.bl_payouts set status = 'failed', error = left(p_error, 500), settled_at = now() where id = p_payout;
  insert into public.bl_ledger (owner_id, kind, amount_cents, payout_id)
    values (p.owner_id, 'payout_reversed', p.amount_cents, p_payout);
  return true;
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'bl_bulk_upsert(uuid,jsonb,boolean,int)', 'bl_selected(uuid,uuid[],text,text)',
    'bl_bulk_update(uuid,uuid[],text,text,jsonb,numeric)', 'bl_scale(int,numeric,int)',
    'bl_bulk_delete(uuid,uuid[],text,text)', 'bl_balance(uuid)', 'bl_settle_checkout(uuid,jsonb)',
    'bl_expire_checkout(uuid)', 'bl_pay_from_balance(uuid)', 'bl_release_order(uuid,text[],text)',
    'bl_refund_order(uuid,text[],text)', 'bl_request_payout(uuid,text,text,int)', 'bl_fail_payout(uuid,text)'
  ] loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

-- Ownership checks, rating readings, live-link checks, releases and refunds.
do $$
begin
  if exists (select 1 from cron.job where jobname = 'crawlproof-backlinks') then
    perform cron.unschedule('crawlproof-backlinks');
  end if;
end $$;
select cron.schedule(
  'crawlproof-backlinks',
  '3,13,23,33,43,53 * * * *',
  $$
  select net.http_post(
    url := (select value from public.cron_config where key = 'site_url') || '/api/cron/backlinks',
    headers := jsonb_build_object(
      'content-type', 'application/json',
      'x-cron-secret', (select value from public.cron_config where key = 'cron_secret')
    ),
    body := '{}'::jsonb
  );
  $$
);
