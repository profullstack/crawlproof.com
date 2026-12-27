-- Feedback survey: an opt-in module of the drop-in tracker (/stats.js), like
-- careers. Customers already paste the stats snippet; with feedback_enabled the
-- same snippet lazy-loads /feedback.js, which shows one random single-choice
-- question (with an optional "Other" text box) in a small corner card and
-- posts the answer back. It tells the site owner why visitors hesitate, don't
-- sign up, or don't pay.
--
-- Unlike careers this defaults ON: it is a low-friction, always-useful plugin,
-- so every existing and new project gets it unless the owner turns it off.
-- Nothing is served unless the project has BOTH tracker_enabled and
-- feedback_enabled — the survey is a tracker module, not a standalone product.

alter table public.projects
  add column if not exists feedback_enabled boolean not null default true;

alter table public.projects
  add column if not exists feedback_enabled_at timestamptz;

create index if not exists projects_feedback_enabled_idx
  on public.projects(feedback_enabled) where feedback_enabled;

-- ── feedback_responses ─────────────────────────────────────────────────────
-- One row per answered question. Written by /api/tracker/v1/feedback via the
-- service role (visitors have no session); read by project members/owners.
-- `question_id` and `question_prompt` are both stored so answers group by a
-- stable id even if the prompt copy changes later. `answer` is always a
-- configured option or the literal 'Other'; the free text lives in other_text.
create table if not exists public.feedback_responses (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  question_id text not null,
  question_prompt text not null,
  answer text not null,
  other_text text,
  path text,
  source_url text,
  referrer text,
  user_agent text,
  -- Salted hash of the client IP, for the per-source hourly cap. Never the raw IP.
  ip_hash text,
  created_at timestamptz not null default now()
);

create index if not exists feedback_responses_project_created_idx
  on public.feedback_responses(project_id, created_at desc);

create index if not exists feedback_responses_project_question_idx
  on public.feedback_responses(project_id, question_id);

alter table public.feedback_responses enable row level security;

-- Owner + member select policies side by side (RLS OR's them), same pairing as
-- job_applications: is_project_editor covers project/org members, the owner_id
-- clause covers a solo owner. No insert/update/delete policies — only the
-- service role (which bypasses RLS) writes, from the public intake endpoint.
create policy "feedback_responses owner select"
  on public.feedback_responses for select
  using (project_id in (select id from public.projects where owner_id = auth.uid()));

create policy "feedback_responses member select"
  on public.feedback_responses for select
  using (public.is_project_editor(project_id, auth.uid()));
