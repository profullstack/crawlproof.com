-- The few objects 20270101180000_conversions.sql expects, for an empty Postgres.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;
create schema if not exists auth;
create table auth.users (id uuid primary key, email text);
create table public.profiles (id uuid primary key references auth.users(id) on delete cascade, email text,
  is_admin boolean not null default false, credits_balance integer not null default 0, ad_bonus_credits integer not null default 0);
create table public.projects (id uuid primary key default gen_random_uuid(), owner_id uuid, name text, url text);
