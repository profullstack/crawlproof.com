// The chat plugin's flows: a visitor message, the "Text a human" hand-off, and
// an SMS reply from the human. Routes stay thin and call these.

import { env } from "@/lib/env";
import { generateChatReply, systemPrompt } from "./ai";
import { pageContext, siteContext } from "./context";
import { handoffText, normalizePhone, relayText, sendToHuman, smsConfigured, type HumanText } from "./sms";
import {
  ChatError,
  MAX_BODY,
  addMessage,
  chatLive,
  db,
  conversationForSms,
  listMessages,
  loadChatProject,
  openConversation,
  recentHandoffs,
  setStatus,
  type ChatProject,
  type Conversation,
} from "./store";

export type PublicChatConfig = {
  enabled: true;
  title: string;
  greeting: string;
  accent: string | null;
  position: "right" | "left";
  human: boolean;
  humanLabel: string;
};

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export function siteName(p: Pick<ChatProject, "name" | "url">): string {
  if (p.name) return p.name;
  try {
    return p.url ? new URL(p.url).hostname : "this site";
  } catch {
    return "this site";
  }
}

export function siteDomain(p: Pick<ChatProject, "url">): string | null {
  try {
    return p.url ? new URL(p.url).hostname : null;
  } catch {
    return null;
  }
}

/** The private page where the human reads the whole chat and replies. */
export function operatorLink(c: Pick<Conversation, "operator_token">): string {
  return `${env.siteUrl.replace(/\/$/, "")}/chat/${c.operator_token}`;
}

export function humanAvailable(p: ChatProject): boolean {
  return Boolean(normalizePhone(p.chat_human_phone) && smsConfigured());
}

/** What /api/chat/v1/config serves. Never includes the phone or the prompt notes. */
export function publicChatConfig(p: ChatProject): PublicChatConfig {
  const c = (p.chat_config ?? {}) as Record<string, unknown>;
  const accent = str(c.accent, 32);
  const human = humanAvailable(p);
  return {
    enabled: true,
    title: str(c.title, 60) || `Chat with ${siteName(p)}`,
    greeting: str(c.greeting, 400) || (human
      ? "Hi! Ask me anything about this site. Want a person instead? Tap “Text a human”."
      : "Hi! Ask me anything about this site."),
    accent: /^#[0-9a-f]{3,8}$/i.test(accent) ? accent : null,
    position: c.position === "left" ? "left" : "right",
    human,
    humanLabel: str(c.humanLabel, 40) || "Text a human",
  };
}

export async function requireLiveProject(site: string): Promise<ChatProject> {
  const p = await loadChatProject(site);
  if (!chatLive(p)) throw new ChatError(404, "chat is not enabled for this site");
  return p;
}

/**
 * Write the AI's answer for a conversation. Runs after the response (the
 * widget polls), so a slow c0mpute job never holds a request open. A hand-off
 * that happened meanwhile wins: the AI stays quiet once a human is on it.
 */
export async function answerWithAi(p: ChatProject, conversationId: string, ctx?: unknown): Promise<void> {
  try {
    const turns = await listMessages(conversationId);
    const about = [p.chat_about || (await siteContext(p.url)), pageContext(ctx)].filter(Boolean).join("\n\n");
    const { text, provider } = await generateChatReply(
      systemPrompt({ name: siteName(p), domain: siteDomain(p), about: about || null, humanEnabled: humanAvailable(p) }),
      turns,
    );
    const { data } = await db()
      .from("chat_conversations")
      .select("status")
      .eq("id", conversationId)
      .maybeSingle();
    if (data?.status && data.status !== "ai") return;
    await addMessage(conversationId, "ai", text || "Sorry, I don't have an answer for that.", provider);
  } catch (e) {
    console.warn("[chat] ai reply failed", (e as Error).message);
    await addMessage(
      conversationId,
      "system",
      humanAvailable(p)
        ? "The assistant is not answering right now. Tap “Text a human” to reach a person."
        : "The assistant is not answering right now. Please try again in a minute.",
    ).catch(() => {});
  }
}

/**
 * A visitor's message. While the AI has the conversation it is queued for an
 * AI answer (returned as `answer` for the caller to run after responding);
 * once a human has it, it goes to their phone (`notify`, also run after
 * responding: a text from a SIM card can take most of a minute).
 */
