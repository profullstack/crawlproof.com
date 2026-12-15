import { describe, it, expect, vi } from "vitest";
import { GET as chatScript } from "@/app/chat.js/route";
import { GET as statsScript } from "@/app/stats.js/route";
import { cleanReply, systemPrompt, toMessages } from "@/lib/chat/ai";
import { handoffText, normalizePhone, relayText, sendToHuman } from "@/lib/chat/sms";
import { isTrackerAssetPath } from "@/lib/crawl-policy";
import { newCode } from "@/lib/chat/store";

describe("/chat.js", () => {
  it("serves parseable JavaScript as a cacheable script", async () => {
    const res = await chatScript();
    const text = await res.text();
    expect(res.headers.get("content-type")).toContain("application/javascript");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(() => new Function(text)).not.toThrow();
  });

  it("renders messages as text, never HTML", async () => {
    const text = await (await chatScript()).text();
    expect(text).toContain("document.createTextNode(m.body)");
    // The only innerHTML is the static button icon.
    expect(text.match(/innerHTML/g)?.length).toBe(1);
  });

  it("talks to the chat API and mounts once", async () => {
    const text = await (await chatScript()).text();
    expect(text).toContain("/api/chat/v1/");
    expect(text).toContain("__crawlproofChatMounted");
    expect(text).toContain("adoptedStyleSheets");
  });
});

describe("/stats.js chat loader", () => {
  it("still parses and loads chat.js only from the config answer", async () => {
    const text = await (await statsScript()).text();
    expect(() => new Function(text)).not.toThrow();
    expect(text).toContain("/api/chat/v1/config?site=");
    expect(text).toContain("s.dataset.chat === 'off'");
  });
});

describe("crawl gateway", () => {
  it("never 402s the widget or its API", () => {
    expect(isTrackerAssetPath("/chat.js")).toBe(true);
    expect(isTrackerAssetPath("/api/chat/v1/messages")).toBe(true);
    expect(isTrackerAssetPath("/api/chatx")).toBe(false);
  });
});

describe("normalizePhone", () => {
  it("accepts E.164 and US formats", () => {
    expect(normalizePhone("+1 (408) 555-0100")).toBe("+14085550100");
    expect(normalizePhone("408-555-0100")).toBe("+14085550100");
    expect(normalizePhone("14085550100")).toBe("+14085550100");
    expect(normalizePhone("+44 20 7946 0958")).toBe("+442079460958");
  });
  it("rejects junk", () => {
    expect(normalizePhone("")).toBeNull();
    expect(normalizePhone("12")).toBeNull();
    expect(normalizePhone("call me")).toBeNull();
  });
});

describe("hand-off text", () => {
  it("names the code, the site and the last turns", () => {
    const t = handoffText({
      code: "K7Q2",
      site: "example.com",
      pageUrl: "https://example.com/pricing",
      visitorName: "Sam",
      visitorContact: "sam@example.com",
      recent: [
        { role: "visitor", body: "do you  have\nannual plans?" },
        { role: "ai", body: "Yes." },
        { role: "system", body: "ignored" },
      ],
    });
    expect(t).toContain("Chat #K7Q2 on example.com from Sam, sam@example.com");
    expect(t).toContain("V: do you have annual plans?");
    expect(t).toContain("AI: Yes.");
    expect(t).not.toContain("ignored");
    expect(t).toContain("start with #K7Q2");
    expect(relayText("K7Q2", "hello\n there")).toBe("#K7Q2: hello there");
  });
  it("codes avoid look-alike characters", () => {
    for (let i = 0; i < 200; i++) expect(newCode()).toMatch(/^[2-9A-HJ-NP-Z]{4}$/);
  });
});

describe("sendToHuman", () => {
  it("texts through smshub, then falls back to an alert call", async () => {
    process.env.SMSHUB_CHAT_API_KEY = "smshub_test";
    process.env.SMSHUB_CHAT_FROM = "+18885550000";
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      calls.push(`${url} ${init.body}`);
      if (url.endsWith("/messages/send")) return new Response("blocked", { status: 502 });
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const r = await sendToHuman("+14085550100", "hi", fetchImpl);
    expect(r).toEqual({ ok: true, via: "call" });
    expect(calls[0]).toContain('"from":"+18885550000"');
    expect(calls[1]).toContain("/api/v1/alerts");
    const ok = await sendToHuman("+14085550100", "hi", (async () => new Response("{}")) as unknown as typeof fetch);
    expect(ok).toEqual({ ok: true, via: "sms" });
  });
});

describe("AI prompt shaping", () => {
  it("merges same-side turns and starts with the visitor", () => {
    const m = toMessages([
      { role: "ai", body: "greeting" },
      { role: "visitor", body: "a" },
      { role: "visitor", body: "b" },
      { role: "system", body: "x" },
      { role: "human", body: "c" },
      { role: "visitor", body: "d" },
    ]);
    expect(m).toEqual([
      { role: "user", content: "a\nb" },
      { role: "assistant", content: "c" },
      { role: "user", content: "d" },
    ]);
  });
  it("strips think blocks", () => {
    expect(cleanReply("<think>hmm</think>\n\"Hello!\"")).toBe("Hello!");
  });
  it("mentions the hand-off only when there is one", () => {
    const on = systemPrompt({ name: "X", domain: "x.com", about: "We sell hats.", humanEnabled: true });
    expect(on).toContain("Text a human");
    expect(on).toContain("We sell hats.");
    expect(systemPrompt({ name: "X", domain: null, about: null, humanEnabled: false })).not.toContain("Text a human");
  });
});

describe("page context", () => {
  it("is short and quoted, and empty without data", async () => {
    const { pageContext } = await import("@/lib/chat/context");
    expect(pageContext(null)).toBe("");
    expect(pageContext({ title: "Pricing", description: "Plans  from $5" })).toBe(
      'The visitor is on a page titled "Pricing" described as: Plans from $5.',
    );
    expect(pageContext({ title: "x".repeat(500) }).length).toBeLessThan(260);
  });
  it("the widget sends it", async () => {
    const text = await (await chatScript()).text();
    expect(text).toContain("ctx: pageCtx()");
    expect(() => new Function(text)).not.toThrow();
  });
});
