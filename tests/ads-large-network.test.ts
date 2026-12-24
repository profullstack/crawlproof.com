import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { runAutobidSweep } from "@/lib/ads/bids";
import { INVENTORY_CACHE_MS, servingCreatives } from "@/lib/ads/candidates";
import { chunk, IN_CHUNK, selectIn } from "@/lib/supabase/inChunks";

// A stand-in for PostgREST behind our gateway: it filters, returns at most
// 1,000 rows an answer, and refuses a URL that is too long. The last two are
// what broke autobid for eleven weeks once the network passed 1,000 campaigns.
const MAX_ROWS = 1000;
const MAX_URL = 16_000;
type Row = Record<string, unknown> & { id: string };

function gateway(tables: Record<string, Row[]>) {
  const requests: { table: string; op: string; url: number; rows: number }[] = [];
  const written: Record<string, Row[]> = {};
  const from = (table: string) => {
    const filters: ((r: Row) => boolean)[] = [];
    let url = 0, limit = Infinity, op = "select", payload: unknown;
    const get = (r: Row, col: string) => col.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], r);
    const q: Record<string, unknown> = {
      select: () => q,
      update: (p: unknown) => ((op = "update"), (payload = p), q),
      insert: (p: unknown) => ((op = "insert"), (payload = p), q),
      eq: (c: string, v: unknown) => ((url += `${v}`.length), filters.push((r) => get(r, c) === v), q),
      gt: (c: string, v: string) => ((url += v.length), filters.push((r) => (get(r, c) as string) > v), q),
      in: (c: string, v: unknown[]) => ((url += v.join("%2C").length), filters.push((r) => v.includes(get(r, c))), q),
      order: () => q,
      limit: (n: number) => ((limit = n), q),
      then: (ok: (v: unknown) => unknown) => {
        if (url > MAX_URL) return Promise.resolve({ data: null, error: { message: "Bad Request" } }).then(ok);
        if (op === "insert") {
          (written[table] ??= []).push(...(payload as Row[]));
          return Promise.resolve({ data: null, error: null }).then(ok);
        }
        const hit = tables[table].filter((r) => filters.every((f) => f(r))).sort((a, b) => (a.id < b.id ? -1 : 1));
        if (op === "update") {
          for (const r of hit) Object.assign(r, payload);
          requests.push({ table, op, url, rows: hit.length });
          return Promise.resolve({ data: null, error: null }).then(ok);
        }
        const data = hit.slice(0, Math.min(limit, MAX_ROWS));
        requests.push({ table, op, url, rows: data.length });
        return Promise.resolve({ data, error: null }).then(ok);
      },
    };
    return q;
  };
  return { sb: { from, rpc: async () => ({ data: [], error: null }) } as unknown as SupabaseClient, requests, written };
}

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const FORMATS = ["text_link", "banner_300x250", "banner_728x90"];
const network = (n: number) => {
  const campaigns: Row[] = Array.from({ length: n }, (_, i) => ({
    id: uuid(i), owner_id: "owner", status: "active", autobid: true, bid_credits: 4, daily_budget_cents: 500,
    spend_today_cents: 0, spend_date: null, paper_spend_today_cents: 0, paper_spend_date: null,
    bid_updated_at: "2026-10-06T13:15:44Z",
  }));
  const creatives: Row[] = campaigns.flatMap((c, i) =>
    FORMATS.map((format, f) => ({ id: uuid(100_000 + i * 10 + f), campaign_id: c.id, format, status: "ready", ad_campaigns: c })),
  );
  return { ad_campaigns: campaigns, ad_creatives: creatives };
};

describe("a network of 1,811 campaigns", () => {
  it("gets every bid recomputed, not the first thousand and not none", async () => {
    const tables = network(1811);
    const { sb, requests, written } = gateway(tables);
    const r = await runAutobidSweep(sb, new Date("2026-12-24T12:00:00Z"));
    expect(r.failed).toBeUndefined();
    expect(r.considered).toBe(1811);
    expect(r.changed).toBe(1811); // nobody has spent anything by noon: behind pace
    expect(tables.ad_campaigns.every((c) => c.bid_credits === 5)).toBe(true);
    expect(written.ad_bids).toHaveLength(1811);
    // The market is everybody, so no page of creatives was dropped.
    expect((written.ad_bids[0].signals as Record<string, unknown>).competitors).toBe(1811);
    expect(requests.filter((q) => q.op === "update").length).toBe(Math.ceil(1811 / IN_CHUNK));
  });

  it("leaves a hand-set bid alone", async () => {
    const tables = network(3);
    tables.ad_campaigns[1].autobid = false;
    const { sb } = gateway(tables);
    await runAutobidSweep(sb, new Date("2026-12-24T12:00:00Z"));
    expect(tables.ad_campaigns.map((c) => c.bid_credits)).toEqual([5, 4, 5]);
  });

  it("reads the inventory once for fills that arrive together", async () => {
    const tables = network(1811);
    const { sb, requests } = gateway(tables);
    const fills = await Promise.all([0, 1, 2].map(() => servingCreatives(sb, "text_link", 0)));
    expect(fills.map((f) => f.length)).toEqual([1811, 1811, 1811]);
    expect(requests).toHaveLength(4);
    tables.ad_campaigns[0].status = "paused";
    expect(await servingCreatives(sb, "text_link", INVENTORY_CACHE_MS - 1)).toHaveLength(1811);
    expect(await servingCreatives(sb, "text_link", INVENTORY_CACHE_MS)).toHaveLength(1810);
  });

  it("does not hold on to an empty or failed read", async () => {
    const empty = gateway({ ad_campaigns: [], ad_creatives: [] });
    expect(await servingCreatives(empty.sb, "text_link", 0)).toEqual([]);
    expect(await servingCreatives(gateway(network(2)).sb, "text_link", 1)).toHaveLength(2);
  });
});

describe("selectIn", () => {
  it("splits the ids and joins the rows", async () => {
    const seen: number[] = [];
    const ids = Array.from({ length: 450 }, (_, i) => uuid(i));
    const { data } = await selectIn<{ id: string }>([...ids, ids[0], ""], async (part) => {
      seen.push(part.length);
      return { data: part.map((id) => ({ id })), error: null };
    });
    expect(seen).toEqual([200, 200, 50]);
    expect(data).toHaveLength(450);
  });
  it("returns an error, never part of an answer", async () => {
    let n = 0;
    const r = await selectIn(Array.from({ length: 300 }, (_, i) => uuid(i)), async () =>
      n++ ? { data: null, error: { message: "Bad Request" } } : { data: [{}], error: null });
    expect(r).toEqual({ data: null, error: { message: "Bad Request" } });
  });
  it("chunks nothing into nothing", () => expect(chunk([])).toEqual([]));
});
