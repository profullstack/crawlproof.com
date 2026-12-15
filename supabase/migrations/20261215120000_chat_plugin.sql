-- AI chat plugin: an opt-in module of the drop-in tracker (/stats.js).
-- With chat_enabled, the same snippet loads /chat.js, a chat bubble answered by
-- AI on c0mpute (OpenAI / Anthropic only as fallback). "Text a human" hands the
-- conversation to the project's human over SMS through smshub; their SMS
-- replies come back into the visitor's chat window.
--
-- chat_config is served publicly by /api/chat/v1/config (title, greeting,
-- accent, human label), so it must never hold secrets. The prompt context
-- (chat_about) and the human's phone (chat_human_phone) stay server side.

alter table public.projects
  add column if not exists chat_enabled boolean not null default false;
alter table public.projects
  add column if not exists chat_enabled_at timestamptz;
alter table public.projects
  add column if not exists chat_config jsonb not null default '{}'::jsonb;
alter table public.projects
  add column if not exists chat_about text;
alter table public.projects
  add column if not exists chat_human_phone text;

create table if not exists public.chat_conversations (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  -- sha256 of the visitor's bearer token; the token itself only lives in the
  -- visitor's localStorage.
  token_hash text not null,
  -- Short reference the human can prefix an SMS reply with (#K7Q2) when more
  -- than one conversation is waiting on them.
  code text not null,
  visitor_id text,
  page_url text,
  ip_hash text,
  status text not null default 'ai' check (status in ('ai', 'waiting', 'human', 'closed')),
  -- The phone the hand-off was texted to; inbound SMS from it routes here.
  human_phone text,
  visitor_name text,
  visitor_contact text,
  human_requested_at timestamptz,
  created_at timestamptz not null default now(),
  last_message_at timestamptz not null default now()
);

create index if not exists chat_conversations_project_idx
  on public.chat_conversations(project_id, last_message_at desc);
create index if not exists chat_conversations_human_idx
  on public.chat_conversations(human_phone, last_message_at desc)
  where status in ('waiting', 'human');
create index if not exists chat_conversations_code_idx
  on public.chat_conversations(code);

create table if not exists public.chat_messages (
  id bigserial primary key,
  conversation_id uuid not null references public.chat_conversations(id) on delete cascade,
  role text not null check (role in ('visitor', 'ai', 'human', 'system')),
  body text not null,
  provider text,
  created_at timestamptz not null default now()
);

create index if not exists chat_messages_conversation_idx
  on public.chat_messages(conversation_id, id);

-- Service role only: the public API and the dashboard both go through the
-- server, which checks the visitor token or project access first.
alter table public.chat_conversations enable row level security;
alter table public.chat_messages enable row level security;
