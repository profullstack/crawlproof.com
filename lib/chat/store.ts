// Conversation storage for the chat plugin. Everything goes through the service
// client; callers have already checked the visitor token or project access.

import { createHash, randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { serviceClient } from "@/lib/supabase/service";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SB = SupabaseClient<any>;

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_BODY = 2000;

export type ChatStatus = "ai" | "waiting" | "human" | "closed";
export type ChatRole = "visitor" | "ai" | "human" | "system";
export type ChatMessageRow = { id: number; role: ChatRole; body: string; created_at: string };
export type Conversation = {
  id: string;
  project_id: string;
  token_hash: string;
  code: string;
  operator_token: string;
  status: ChatStatus;
  page_url: string | null;
  human_phone: string | null;
  visitor_name: string | null;
  visitor_contact: string | null;
  created_at: string;
  last_message_at: string;
};

export type ChatProject = {
  id: string;
  name: string | null;
  url: string | null;
  tracker_enabled: boolean;
  chat_enabled: boolean;
  chat_config: Record<string, unknown> | null;
  chat_about: string | null;
  chat_human_phone: string | null;
};

export class ChatError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");

// No 0/O/1/I so a code read off a phone screen is typed right.
const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export function newCode(): string {
  const b = randomBytes(4);
  let s = "";
  for (const x of b) s += CODE_ALPHABET[x % CODE_ALPHABET.length];
  return s;
}

export function db(): SB {
  return serviceClient() as SB;
}

export async function loadChatProject(site: string, sb: SB = db()): Promise<ChatProject | null> {
  if (!UUID.test(site)) return null;
  const { data } = await sb
    .from("projects")
    .select("id, name, url, tracker_enabled, chat_enabled, chat_config, chat_about, chat_human_phone")
    .eq("id", site)
    .maybeSingle();
  return (data as ChatProject | null) ?? null;
}

/** Live means the tracker AND the chat module are on, same rule as careers and WebMCP. */
export function chatLive(p: ChatProject | null): p is ChatProject {
  return Boolean(p && p.tracker_enabled && p.chat_enabled);
}

export async function createConversation(
  projectId: string,
  meta: { visitorId?: string | null; pageUrl?: string | null; ipHash?: string | null },
  sb: SB = db(),
): Promise<{ conversation: Conversation; token: string }> {
  const token = randomBytes(24).toString("base64url");
  const { data, error } = await sb
    .from("chat_conversations")
    .insert({
      project_id: projectId,
      token_hash: sha256(token),
      code: newCode(),
      visitor_id: meta.visitorId?.slice(0, 100) ?? null,
      page_url: meta.pageUrl?.slice(0, 1000) ?? null,
      ip_hash: meta.ipHash ?? null,
    })
    .select("*")
    .single();
  if (error || !data) throw new ChatError(500, error?.message ?? "could not start a conversation");
  return { conversation: data as Conversation, token };
}

/** The conversation a visitor token opens, or a 404 (never says which part was wrong). */
export async function openConversation(
  projectId: string,
  conversationId: string,
  token: string,
  sb: SB = db(),
): Promise<Conversation> {
  if (!UUID.test(conversationId) || !token) throw new ChatError(404, "conversation not found");
  const { data } = await sb
    .from("chat_conversations")
    .select("*")
    .eq("id", conversationId)
    .eq("project_id", projectId)
    .maybeSingle();
  const c = data as Conversation | null;
  if (!c || c.token_hash !== sha256(token)) throw new ChatError(404, "conversation not found");
  return c;
}

const OPERATOR_TOKEN = /^[0-9a-f]{32}$/;

/** The conversation an operator link opens. The link is the whole credential. */
export async function openOperatorConversation(token: string, sb: SB = db()): Promise<Conversation> {
  if (!OPERATOR_TOKEN.test(token)) throw new ChatError(404, "conversation not found");
  const { data } = await sb.from("chat_conversations").select("*").eq("operator_token", token).maybeSingle();
  if (!data) throw new ChatError(404, "conversation not found");
  return data as Conversation;
}

export async function addMessage(
  conversationId: string,
  role: ChatRole,
  body: string,
  provider: string | null = null,
  sb: SB = db(),
): Promise<ChatMessageRow> {
  const { data, error } = await sb
    .from("chat_messages")
    .insert({ conversation_id: conversationId, role, body: body.slice(0, MAX_BODY), provider })
    .select("id, role, body, created_at")
    .single();
  if (error || !data) throw new ChatError(500, error?.message ?? "could not save the message");
  await sb
    .from("chat_conversations")
    .update({ last_message_at: new Date().toISOString() })
    .eq("id", conversationId);
  return data as ChatMessageRow;
}

export async function listMessages(
  conversationId: string,
  after = 0,
  sb: SB = db(),
): Promise<ChatMessageRow[]> {
  const { data } = await sb
    .from("chat_messages")
    .select("id, role, body, created_at")
    .eq("conversation_id", conversationId)
    .gt("id", after)
    .order("id", { ascending: true })
    .limit(200);
  return (data as ChatMessageRow[] | null) ?? [];
}

export async function setStatus(
  conversationId: string,
  patch: Partial<Pick<Conversation, "status" | "human_phone" | "visitor_name" | "visitor_contact">> & {
    human_requested_at?: string;
  },
  sb: SB = db(),
): Promise<void> {
  await sb.from("chat_conversations").update(patch).eq("id", conversationId);
}

/** Recent hand-offs a project made, for the per-project SMS cap. */
export async function recentHandoffs(projectId: string, sinceMs: number, sb: SB = db()): Promise<number> {
  const { count } = await sb
    .from("chat_conversations")
    .select("id", { count: "exact", head: true })
    .eq("project_id", projectId)
    .gte("human_requested_at", new Date(Date.now() - sinceMs).toISOString());
  return count ?? 0;
}

/**
 * Which conversation an SMS from `phone` answers. A leading #CODE picks one
 * explicitly; otherwise the most recently active conversation waiting on that
 * phone in the last 24 hours.
 */
export async function conversationForSms(
  phone: string,
  body: string,
  sb: SB = db(),
): Promise<{ conversation: Conversation; text: string } | null> {
  const m = body.match(/^\s*#([2-9A-HJ-NP-Z]{4})\b[\s:,-]*/i);
  const since = new Date(Date.now() - 24 * 3600_000).toISOString();
  if (m) {
    const { data } = await sb
      .from("chat_conversations")
      .select("*")
      .eq("code", m[1].toUpperCase())
      .eq("human_phone", phone)
      .order("last_message_at", { ascending: false })
      .limit(1);
    const c = (data as Conversation[] | null)?.[0];
    if (c) return { conversation: c, text: body.slice(m[0].length).trim() };
  }
  const { data } = await sb
    .from("chat_conversations")
    .select("*")
    .eq("human_phone", phone)
    .in("status", ["waiting", "human"])
    .gte("last_message_at", since)
    .order("last_message_at", { ascending: false })
    .limit(1);
  const c = (data as Conversation[] | null)?.[0];
  return c ? { conversation: c, text: body.trim() } : null;
}
