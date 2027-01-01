-- AI chat is on for every project, new and existing (Anthony, 2027-01-01), the
-- way stats, feedback and conversions already are. It still needs the stats tag
-- on the page; data-chat="off" on the tag, or the Stats tab, turns it off.
alter table public.projects alter column chat_enabled set default true;
alter table public.projects alter column chat_enabled_at set default now();

-- A row with chat off and no chat_enabled_at was only ever at the old default.
-- Hosts kept off: mail, the vault, sign-in and wallet-recovery pages, and sites
-- whose owners asked for no add-ons.
update public.projects
   set chat_enabled = true, chat_enabled_at = now()
 where not chat_enabled
   and chat_enabled_at is null
   and coalesce(substring(lower(url) from '^https?://(?:www\.)?([^/:?#]+)'), '') not in (
     'webmail.pit.world', 'webmail.profullstack.com', 'app.logicsrc.com', 'openaccess.logicsrc.com',
     'deadman.switch.pit.world', 'airdpx.com', 'complymist.com', 'vipvap.xyz', 'preshy.dev',
     'tomahawkedison.com', 'vu1nz.com'
   );

-- "Text a human" on a new project goes to the same person as on the owner's
-- other projects in that organization, so it works without another visit to
-- the settings. No number there: the chat is AI only and does not offer it.
create or replace function public.projects_inherit_chat_phone()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if new.chat_human_phone is null and new.organization_id is not null then
    select p.chat_human_phone into new.chat_human_phone
      from public.projects p
     where p.owner_id = new.owner_id
       and p.organization_id = new.organization_id
       and p.chat_human_phone is not null
     order by p.chat_enabled_at desc nulls last
     limit 1;
  end if;
  return new;
end;
$$;
revoke all on function public.projects_inherit_chat_phone() from public, anon, authenticated;

drop trigger if exists projects_inherit_chat_phone on public.projects;
create trigger projects_inherit_chat_phone
  before insert on public.projects
  for each row execute function public.projects_inherit_chat_phone();

update public.projects t
   set chat_human_phone = s.phone
  from (
    select distinct on (owner_id, organization_id) owner_id, organization_id, chat_human_phone as phone
      from public.projects
     where chat_human_phone is not null and organization_id is not null
     order by owner_id, organization_id, chat_enabled_at desc nulls last
  ) s
 where t.owner_id = s.owner_id
   and t.organization_id = s.organization_id
   and t.chat_enabled
   and t.chat_human_phone is null;
