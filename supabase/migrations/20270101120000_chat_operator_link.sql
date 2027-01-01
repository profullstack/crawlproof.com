-- One private link per chat for the person answering it:
-- https://crawlproof.com/chat/<operator_token>. Whoever holds it can read that
-- one conversation and reply, without signing in, so it is random (122 bits),
-- only ever sent to the project's human or shown to project editors, and never
-- returned by the visitor API. Existing conversations get one each too.
alter table public.chat_conversations
  add column if not exists operator_token text not null
  default replace(gen_random_uuid()::text, '-', '');

create unique index if not exists chat_conversations_operator_token_idx
  on public.chat_conversations(operator_token);
