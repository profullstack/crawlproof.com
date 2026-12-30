-- The backlink job outlives pg_net's 5 s default, so its replies were logged as
-- timeouts and a real failure would look the same. Wait for the answer. It may
-- also carry its own copy of the app's secret (backlinks_cron_secret), falling
-- back to the shared one. Apply by hand. Idempotent.
select cron.schedule(
  'crawlproof-backlinks',
  '3,13,23,33,43,53 * * * *',
  $$
  select net.http_post(
    url := (select value from public.cron_config where key = 'site_url') || '/api/cron/backlinks',
    headers := jsonb_build_object(
      'content-type', 'application/json',
      'x-cron-secret', coalesce(
        (select value from public.cron_config where key = 'backlinks_cron_secret'),
        (select value from public.cron_config where key = 'cron_secret')
      )
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 280000
  );
  $$
);
