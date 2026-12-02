import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  TRACK_MAX_INFLIGHT,
  TtlCache,
  acquireSlot,
  inflightCount,
  release,
  resetIngestGuards,
  shouldRunEvery,
} from "@/lib/tracker/ingest-guard";
import { bumpRollups, resetRollupRpcState } from "@/lib/tracker/rollups";
import { clearAgentGateCaches, gateAgent } from "@/lib/tracker/agent-gate";

/**
 * The beacon's overload guards (2026-12-02: a ~150 req/s headless-browser flood
 * OOM-killed the app every few minutes). What matters: work in flight is
 * bounded, caches cannot grow without limit, and the counters still count.
 */

describe("TtlCache", () => {
  it("expires entries after the TTL", () => {
    const c = new TtlCache<number>(1000, 10);
    c.set("a", 1, 0);
    expect(c.get("a", 999)).toBe(1);
    expect(c.get("a", 1001)).toBeUndefined();
  });

  it("never holds more than its bound", () => {
    const c = new TtlCache<number>(60_000, 3);
    for (let i = 0; i < 100; i++) c.set(String(i), i, 0);
    expect(c.size).toBe(3);
    expect(c.get("99", 0)).toBe(99);
    expect(c.get("0", 0)).toBeUndefined();
  });

  it("caches a null verdict as a hit", () => {
    const c = new TtlCache<null>(1000, 10);
    c.set("missing", null, 0);
    expect(c.get("missing", 1)).toBeNull();
  });
});

describe("in-flight slots", () => {
  beforeEach(() => resetIngestGuards());

  it("sheds past the cap and recovers on release", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    for (let i = 0; i < TRACK_MAX_INFLIGHT; i++) expect(acquireSlot()).toBe(true);
    expect(acquireSlot()).toBe(false);
    expect(inflightCount()).toBe(TRACK_MAX_INFLIGHT);
    release();
    expect(acquireSlot()).toBe(true);
    warn.mockRestore();
  });

  it("runs housekeeping once per interval per key", () => {
    expect(shouldRunEvery("events:p1", 1000, 0)).toBe(true);
    expect(shouldRunEvery("events:p1", 1000, 500)).toBe(false);
    expect(shouldRunEvery("events:p2", 1000, 500)).toBe(true);
    expect(shouldRunEvery("events:p1", 1000, 1500)).toBe(true);
  });
});

function fakeDb(rpcError: { code?: string; message?: string } | null) {
  const writes: { table: string; op: string; payload: unknown }[] = [];
  const rpc = vi.fn(async () => ({ data: null, error: rpcError }));
  const from = vi.fn((table: string) => {
    const chain: Record<string, unknown> = {};
    const self = () => chain;
    Object.assign(chain, {
      select: self,
      eq: self,
      maybeSingle: async () => ({ data: null, error: null }),
      update: (payload: unknown) => {
        writes.push({ table, op: "update", payload });
        return chain;
      },
      insert: async (payload: unknown) => {
        writes.push({ table, op: "insert", payload });
        return { data: null, error: null };
      },
      upsert: async (payload: unknown) => {
        writes.push({ table, op: "upsert", payload });
        return { data: null, error: null };
      },
      then: (resolve: (v: unknown) => void) => resolve({ data: [], error: null }),
    });
    return chain;
  });
  return { sb: { rpc, from } as never, rpc, from, writes };
}

const INPUT = {
  project: "475e7e62-b048-44da-90b4-746d1ba512d2",
  day: "2026-12-02",
  bucket: "human:direct",
  kind: "human",
  event: "pageview",
  pagePath: "/",
  referrerHost: "",
  eventTarget: "",
  device: { deviceType: "desktop", browser: "Chrome", os: "Linux" },
  geo: null,
};

describe("bumpRollups", () => {
  beforeEach(() => resetRollupRpcState());

  it("bumps every counter in one RPC", async () => {
    const db = fakeDb(null);
    await bumpRollups(db.sb, INPUT);
    expect(db.rpc).toHaveBeenCalledTimes(1);
    expect(db.rpc.mock.calls[0]).toEqual([
      "tracker_bump_rollups",
      expect.objectContaining({ p_bucket: "human:direct", p_device: true, p_browser: "Chrome", p_geo: false }),
    ]);
    expect(db.from).not.toHaveBeenCalled();
  });

  it("falls back to read-then-write when the function is not deployed yet", async () => {
    const db = fakeDb({ code: "PGRST202", message: "Could not find the function" });
    await bumpRollups(db.sb, INPUT);
    const inserted = db.writes.filter((w) => w.op === "insert").map((w) => w.table);
    expect(inserted).toEqual(["tracker_daily_stats", "tracker_event_daily_stats", "tracker_device_daily_stats"]);
    // and does not ask again on the next beacon
    await bumpRollups(db.sb, INPUT);
    expect(db.rpc).toHaveBeenCalledTimes(1);
  });
});

describe("gateAgent remembers a refusal", () => {
  beforeEach(() => clearAgentGateCaches());

  it("refuses a throttled agent again without touching the database", async () => {
    const until = new Date(Date.now() + 10 * 60_000).toISOString();
    const db = fakeDb(null);
    const from = db.from;
    // The state row says this agent is inside a backoff.
    (db.sb as unknown as { from: typeof from }).from = vi.fn((table: string) => {
      const chain = from(table) as Record<string, unknown>;
      if (table === "tracker_agent_state") {
        chain.maybeSingle = async () => ({
          data: { blocked_until: until, notified_at: new Date().toISOString(), total_requests: 5 },
          error: null,
        });
      }
      return chain;
    }) as never;

    const first = await gateAgent(db.sb, INPUT.project, "Lightpanda/1.0");
    expect(first.action).toBe("throttle");
    const calls = (db.sb as unknown as { from: ReturnType<typeof vi.fn> }).from.mock.calls.length;

    const second = await gateAgent(db.sb, INPUT.project, "Lightpanda/1.0");
    expect(second.action).toBe("throttle");
    expect(second.action !== "allow" && second.notify).toBe(false);
    expect((db.sb as unknown as { from: ReturnType<typeof vi.fn> }).from.mock.calls.length).toBe(calls);
  });
});
