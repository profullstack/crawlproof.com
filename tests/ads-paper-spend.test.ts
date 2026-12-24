import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { PAPER_SPEND_CACHE_MS, paperSpendToday, resetPaperSpendCache } from "@/lib/ads/paperSpend";
import { paperWeight, PAPER_EXHAUSTED_WEIGHT } from "@/lib/ads/autobid";

const DAY = "2026-12-24";
type Row = { id: string; daily_budget_cents: number; paper_spend_today_cents: number; paper_spend_date: string };
const row = (n: number, spent = 100, day = DAY): Row => ({
  id: String(n).padStart(6, "0"),
  daily_budget_cents: 500,
  paper_spend_today_cents: spent,
  paper_spend_date: day,
});

/** A client that filters like PostgREST and records every filter it is given. */
function client(rows: Row[], fail: () => string | null = () => null) {
  const calls: [string, unknown, unknown][][] = [];
  const sb = {
    from() {
      const call: [string, unknown, unknown][] = [];
      calls.push(call);
      const q: Record<string, unknown> = {};
      for (const op of ["select", "eq", "gt", "in", "order", "limit"])
        q[op] = (a: unknown, b: unknown) => (call.push([op, a, b]), q);
      q.then = (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => {
        const error = fail();
        let data = [...rows];
        // Filters, then order, then limit, whatever order they were called in.
        for (const [op, col, v] of call) {
          if (op === "eq") data = data.filter((r) => r[col as keyof Row] === v);
          if (op === "gt") data = data.filter((r) => String(r[col as keyof Row]).padStart(9, "0") > String(v).padStart(9, "0"));
        }
        data.sort((a, b) => (a.id < b.id ? -1 : 1));
        const limit = call.find(([op]) => op === "limit");
        if (limit) data = data.slice(0, limit[1] as number);
        return Promise.resolve(error ? { data: null, error: { message: error } } : { data, error: null }).then(ok, no);
      };
      return q;
    },
  };
  return { sb: sb as unknown as SupabaseClient, calls };
}

beforeEach(resetPaperSpendCache);
afterEach(() => vi.restoreAllMocks());

describe("paperSpendToday", () => {
  it("never sends campaign ids, however many campaigns there are", async () => {
    const { sb, calls } = client(Array.from({ length: 1579 }, (_, i) => row(i)));
    const spend = await paperSpendToday(sb, DAY);
    // More than one PostgREST answer can hold, so every page has to arrive.
    expect(spend.size).toBe(1579);
    expect(calls.length).toBe(4);
    expect(calls.flat().some(([op]) => op === "in")).toBe(false);
    for (const call of calls) expect(JSON.stringify(call).length).toBeLessThan(400);
  });

  it("leaves out campaigns with nothing spent today, which weigh their full bid", async () => {
    const { sb } = client([row(1, 500), row(2, 0), row(3, 500, "2026-12-23")]);
    const spend = await paperSpendToday(sb, DAY);
    expect([...spend.keys()]).toEqual(["000001"]);
    const weight = (id: string) =>
      paperWeight(
        {
          bid_credits: 4,
          daily_budget_cents: 500,
          paper_spend_today_cents: spend.get(id)?.paper_spend_today_cents ?? 0,
          paper_spend_date: spend.get(id)?.paper_spend_date ?? null,
        },
        DAY,
      );
    expect(weight("000001")).toBe(PAPER_EXHAUSTED_WEIGHT);
    expect(weight("000002")).toBe(4);
  });

  it("shares one answer between fills, then reads again", async () => {
    const { sb, calls } = client([row(1)]);
    await Promise.all([paperSpendToday(sb, DAY, 0), paperSpendToday(sb, DAY, 0), paperSpendToday(sb, DAY, 5)]);
    await paperSpendToday(sb, DAY, PAPER_SPEND_CACHE_MS - 1);
    expect(calls.length).toBe(1);
    await paperSpendToday(sb, DAY, PAPER_SPEND_CACHE_MS);
    expect(calls.length).toBe(2);
  });

  it("starts the new day empty", async () => {
    const { sb } = client([row(1)]);
    expect((await paperSpendToday(sb, DAY, 0)).size).toBe(1);
    expect((await paperSpendToday(sb, "2026-12-25", 1)).size).toBe(0);
  });

  it("keeps the last answer on an error, and says so", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    let error: string | null = null;
    const { sb } = client([row(1)], () => error);
    await paperSpendToday(sb, DAY, 0);
    error = "414 Request-URI Too Large";
    expect((await paperSpendToday(sb, DAY, PAPER_SPEND_CACHE_MS)).size).toBe(1);
    expect(log).toHaveBeenCalledWith("[ads] paper spend unavailable", error);
    resetPaperSpendCache();
    expect((await paperSpendToday(sb, DAY)).size).toBe(0);
  });

  it("survives a client that cannot answer", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await paperSpendToday({ from: () => ({}) } as unknown as SupabaseClient, DAY)).size).toBe(0);
  });
});
