import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/chat/sms", async (load) => ({ ...(await load<object>()), smsConfigured: () => true }));

describe("chat greeting", () => {
  it("offers a person only when there is one to text", async () => {
    const { publicChatConfig } = await import("@/lib/chat/service");
    const p = { id: "x", name: "A", url: "https://a.com", tracker_enabled: true, chat_enabled: true, chat_config: {}, chat_about: null, chat_human_phone: null };
    expect(publicChatConfig(p)).toMatchObject({ human: false, greeting: expect.not.stringContaining("Text a human") });
    expect(publicChatConfig({ ...p, chat_human_phone: "+14085550100" })).toMatchObject({ human: true, greeting: expect.stringContaining("Text a human") });
  });
});

it("feedback card carries no style attribute a strict policy would drop", async () => {
  const { GET } = await import("@/app/feedback.js/route");
  const js = await (await GET()).text();
  expect(() => new Function(js)).not.toThrow();
  expect(js).not.toMatch(/\sstyle="/);
  expect(js).toContain("data-cp-css");
});

it("chat defaults on without undoing an owner's choice", () => {
  const sql = readFileSync("supabase/migrations/20270102090000_chat_on_by_default.sql", "utf8");
  expect(sql).toMatch(/chat_enabled set default true/);
  expect(sql).toMatch(/where not chat_enabled\s+and chat_enabled_at is null/);
});
