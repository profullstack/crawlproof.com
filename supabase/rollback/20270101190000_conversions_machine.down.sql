-- Undo 20270101190000_conversions_machine.sql. Run before the conversions rollback.
-- Gateways keep selling and passes keep working; only the report goes away.
-- Export cv_machine_sales first: it is a financial record.
do $$ declare r record; begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'crawlproof-conversions-machine';
  end if;
  for r in select p.oid::regprocedure as f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname like 'cv\_machine\_%' loop
    execute format('drop function %s', r.f);
  end loop;
end $$;
drop table if exists public.cv_machine_batches, public.cv_machine_quotes, public.cv_machine_daily, public.cv_machine_sales, public.cv_gateways;
notify pgrst, 'reload schema';
