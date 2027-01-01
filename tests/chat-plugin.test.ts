import { describe, it, expect } from "vitest";
import { GET as chatScript } from "@/app/chat.js/route";
import { GET as operatorPage } from "@/app/chat/[token]/route";
import { GET as statsScript } from "@/app/stats.js/route";
import { cleanReply, systemPrompt, toMessages } from "@/lib/chat/ai";
import { ALERT_MAX, handoffText, normalizePhone, relayText, sendToHuman } from "@/lib/chat/sms";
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

const LINK = `https://crawlproof.com/chat/${"a".repeat(32)}`;
const handoff = (bodies: string[], extra = {}) =>
  handoffText({
    code: "K7Q2",
    site: "example.com",
    link: LINK,
    pageUrl: "https://example.com/pricing",
    visitorName: "Sam",
    visitorContact: "sam@example.com",
    recent: bodies.map((body) => ({ role: "visitor", body })),
    ...extra,
  });

describe("hand-off text", () => {
  it("carries the visitor's whole words and the reply link, not the AI's", () => {
    const long = `I paid for order 469 ${"and it has not arrived ".repeat(12)}END`;
    const t = handoff([], {
      recent: [
        { role: "visitor", body: long },
        { role: "ai", body: "A bot answer" },
        { role: "visitor", body: long },
        { role: "system", body: "ignored" },
      ],
    });
    for (const text of [t.alert, t.sms]) {
      expect(text).toContain("Chat #K7Q2 on example.com from Sam, sam@example.com");
      expect(text.split(long).length).toBe(2); // whole, and a repeat is sent once
      expect(text).toContain(`Reply here: ${LINK}`);
      expect(text).not.toContain("A bot answer");
      expect(text).not.toContain("ignored");
    }
    // Alerts come from a SIM nobody reads, so only the chat line offers a text reply.
    expect(t.alert).not.toContain("answer this text");
    expect(t.sms).toContain("answer this text");
  });
  it("fits smshub's limit without ever losing the link, and says when it cut", () => {
    const t = handoff(["x".repeat(2000)], { pageUrl: `https://example.com/${"p".repeat(900)}` });
    expect(t.alert.length).toBeLessThanOrEqual(ALERT_MAX);
    expect(t.sms.length).toBeLessThanOrEqual(1500);
    expect(t.alert).toContain("(rest at the link)");
    expect(t.alert).toContain(LINK);
    const worst = handoff(["x".repeat(2000)], { visitorName: "n".repeat(80), visitorContact: "c".repeat(120) });
    expect(worst.alert.length).toBeLessThanOrEqual(ALERT_MAX);
    expect(worst.alert).toContain(LINK);
  });
  it("keeps the newest messages when not all of them fit", () => {
    const t = handoff(["z".repeat(300), "b".repeat(300), "newest"]).alert;
    expect(t).toContain("newest");
    expect(t).not.toContain("zzz");
  });
  it("links follow-ups too", () => {
    expect(relayText("K7Q2", "hello\n there", LINK).alert).toBe(`#K7Q2: hello there\nReply here: ${LINK}`);
    expect(relayText("K7Q2", "y".repeat(2000), LINK).alert.length).toBeLessThanOrEqual(ALERT_MAX);
  });
  it("codes avoid look-alike characters", () => {
    for (let i = 0; i < 200; i++) expect(newCode()).toMatch(/^[2-9A-HJ-NP-Z]{4}$/);
  });
});

describe("sendToHuman", () => {
  const text = { alert: "short", sms: "long" };
  const run = async (answers: Record<string, () => Response>) => {
    process.env.SMSHUB_CHAT_API_KEY = "smshub_test";
    process.env.SMSHUB_CHAT_FROM = "+18885550000";
    const calls: { url: string; body: string }[] = [];
    const result = await sendToHuman("+14085550100", text, (async (url: string, init: RequestInit) => {
      calls.push({ url, body: String(init.body) });
      return answers[url.endsWith("/alerts") ? "alerts" : "send"]();
    }) as unknown as typeof fetch);
    return { result, calls };
  };
  const notOurs = () => new Response(JSON.stringify({ error: "to must be your alert phone (Settings > Alerts)" }), { status: 403 });

  it("alerts our own phone and leaves Telnyx alone", async () => {
    const { result, calls } = await run({ alerts: () => new Response("{}", { status: 201 }) });
    expect(result).toEqual({ ok: true, via: "alert" });
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toContain('"message":"short"');
  });
  it("texts a customer's phone from the chat line", async () => {
    const { result, calls } = await run({ alerts: notOurs, send: () => new Response("{}") });
    expect(result).toEqual({ ok: true, via: "sms" });
    expect(calls[1].body).toContain('"from":"+18885550000"');
    expect(calls[1].body).toContain('"message":"long"');
  });
  it("does not work around a failed alert or a STOP", async () => {
    for (const res of [
      () => new Response("sim down", { status: 502 }),
      () => new Response('{"error":"This phone replied STOP"}', { status: 403 }),
    ]) {
      const { result, calls } = await run({ alerts: res });
      expect(result.ok).toBe(false);
      expect(calls).toHaveLength(1);
    }
  });
});

describe("operator page", () => {
  it("parses, loads nothing from elsewhere and is kept out of search", async () => {
    const res = await operatorPage();
    const text = await res.text();
    const script = text.match(/<script[^>]*>([\s\S]*)<\/script>/)![1];
    expect(() => new Function(script)).not.toThrow();
    expect(text).not.toMatch(/(src|href)="/);
    expect(script).not.toContain("innerHTML");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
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
