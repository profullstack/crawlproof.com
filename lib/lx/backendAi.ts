import type Anthropic from "@anthropic-ai/sdk";
import type OpenAI from "openai";
import {
  AiRouter,
  C0mputeProvider,
  generateObjectOn,
} from "@profullstack/ai-providers";
import { z } from "zod/v4";
import { recordAiSpend } from "@/lib/ai/spend";

export type BackendAiProvider = "c0mpute";

type StructuredOutputArgs<T> = {
  name: string;
  schema: z.ZodType<T>;
  system: string;
  user: string;
  maxTokens: number;
  // Left from when paid models stood behind c0mpute. Callers still pass them; nothing reads them.
  anthropicModel?: string;
  openaiModel?: string;
  anthropic?: Anthropic | null;
  openai?: OpenAI | null;
  preference?: string;
  anthropicCacheSystemPrompt?: boolean;
  anthropicEffort?: "low" | "medium" | "high" | false;
  openaiStructuredOutputs?: boolean;
  /** The JSON schema to ask for, when it should differ from the one `schema` gives. */
  openaiJsonSchema?: Record<string, unknown>;
  /**
   * Replaces `schema` when checking the answer. A small open model is not held
   * to the schema, and for some callers a near miss is worth keeping rather than
   * failing. Throw to reject the answer (it gets a repair round, then fails).
   */
  c0mputeParse?: (value: unknown) => T;
};

/**
 * c0mpute writes every text call: the peer network through Infernet. No paid
 * provider stands behind it; when it fails the caller gets the error.
 * C0MPUTE_DISABLED=1 turns c0mpute, and with it all backend AI text, off.
 */
export function c0mputeEnabled(): boolean {
  return !/^(1|true|yes|on)$/i.test(process.env.C0MPUTE_DISABLED ?? "");
}

let router: AiRouter | null = null;
let stepRouter: AiRouter | null = null;
function backendRouter(): AiRouter {
  return (router ??= makeRouter({}));
}
/**
 * Writing is many short calls, so it gets its own places and short limits. In
 * the shared queue it waited behind fifty DNS audits, each holding one of two
 * places for minutes, and no article moved.
 */
function writingRouter(): AiRouter {
  return (stepRouter ??= makeRouter({ concurrency: 2, timeoutMs: 240_000, stallMs: 60_000 }));
}
function makeRouter(limits: { concurrency?: number; timeoutMs?: number; stallMs?: number }): AiRouter {
  const models = (process.env.C0MPUTE_MODELS ?? process.env.C0MPUTE_MODEL ?? "")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean);
  const num = (v?: string) => (v && Number.isFinite(Number(v)) ? Number(v) : undefined);
  return new AiRouter({
    primary: c0mputeEnabled()
      ? [
          new C0mputeProvider({
            apiKey: process.env.C0MPUTE_API_KEY,
            baseUrl: process.env.C0MPUTE_URL,
            ...(models.length ? { models } : {}),
            concurrency: limits.concurrency ?? num(process.env.C0MPUTE_CONCURRENCY),
            stallMs: limits.stallMs ?? num(process.env.C0MPUTE_STALL_MS),
            // Articles run to thousands of tokens on CPU nodes.
            timeoutMs: limits.timeoutMs ?? num(process.env.C0MPUTE_TIMEOUT_MS) ?? 900_000,
          }),
        ]
      : [],
    fallback: [],
  });
}

export function backendAiStatus() {
  return backendRouter().status();
}

/** Whether backend AI text is on. The arguments are left from the paid tier and are not read. */
export function hasBackendAiTextProvider(_paidKeys: {
  anthropicApiKey?: string;
  openaiApiKey?: string;
} = {}): boolean {
  return c0mputeEnabled();
}

export async function generateStructuredOutput<T>(
  args: StructuredOutputArgs<T>,
): Promise<{ provider: BackendAiProvider; output: T }> {
  if (!c0mputeEnabled()) {
    throw new Error("No backend AI provider: c0mpute is disabled (C0MPUTE_DISABLED).");
  }
  try {
    const { value } = await backendRouter().run(
      (p: { name: string }) => generateWithC0mpute(args, p as C0mputeProvider),
      { feature: args.name },
    );
    return { provider: "c0mpute", output: value };
  } catch (err) {
    // Same prefix as before, so log searches and alerts keep matching.
    throw new Error(
      `Backend AI generation failed (${
        err instanceof Error ? err.message.replace(/^AI generation failed \(|\)$/g, "") : String(err)
      })`,
    );
  }
}

/** Plain text from c0mpute, for work split into steps small enough for an open model. */
export async function generateBackendText(args: { name: string; system: string; user: string; maxTokens: number }): Promise<string> {
  if (!c0mputeEnabled()) throw new Error("No backend AI provider: c0mpute is disabled (C0MPUTE_DISABLED).");
  try {
    const { value } = await writingRouter().run((p) => p.generate({ system: args.system, user: args.user, maxTokens: args.maxTokens, temperature: 0.5 }), { feature: args.name });
    void recordAiSpend({ provider: "c0mpute", model: `c0mpute/${value.model}`, feature: args.name, inputTokens: value.usage.inputTokens, outputTokens: value.usage.outputTokens });
    return value.text;
  } catch (err) {
    throw new Error(`Backend AI generation failed (${err instanceof Error ? err.message.replace(/^AI generation failed \(|\)$/g, "") : String(err)})`);
  }
}

async function generateWithC0mpute<T>(
  args: StructuredOutputArgs<T>,
  provider: C0mputeProvider,
): Promise<T> {
  const jsonSchema =
    args.openaiJsonSchema ??
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (z.toJSONSchema(args.schema as any) as Record<string, unknown>);
  const out = await generateObjectOn<T>(provider, {
    name: args.name,
    schema: args.c0mputeParse ?? args.schema,
    jsonSchema,
    system: args.system,
    user: args.user,
    maxTokens: args.maxTokens,
    temperature: 0.4,
  });
  void recordAiSpend({
    provider: "c0mpute",
    model: `c0mpute/${out.model}`,
    feature: args.name,
    inputTokens: out.usage.inputTokens,
    outputTokens: out.usage.outputTokens,
  });
  return out.object;
}
