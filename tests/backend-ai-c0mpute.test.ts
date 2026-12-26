import { describe, expect, it, vi } from "vitest";
import { z } from "zod/v4";

// The router is a lazy singleton that captures fetch when first built, so the
// stub goes in before the module is imported.
const calls: string[] = [];
vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
  calls.push(String(url));
  if (String(url).endsWith("/api/chat")) {
    const body = JSON.parse(String(init?.body));
    expect(body.p2p_only).toBe(true);
    return Response.json({ jobId: "j1", source: "p2p", model: body.modelName });
  }
  const sse =
    'event: meta\ndata: {"model":"qwen-test"}\n\n' +
    'event: token\ndata: {"text":"```json\\n{\\"headline\\":\\"Hi\\"}\\n```"}\n\n' +
    "event: done\ndata: {}\n\n";
  return new Response(sse, { headers: { "content-type": "text/event-stream" } });
});

const { generateStructuredOutput, hasBackendAiTextProvider } = await import("@/lib/lx/backendAi");

describe("backend AI runs on c0mpute only", () => {
  it("counts c0mpute as a provider with no paid key", () => {
    expect(hasBackendAiTextProvider({})).toBe(true);
  });

  it("answers from c0mpute and never touches the paid clients", async () => {
    const paid = {
      responses: { create: vi.fn() },
      messages: { stream: vi.fn() },
    };
    const res = await generateStructuredOutput({
      name: "ad",
      schema: z.object({ headline: z.string() }),
      system: "s",
      user: "u",
      maxTokens: 100,
      anthropicModel: "claude-opus-5",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      openai: paid as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      anthropic: paid as any,
    });
    expect(res).toEqual({ provider: "c0mpute", output: { headline: "Hi" } });
    expect(paid.responses.create).not.toHaveBeenCalled();
    expect(paid.messages.stream).not.toHaveBeenCalled();
    expect(calls.some((u) => u.includes("/api/chat/stream/j1"))).toBe(true);
  });

  it("fails when c0mpute fails, with paid clients right there", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 503 }));
    vi.resetModules();
    const fresh = await import("@/lib/lx/backendAi");
    const paid = { responses: { create: vi.fn() }, messages: { stream: vi.fn() } };
    await expect(
      fresh.generateStructuredOutput({
        name: "ad",
        schema: z.object({ headline: z.string() }),
        system: "s",
        user: "u",
        maxTokens: 100,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        openai: paid as any,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        anthropic: paid as any,
      }),
    ).rejects.toThrow("Backend AI generation failed");
    expect(paid.responses.create).not.toHaveBeenCalled();
    expect(paid.messages.stream).not.toHaveBeenCalled();
  });
});

describe("c0mpute pictures", () => {
  it("polls through pending and a restart, and gives the network's reason on failure", async () => {
    const { c0mputeImage } = await import("@/lib/ai/c0mputeImage");
    const steps = [
      Response.json({ id: "j" }, { status: 202 }),
      Response.json({ status: "pending" }, { status: 202 }),
      new Response("<html>", { status: 503, headers: { "content-type": "text/html" } }),
      new Response("png", { headers: { "content-type": "image/png" } }),
    ];
    const fetchImpl = (async () => steps.shift()!) as unknown as typeof fetch;
    expect((await c0mputeImage("a fox", { fetchImpl, pollMs: 1 })).toString()).toBe("png");
    const refused = (async () => Response.json({ error: "daily limit" }, { status: 429 })) as unknown as typeof fetch;
    await expect(c0mputeImage("a fox", { fetchImpl: refused, pollMs: 1 })).rejects.toThrow("daily limit");
  });
});

describe("picture prompts", () => {
  it("keep only objects that bring no words, screens or people into the picture", async () => {
    const { BANNER_STYLES, picturePrompt, pictureProps } = await import("@/lib/lx/articleGen");
    const props = pictureProps(["a small brass key", "an open laptop", 'a sign saying "Backups"', "two people", "a sealed glass jar"]);
    expect(props).toEqual(["a small brass key", "a sealed glass jar"]);
    for (const { id } of BANNER_STYLES) {
      const prompt = picturePrompt(id, props);
      expect(prompt).toContain("a small brass key, a sealed glass jar");
      expect(prompt).not.toMatch(/["“”]|\b(no|not|never|title|text|banner|article|laptop|screen|person|people)\b/i);
    }
  });
});
