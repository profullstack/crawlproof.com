-- Stats are on for every project, new and existing (Anthony, 2027-01-01).
-- The flag only lets events in: nothing is collected until a site carries the
-- tag. Nobody had turned it off when this was written: switching it off leaves
-- tracker_enabled_at set, so a row with the flag off and that column empty was
-- only ever at the old default. Those are the rows changed here.
alter table public.projects alter column tracker_enabled set default true;
alter table public.projects alter column tracker_enabled_at set default now();

update public.projects
   set tracker_enabled = true, tracker_enabled_at = now()
 where not tracker_enabled
   and tracker_enabled_at is null;
