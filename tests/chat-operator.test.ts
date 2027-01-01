// The hand-off and the operator link, against an in-memory store.
import { beforeEach, describe, expect, it, vi } from "vitest";

const TOKEN = "0123456789abcdef0123456789abcdef";
const PROJECT = "11111111-1111-4111-8111-111111111111";
type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;

vi.mock("@/lib/supabase/service", () => ({
  serviceClient: () => ({
    from(name: string) {
      let rows = tables[name];
      let patch: Row | null = null;
      let head = false;
      const done = () => {
        if (patch) rows.forEach((r) => Object.assign(r, patch));
        return { data: head ? null : rows, count: rows.length, error: null };
      };
      const q = {
        select(_c?: string, o?: { head?: boolean }) { head = Boolean(o?.head); return q; },
        insert(r: Row) {
          const row = { id: tables[name].length + 1, created_at: new Date().toISOString(), ...r };
          tables[name].push(row);
          rows = [row];
          return q;
        },
        update(p: Row) { patch = p; return q; },
        eq(k: string, v: unknown) { rows = rows.filter((r) => r[k] === v); return q; },
        gt(k: string, v: number) { rows = rows.filter((r) => (r[k] as number) > v); return q; },
        gte(k: string, v: string) { rows = rows.filter((r) => String(r[k] ?? "") >= v); return q; },
        order: () => q,
        limit: () => q,
        maybeSingle: async () => ({ data: (done().data ?? [])[0] ?? null, error: null }),
        single: async () => ({ data: (done().data ?? [])[0] ?? null, error: null }),
        then: (ok: (v: unknown) => unknown) => Promise.resolve(done()).then(ok),
      };
      return q;
    },
  }),
}));

import { GET, POST } from "@/app/api/chat/v1/operator/route";
import { requestHuman, visitorMessage } from "@/lib/chat/service";
import type { ChatProject, Conversation } from "@/lib/chat/store";

const project = { id: PROJECT, name: "Example", url: "https://example.com", tracker_enabled: true, chat_enabled: true, chat_config: {}, chat_about: null, chat_human_phone: "+14085550100" } as ChatProject;
const conv = () => tables.chat_conversations[0] as unknown as Conversation;
const bodies = (role: string) => tables.chat_messages.filter((m) => m.role === role).map((m) => m.body);
const req = (token: string, body?: unknown) =>
  new Request("https://crawlproof.com/api/chat/v1/operator", {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined,
  }) as never;
const get = (token: string) => {
  const r = req(token) as unknown as Request & { nextUrl: URL };
  Object.defineProperty(r, "nextUrl", { value: new URL(r.url) });
  return GET(r as never);
};

beforeEach(() => {
  process.env.SMSHUB_CHAT_API_KEY = "smshub_test";
  tables = {
    projects: [{ ...project }],
    chat_conversations: [{ id: "c1", project_id: PROJECT, code: "K7Q2", operator_token: TOKEN, token_hash: "secret", status: "ai", page_url: null, human_phone: null }],
    chat_messages: [{ id: 1, conversation_id: "c1", role: "visitor", body: "help", created_at: "2027-01-01T00:00:00Z" }],
  };
});

describe("hand-off", () => {
  it("is recorded before the text goes out, and the text carries the link", async () => {
    const sent: string[] = [];
    vi.stubGlobal("fetch", async (_u: string, i: RequestInit) => { sent.push(String(i.body)); return new Response("{}"); });
    const { status, notify } = await requestHuman(project, conv(), { name: "Sam" });
    expect(status).toBe("waiting");
    expect(conv().status).toBe("waiting");
    expect(sent).toHaveLength(0);
    await notify!();
    expect(sent[0]).toContain(`/chat/${TOKEN}`);
    expect(conv().status).toBe("waiting");

    const next = await visitorMessage(project, conv(), "still there?");
    expect(next.answer).toBeNull();
    await next.notify!();
    expect(sent[1]).toContain(`/chat/${TOKEN}`);
  });
  it("gives the button back when nobody could be texted", async () => {
    vi.stubGlobal("fetch", async () => new Response("down", { status: 502 }));
    const { notify } = await requestHuman(project, conv(), {});
    await notify!();
    expect(conv().status).toBe("ai");
    expect(bodies("system").at(-1)).toContain("could not text a person");
  });
  it("leaves a chat alone that someone already picked up", async () => {
    vi.stubGlobal("fetch", async () => new Response("down", { status: 502 }));
    const { notify } = await requestHuman(project, conv(), {});
    await POST(req(TOKEN, { message: "Hi, I am here" }));
    await notify!();
    expect(conv().status).toBe("human");
  });
});

describe("operator API", () => {
  it("shows the chat to the link holder only, without its secrets", async () => {
    const ok = await get(TOKEN);
    const text = await ok.text();
    expect(ok.status).toBe(200);
    expect(ok.headers.get("access-control-allow-origin")).toBeNull();
    expect(JSON.parse(text)).toMatchObject({ code: "K7Q2", site: "example.com", messages: [{ body: "help" }] });
    expect(text).not.toContain("secret");
    expect(text).not.toContain(TOKEN);
    for (const bad of ["", "f".repeat(32), "c1", `${TOKEN}0`]) expect((await get(bad)).status).toBe(404);
  });
  it("replies, closes, and refuses a reply after that", async () => {
    expect((await POST(req(TOKEN, { message: "  On it  " }))).status).toBe(200);
    expect(conv().status).toBe("human");
    expect(bodies("human")).toEqual(["On it"]);
    expect((await POST(req(TOKEN, { message: " " }))).status).toBe(400);
    expect((await POST(req("f".repeat(32), { message: "x" }))).status).toBe(404);
    await POST(req(TOKEN, { close: true }));
    expect(conv().status).toBe("closed");
    expect((await POST(req(TOKEN, { message: "late" }))).status).toBe(409);
    expect(bodies("human")).toEqual(["On it"]);
  });
});
