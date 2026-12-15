// AI replies for the chat plugin. c0mpute first (house rule), OpenAI and
// Anthropic as alternating fallbacks. A visitor is waiting, so c0mpute gets a
// short leash (CHAT_C0MPUTE_TIMEOUT_MS, default 30 s) instead of the 15 minutes
// articles get; past that the paid fallback answers. The router is separate
// from lib/lx/backendAi's so a slow article job cannot park c0mpute for chat.

import {
  AiRouter,
  AnthropicProvider,
  C0mputeProvider,
  OpenAIProvider,
  type ChatMessage,
  type TextProvider,
} from "@profullstack/ai-providers";
import { recordAiSpend } from "@/lib/ai/spend";
import { c0mputeEnabled } from "@/lib/lx/backendAi";
import { env } from "@/lib/env";

export type ChatTurn = { role: "visitor" | "ai" | "human" | "system"; body: string };

const num = (v?: string) => (v && Number.isFinite(Number(v)) ? Number(v) : undefined);

let router: AiRouter | null = null;
function chatRouter(): AiRouter {
  if (router) return router;
  const models = (process.env.CHAT_C0MPUTE_MODELS ?? process.env.C0MPUTE_MODELS ?? process.env.C0MPUTE_MODEL ?? "")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean);
  const timeoutMs = num(process.env.CHAT_C0MPUTE_TIMEOUT_MS) ?? 30_000;
  const primary: TextProvider[] = c0mputeEnabled()
    ? [
        new C0mputeProvider({
          apiKey: process.env.C0MPUTE_API_KEY,
          baseUrl: process.env.C0MPUTE_URL,
          ...(models.length ? { models } : {}),
          timeoutMs,
          stallMs: Math.min(timeoutMs, 20_000),
        }),
      ]
    : [];
  // CHAT_*_API_KEY lets chat have a paid fallback without switching one on
  // for every other backend job (autoblog, ads) that reads the plain keys.
  const openaiKey = process.env.CHAT_OPENAI_API_KEY || env.openaiApiKey;
  const anthropicKey = process.env.CHAT_ANTHROPIC_API_KEY || env.anthropicApiKey;
  const fallback: TextProvider[] = [];
  if (openaiKey) fallback.push(new OpenAIProvider({ apiKey: openaiKey, timeoutMs: 30_000 }));
  if (anthropicKey) {
    fallback.push(
      new AnthropicProvider({
        apiKey: anthropicKey,
        timeoutMs: 30_000,
        ...(process.env.CHAT_ANTHROPIC_MODEL ? { model: process.env.CHAT_ANTHROPIC_MODEL } : {}),
      }),
    );
  }
  router = new AiRouter({ primary, fallback });
  return router;
}

export function chatAiStatus() {
  return chatRouter().status();
}

export function systemPrompt(site: { name: string; domain: string | null; about: string | null; humanEnabled: boolean }): string {
  return [
    `You are the chat assistant on ${site.name}${site.domain ? ` (${site.domain})` : ""}.`,
    "Answer visitors' questions about this site and its products briefly and plainly: two to four short sentences, no markdown headings.",
    "Only state facts from the notes below or that the visitor told you. If you do not know, say so; never invent prices, policies, dates or links.",
    site.humanEnabled
      ? 'If the visitor asks for a person, has a billing, account or urgent problem, or you cannot help, tell them to tap "Text a human" below the chat to reach a real person by SMS.'
      : "There is no human hand-off on this site; point people to the site's contact page when you cannot help.",
    "Never ask for passwords, card numbers or other secrets.",
    site.about ? `\nNotes about this site from its owner:\n${site.about.slice(0, 4000)}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** The last turns as provider messages. Human replies read as the assistant's side. */
export function toMessages(turns: ChatTurn[], max = 14): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (const t of turns.slice(-max)) {
    if (t.role === "system") continue;
    const role = t.role === "visitor" ? "user" : "assistant";
    const content = t.body.slice(0, 2000);
    const prev = out[out.length - 1];
    // Providers want alternating roles; merge runs of the same side.
    if (prev && prev.role === role) prev.content += `\n${content}`;
    else out.push({ role, content });
  }
  while (out.length && out[0].role !== "user") out.shift();
  return out;
}

export async function generateChatReply(
  system: string,
  turns: ChatTurn[],
): Promise<{ text: string; provider: string }> {
  const messages = toMessages(turns);
  if (!messages.length || messages[messages.length - 1].role !== "user") {
    throw new Error("nothing to answer");
  }
  const res = await chatRouter().generateText({
    system,
    messages,
    maxTokens: 400,
    temperature: 0.4,
    feature: "chat_reply",
  });
  void recordAiSpend({
    provider: res.provider as "c0mpute" | "openai" | "anthropic",
    model: res.provider === "c0mpute" ? `c0mpute/${res.model}` : res.model,
    feature: "chat_reply",
    inputTokens: res.usage?.inputTokens ?? 0,
    outputTokens: res.usage?.outputTokens ?? 0,
  });
  return { text: cleanReply(res.text), provider: String(res.provider) };
}

/** Small open models sometimes leak <think> blocks or wrap the answer in quotes. */
export function cleanReply(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/^<think>[\s\S]*$/i, "")
    .trim()
    .replace(/^"([\s\S]*)"$/, "$1")
    .slice(0, 2000)
    .trim();
}
