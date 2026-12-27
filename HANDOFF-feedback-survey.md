# HANDOFF — stats.js feedback survey plugin (code-complete, deploy pending go)

Repo: crawlproof.com. Branch: `survey-plugin` (1 commit on `origin/master`).
Durable copy: `~/deliverables/crawlproof-feedback-survey/` (patch + bundle).

## Done (built, typechecked, unit-tested, committed)
A feedback-gathering plugin on the drop-in stats tracker, alongside careers:
- `lib/feedback/questions.ts` — generic conversion-focused question pool +
  `pickQuestion`/`findQuestion`/`canonicalAnswer` (shared by widget + API).
- `supabase/migrations/20261227120000_feedback_survey.sql` — adds
  `projects.feedback_enabled` (**default true** = on for every project) +
  `feedback_responses` table with owner/member RLS (service-role writes).
- `app/feedback.js/route.ts` — self-contained corner-card widget: one random
  multiple-choice question + optional "Other" text; no deps, never throws into
  the host page; per-visitor throttle (180d after answer / 7d after dismiss);
  honeypot.
- `app/api/tracker/v1/feedback/route.ts` — GET {enabled, random question};
  POST validates against the pool, per-IP-hash hourly cap, stores + emails the
  project owner (`sendFeedbackResponseEmail`, Resend). Mirrors careers/apply.
- `app/stats.js/route.ts` — loads `/feedback.js` after the page settles (opt
  out with `data-feedback="off"`).
- Dashboard: Stats → "Feedback survey" plugin card + toggle (`setFeedbackEnabled`),
  default on.
- `tests/feedback-questions.test.ts` — 6 tests, pass. Full `tsc --noEmit` clean.

## Deploy (two steps; do the migration FIRST)
crawlproof runs on dev2 at `/home/anthony/www/crawlproof.com` via `deploy-app.sh`
(same pattern as feedback.profullstack.com). GitHub may be archived — if so,
deploy manually: fetch this branch into that checkout's `app/` and run
`deploy-app.sh survey-plugin` (builds image, swaps container, health-checks,
`--rollback` available).

1. **Migration (BLOCKER — needs Anthony's call):** crawlproof's DB is
   **self-hosted Supabase** (`supabase.crawlproof.com`), NOT supabase.com, so the
   Supabase MCP can't apply it and there's no standard migration step in the
   deploy. Applying needs a direct connection to the live flagship Postgres with
   `SUPABASE_DB_PASSWORD` (in the dev2 `app.env`). The migration is additive and
   idempotent (`ADD COLUMN IF NOT EXISTS` default true + `CREATE TABLE IF NOT
   EXISTS`), but I won't run DDL on the live flagship DB mid incident-recovery
   via an unconfirmed path. **Tell me the standard way you push a migration to
   supabase.crawlproof.com (supabase db push --db-url …? a fleet script? the
   host where Postgres is reachable?) and I'll run it, then deploy.**
2. **App deploy:** after the migration, deploy the branch to dev2.

Do NOT deploy the app before the migration: the widget stays silent without the
table/column, but the dashboard toggle would error (missing column).

## Note
This flips the survey ON by default for every crawlproof project, so it shows on
customers' sites. That is the requested behaviour ("enable by default on all
properties") — confirming it's intended before the customer-facing rollout.