export async function visitorMessage(
  p: ChatProject,
  c: Conversation,
  body: string,
  ctx?: unknown,
): Promise<{ answer: (() => Promise<void>) | null; notify: (() => Promise<void>) | null }> {
  await addMessage(c.id, "visitor", body);
  if (c.status === "ai") return { answer: () => answerWithAi(p, c.id, ctx), notify: null };
  if ((c.status === "waiting" || c.status === "human") && c.human_phone) {
    const phone = c.human_phone;
    return {
      answer: null,
      // The message is saved and on the operator page either way.
      notify: async () => {
        const sent = await sendToHuman(phone, relayText(c.code, body, operatorLink(c)));
        if (!sent.ok) console.warn("[chat] follow-up text failed", c.code, sent.error);
      },
    };
  }
  return { answer: null, notify: null };
}

const HANDOFFS_PER_HOUR = Number(process.env.CHAT_HANDOFFS_PER_HOUR ?? 20);

export async function requestHuman(
  p: ChatProject,
  c: Conversation,
  input: { name?: string | null; contact?: string | null; message?: string | null },
): Promise<{ status: Conversation["status"]; notify: (() => Promise<void>) | null }> {
  const phone = normalizePhone(p.chat_human_phone);
  if (!phone || !smsConfigured()) throw new ChatError(409, "this site has no human hand-off");
  if (c.status === "waiting" || c.status === "human") return { status: c.status, notify: null };
  if ((await recentHandoffs(p.id, 3600_000)) >= HANDOFFS_PER_HOUR) {
    throw new ChatError(429, "too many hand-offs right now, try again later");
  }
  const name = str(input.name, 80) || null;
  const contact = str(input.contact, 120) || null;
  if (input.message && str(input.message, 2000)) await addMessage(c.id, "visitor", str(input.message, 2000));
  const text = handoffText({
    code: c.code,
    site: siteDomain(p) ?? siteName(p),
    link: operatorLink(c),
    pageUrl: c.page_url,
    visitorName: name,
    visitorContact: contact,
    recent: await listMessages(c.id),
  });
  // Recorded before the text goes out. Sending first meant a slow send was
  // reported to the visitor as a failure while the human did get the text, and
  // their answer then had no open conversation to land in.
  await setStatus(c.id, {
    status: "waiting",
    human_phone: phone,
    visitor_name: name,
    visitor_contact: contact,
    human_requested_at: new Date().toISOString(),
  });
  await addMessage(
    c.id,
    "system",
    "We are texting a person now and they will reply here. You can keep typing; your messages go to them too." +
      (contact ? " If you close this page they can reach you at the contact you left." : ""),
  );
  return { status: "waiting", notify: () => notifyHandoff(c.id, c.code, phone, text) };
}

async function notifyHandoff(conversationId: string, code: string, phone: string, text: HumanText): Promise<void> {
  const sent = await sendToHuman(phone, text);
  if (sent.ok) return;
  console.error("[chat] hand-off text failed", code, sent.error);
  // Nobody was told, so give the visitor the button back, unless someone
  // already picked the chat up from the dashboard.
  const { data } = await db()
    .from("chat_conversations")
    .update({ status: "ai" })
    .eq("id", conversationId)
    .eq("status", "waiting")
    .select("id");
  if (data?.length) {
    await addMessage(conversationId, "system", "We could not text a person just now. Your chat is saved. Please try “Text a human” again in a few minutes.");
  }
}

/** The human's side of a chat: a reply from the operator page or the dashboard. */
export async function humanReply(c: Pick<Conversation, "id" | "status">, body: string, via: "link" | "dashboard"): Promise<void> {
  const text = body.trim();
  if (!text) throw new ChatError(400, "Type a reply.");
  if (text.length > MAX_BODY) throw new ChatError(413, `A reply can be at most ${MAX_BODY} characters.`);
  if (c.status === "closed") throw new ChatError(409, "That conversation is closed.");
  if (c.status !== "human") await setStatus(c.id, { status: "human" });
  await addMessage(c.id, "human", text, via);
}

export async function closeConversation(c: Pick<Conversation, "id" | "status">): Promise<void> {
  if (c.status === "closed") return;
  await setStatus(c.id, { status: "closed" });
  await addMessage(c.id, "system", "The conversation was closed. Thanks for chatting!");
}

/** An SMS from a human phone (smshub message.received). Returns where it went. */
export async function inboundSms(from: string, body: string): Promise<{ routed: boolean; conversation?: string }> {
  const phone = normalizePhone(from);
  if (!phone || !body.trim()) return { routed: false };
  const hit = await conversationForSms(phone, body);
  if (!hit || !hit.text) return { routed: false };
  const { conversation: c, text } = hit;
  if (/^(close|done|end)$/i.test(text)) {
    await closeConversation(c);
    return { routed: true, conversation: c.id };
  }
  if (c.status !== "human") await setStatus(c.id, { status: "human" });
  await addMessage(c.id, "human", text, "sms");
  return { routed: true, conversation: c.id };
}

export { openConversation };
