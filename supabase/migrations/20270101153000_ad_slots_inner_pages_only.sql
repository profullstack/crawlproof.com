-- "Never on home page or pricing page" (Anthony, 2027-01-01), for the slots
-- whose owner asked for it. ad.js says when a unit sits on one of those pages
-- and /api/ads/serve answers such a slot with no ad. Other publishers keep the
-- default: for a one-page site the home page is the only place there is.
alter table public.ad_slots
  add column if not exists inner_pages_only boolean not null default false;

update public.ad_slots s
   set inner_pages_only = true
  from public.profiles p
 where p.id = s.owner_id
   and lower(p.email) in (
     'anthony@profullstack.com',
     'riotcoder+adnetwork-publishers@profullstack.com'
   );

-- A new slot follows its owner's other slots, whichever path creates it.
create or replace function public.ad_slots_inherit_inner_pages_only()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if not new.inner_pages_only then
    new.inner_pages_only := exists (
      select 1 from public.ad_slots s
       where s.owner_id = new.owner_id and s.inner_pages_only
    );
  end if;
  return new;
end;
$$;
revoke all on function public.ad_slots_inherit_inner_pages_only() from public, anon, authenticated;

drop trigger if exists ad_slots_inherit_inner_pages_only on public.ad_slots;
create trigger ad_slots_inherit_inner_pages_only
  before insert on public.ad_slots
  for each row execute function public.ad_slots_inherit_inner_pages_only();
