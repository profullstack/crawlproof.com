-- Machine sales: what crawlers and agents buy through an x402 gateway.
--
-- Kept apart from cv_orders on purpose. A day pass bought by a bot is a real sale
-- and never a human conversion: it is not in any experiment, it has no session, and
-- it never earns anyone a referral reward by itself (an anonymous payer is not a
-- verified first-time customer).
--
-- A gateway decides and charges on its own. These rows are a report of it, so
-- nothing here can block a paid request, open an unpaid one, or revoke a pass.
-- Undo: supabase/rollback/20270101190000_conversions_machine.down.sql

set lock_timeout = '5s';

create table if not exists public.cv_gateways (
  id text primary key check (id ~ '^[a-z0-9][a-z0-9._-]{0,79}$'),
  project_id uuid references public.projects(id) on delete set null,
  host text not null,
  runtime text,
  version text,
  enforcement_layer text,
  sandbox boolean not null default false,
  reporting boolean not null default true,
  -- Share of a sale that is ours rather than the site operator's, in basis points.
  fee_bps integer not null default 0 check (fee_bps between 0 and 10000),
  key_version integer not null default 1,
  last_seen_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists cv_gateways_project on public.cv_gateways (project_id);

create table if not exists public.cv_machine_sales (
  id bigserial primary key,
  gateway_id text not null references public.cv_gateways(id),
  ref text not null check (length(ref) between 1 and 200),
  -- Set for hosted-checkout sales. The return page and the webhook both report one.
  session_id text,
  channel text not null default 'x402',
  source text not null check (source in ('x402','checkout','nano','other')),
  sku text not null,
  route_key text,
  actor_class text not null,
  network text,
  asset text,
  -- Exact: some assets have 30 decimals.
  atomic_amount numeric(78,0),
  decimals integer check (decimals between 0 and 36),
  -- Null when nobody recorded a dollar value at the time. Never guessed later.
  usd_cents integer check (usd_cents >= 0),
  units integer not null default 1 check (units > 0),
  unit text not null default 'day',
  quote_id text,
  referral_code text,
  status text not null default 'settled' check (status in ('settled','refunded')),
  refunded_cents integer not null default 0,
  fulfillment_id text,
  fulfilled_at timestamptz,
  occurred_at timestamptz not null,
  recorded_at timestamptz not null default now(),
  sandbox boolean not null default false,
  unique (gateway_id, ref)
);
create unique index if not exists cv_machine_sales_session
  on public.cv_machine_sales (gateway_id, session_id) where session_id is not null;
create index if not exists cv_machine_sales_time on public.cv_machine_sales (occurred_at);

-- Counters only: no agent strings, addresses, wallets, proofs or pass tokens.
create table if not exists public.cv_machine_daily (
  day date not null,
  gateway_id text not null references public.cv_gateways(id) on delete cascade,
  actor_class text not null default '',
  sku text not null default '',
  network text not null default '',
  metric text not null,
  n bigint not null default 0,
  cents bigint not null default 0,
  primary key (day, gateway_id, actor_class, sku, network, metric)
);

-- One row per quote, so asking again is not a second challenge.
create table if not exists public.cv_machine_quotes (
  gateway_id text not null references public.cv_gateways(id) on delete cascade,
  quote_id text not null check (length(quote_id) between 1 and 120),
  at timestamptz not null default now(),
  settled_at timestamptz,
  primary key (gateway_id, quote_id)
);
-- A batch is counted once however many times its sender retries it.
create table if not exists public.cv_machine_batches (
  gateway_id text not null references public.cv_gateways(id) on delete cascade,
  batch_id text not null check (length(batch_id) between 8 and 120),
  at timestamptz not null default now(),
  primary key (gateway_id, batch_id)
);

create or replace function public.cv_machine_count(
  p_gateway text, p_day date, p_actor text, p_sku text, p_network text, p_metric text, p_n bigint, p_cents bigint)
returns void language sql security definer set search_path = '' as $$
  insert into public.cv_machine_daily (day, gateway_id, actor_class, sku, network, metric, n, cents)
  values (p_day, p_gateway, coalesce(p_actor, ''), coalesce(p_sku, ''), coalesce(p_network, ''), p_metric, p_n, p_cents)
  on conflict (day, gateway_id, actor_class, sku, network, metric)
  do update set n = public.cv_machine_daily.n + excluded.n, cents = public.cv_machine_daily.cents + excluded.cents;
$$;

-- One authenticated batch, all or nothing.
create or replace function public.cv_machine_ingest(p_gateway text, p_batch text, p_events jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare g public.cv_gateways%rowtype; e jsonb; m public.cv_machine_sales%rowtype; t text; v_day date; v_n bigint; v_net text;
        n_sales integer := 0; n_dup integer := 0; n_counts integer := 0; v_ref text; v_take integer;
begin
  select * into g from public.cv_gateways where id = p_gateway for update;
  if not found then raise exception 'unknown gateway'; end if;
  if not g.reporting then return jsonb_build_object('result', 'reporting_off'); end if;
  insert into public.cv_machine_batches (gateway_id, batch_id) values (p_gateway, p_batch) on conflict do nothing;
  if not found then return jsonb_build_object('result', 'duplicate'); end if;

  for e in select * from jsonb_array_elements(p_events) loop
    t := e->>'type';
    v_day := ((e->>'at')::timestamptz at time zone 'utc')::date;
    v_net := e->>'network';
    if t = 'sale' then
      insert into public.cv_machine_sales (gateway_id, ref, session_id, channel, source, sku, route_key, actor_class, network, asset,
        atomic_amount, decimals, usd_cents, units, unit, quote_id, referral_code, fulfillment_id, occurred_at, sandbox)
      values (p_gateway, e->>'ref', e->>'sessionId', coalesce(e->>'channel', 'x402'), e->>'source', e->>'sku', e->>'route', e->>'actor', v_net,
        e->>'asset', (e->>'atomicAmount')::numeric, (e->>'decimals')::int, (e->>'usdCents')::int, coalesce((e->>'units')::int, 1),
        coalesce(e->>'unit', 'day'), e->>'quoteId', e->>'referralCode', e->>'fulfillmentId', (e->>'at')::timestamptz, g.sandbox)
      on conflict do nothing;
      if not found then n_dup := n_dup + 1; continue; end if;
      n_sales := n_sales + 1;
      perform public.cv_machine_count(p_gateway, v_day, e->>'actor', e->>'sku', v_net, 'settled', 1, coalesce((e->>'usdCents')::bigint, 0));
      if e->>'usdCents' is null then perform public.cv_machine_count(p_gateway, v_day, e->>'actor', e->>'sku', v_net, 'settled_unpriced', 1, 0); end if;
      if coalesce(e->>'unit', 'day') = 'day' then perform public.cv_machine_count(p_gateway, v_day, e->>'actor', e->>'sku', v_net, 'pass_issued', 1, 0); end if;
      update public.cv_machine_quotes set settled_at = now() where gateway_id = p_gateway and quote_id = e->>'quoteId' and settled_at is null;
      if found then perform public.cv_machine_count(p_gateway, v_day, e->>'actor', '', '', 'quote_settled', 1, 0); end if;
    elsif t = 'challenge' then
      insert into public.cv_machine_quotes (gateway_id, quote_id) values (p_gateway, e->>'quoteId') on conflict do nothing;
      -- Asking again for the same quote is a retry, not another chance to sell.
      if found then
        perform public.cv_machine_count(p_gateway, v_day, e->>'actor', e->>'sku', '', 'quote', 1, 0);
        perform public.cv_machine_count(p_gateway, v_day, e->>'actor', e->>'sku', '', 'eligible', 1, 0);
      end if;
    elsif t in ('refund', 'fulfilled') then
      v_ref := e->>'ref';
      select * into m from public.cv_machine_sales where gateway_id = p_gateway and ref = v_ref for update;
      if not found then n_dup := n_dup + 1; continue; end if;
      if t = 'refund' and m.status <> 'refunded' then
        v_take := least(coalesce((e->>'usdCents')::int, m.usd_cents, 0), coalesce(m.usd_cents, 0));
        update public.cv_machine_sales set status = 'refunded', refunded_cents = v_take where id = m.id;
        perform public.cv_machine_count(p_gateway, v_day, m.actor_class, m.sku, m.network, 'refunded', 1, v_take);
      elsif t = 'fulfilled' and m.fulfilled_at is null then
        update public.cv_machine_sales set fulfilled_at = (e->>'at')::timestamptz, fulfillment_id = coalesce(e->>'fulfillmentId', fulfillment_id) where id = m.id;
        perform public.cv_machine_count(p_gateway, v_day, m.actor_class, m.sku, m.network, 'fulfilled', 1, 0);
      end if;
    elsif t = 'count' and e->>'metric' in ('free_use','pass_use','eligible','proof','verified','failed','unavailable','pending') then
      v_n := (e->>'n')::bigint;
      perform public.cv_machine_count(p_gateway, v_day, e->>'actor', e->>'sku', v_net, e->>'metric', v_n, 0);
      n_counts := n_counts + 1;
    end if;
  end loop;
  update public.cv_gateways set last_seen_at = now(), version = coalesce(p_events->0->>'gatewayVersion', version) where id = p_gateway;
  return jsonb_build_object('result', 'ok', 'sales', n_sales, 'duplicates', n_dup, 'counts', n_counts);
end $$;

-- Totals for the dashboard. One project, or everything when null (operators only;
-- the page checks who is asking). Sandbox gateways are never added to real ones.
create or replace function public.cv_machine_report(p_project uuid, p_days integer, p_sandbox boolean default false)
returns jsonb language sql stable security definer set search_path = '' as $$
  with g as (select * from public.cv_gateways where (p_project is null or project_id = p_project) and sandbox = p_sandbox),
  d as (select x.*, g.host, g.fee_bps from public.cv_machine_daily x join g on g.id = x.gateway_id
         where x.day > (now() at time zone 'utc')::date - p_days)
  select jsonb_build_object(
    'rows', coalesce((select jsonb_agg(r order by r->>'host', r->>'metric') from (
       select jsonb_build_object('host', host, 'gateway', gateway_id, 'actor', actor_class, 'sku', sku, 'network', network,
         'metric', metric, 'n', sum(n), 'cents', sum(cents)) as r
       from d group by host, gateway_id, actor_class, sku, network, metric) q), '[]'::jsonb),
    'totals', coalesce((select jsonb_object_agg(metric, jsonb_build_object('n', n, 'cents', c)) from (
       select metric, sum(n) as n, sum(cents) as c from d group by metric) q), '{}'::jsonb),
    'fees_cents', coalesce((select sum((cents * case when metric = 'refunded' then -1 else 1 end) * fee_bps / 10000)::bigint from d where metric in ('settled','refunded')), 0),
    'gateways', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'host', host, 'runtime', runtime, 'version', version, 'last_seen_at', last_seen_at, 'reporting', reporting)) from g), '[]'::jsonb));
$$;

create or replace function public.cv_machine_prune()
returns void language sql security definer set search_path = '' as $$
  delete from public.cv_machine_quotes where at < now() - interval '30 days';
  delete from public.cv_machine_batches where at < now() - interval '30 days';
$$;

do $$
declare t text; f text;
begin
  foreach t in array array['cv_gateways','cv_machine_sales','cv_machine_daily','cv_machine_quotes','cv_machine_batches'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
    execute format('grant all on table public.%I to service_role', t);
  end loop;
  for f in select format('public.%I(%s)', p.proname, pg_get_function_identity_arguments(p.oid))
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'cv\_machine\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crawlproof-conversions-machine', '41 4 * * *', 'select public.cv_machine_prune()');
  end if;
end $$;

reset lock_timeout;
notify pgrst, 'reload schema';
