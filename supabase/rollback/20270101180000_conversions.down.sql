-- Undo 20270101180000_conversions.sql. Balances already released stay with their
-- owners (they live in profiles.ad_bonus_credits); only the tracking goes away.
-- Export cv_orders, cv_rewards and cv_ledger first: they are financial records.
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname in ('crawlproof-conversions', 'crawlproof-conversions-outbox');
  end if;
end $$;
drop trigger if exists cv_track_bonus_spend on public.profiles;
do $$ declare r record; begin
  for r in select p.oid::regprocedure as f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname like 'cv\_%' loop
    execute format('drop function %s cascade', r.f);
  end loop;
  for r in select tablename from pg_tables where schemaname = 'public' and tablename like 'cv\_%' loop
    execute format('drop table public.%I cascade', r.tablename);
  end loop;
end $$;
alter table public.projects
  drop column if exists conversions_enabled,
  drop column if exists conversions_enabled_at,
  drop column if exists conversions_last_load_at;
notify pgrst, 'reload schema';
