// verifyToken runs inside a page render, where Next replays the first response
// to an identical GET. This fetch does the same, over the real Supabase client.
import { createClient } from "@supabase/supabase-js";
import { beforeEach, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ row: null as { owner_id: string; verify_token: string } | null, raced: false, client: null as unknown }));
vi.mock("@/lib/supabase/service", () => ({ serviceClient: () => db.client }));
import { verifyToken } from "@/lib/backlinks/store";

beforeEach(() => {
  const seen = new Map<string, string>();
  db.row = null;
  db.raced = false;
  db.client = createClient("http://db.test", "k", {
    auth: { persistSession: false },
    global: {
      fetch: async (input, init) => {
        const url = String(input);
        const json = (body: string) => new Response(body, { status: 200, headers: { "content-type": "application/json" } });
        if ((init?.method ?? "GET") === "GET") {
          if (!seen.has(url)) seen.set(url, JSON.stringify(db.row ? [db.row] : []));
          return json(seen.get(url)!);
        }
        if (db.raced) db.row = { owner_id: "u", verify_token: "winner" };
        if (db.row) return json("[]");
        db.row = JSON.parse(String(init!.body));
        return json(JSON.stringify([db.row]));
      },
    },
  });
});

it("gives a first-time seller a token during a render", async () => {
  const token = await verifyToken("u");
  expect(token).toMatch(/^[0-9a-f]{32}$/);
  expect(token).toBe(db.row!.verify_token);
});
it("uses the other request's token when two first visits race", async () => {
  db.raced = true;
  expect(await verifyToken("u")).toBe("winner");
});
