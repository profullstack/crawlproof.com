import { describe, expect, it } from "vitest";

import { parseBotHits } from "@/lib/tracker/botHits";

describe("parseBotHits", () => {
  it("merges rows by bucket and path and strips query strings", () => {
    const r = parseBotHits({
      site: "nichedb.dev",
      hits: [
        { bucket: "bot:swarm", path: "/i/1?x=1", count: 3 },
        { bucket: "bot:swarm", path: "/i/1", count: 2 },
        { bucket: "bot:swarm", path: "/c/x", count: 1 },
      ],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.site).toBe("nichedb.dev");
    expect(r.hits).toEqual([
      { bucket: "bot:swarm", path: "/i/1", count: 5 },
      { bucket: "bot:swarm", path: "/c/x", count: 1 },
    ]);
  });

  it("only ever writes bot buckets", () => {
    expect(parseBotHits({ hits: [{ bucket: "human:direct", path: "/", count: 1 }] }).ok).toBe(false);
    expect(parseBotHits({ hits: [{ bucket: "search:google", path: "/", count: 1 }] }).ok).toBe(false);
  });

  it("refuses bad counts and empty batches", () => {
    expect(parseBotHits({ hits: [] }).ok).toBe(false);
    expect(parseBotHits({ hits: [{ bucket: "bot:swarm", path: "/", count: 0 }] }).ok).toBe(false);
    expect(parseBotHits({ hits: [{ bucket: "bot:swarm", path: "/", count: 1.5 }] }).ok).toBe(false);
    expect(parseBotHits({ hits: [{ bucket: "bot:swarm", path: "/", count: 2_000_000 }] }).ok).toBe(false);
  });

  it("defaults a missing or relative path to /", () => {
    const r = parseBotHits({ hits: [{ bucket: "bot:swarm", count: 1 }, { bucket: "bot:swarm", path: "http://x/y", count: 1 }] });
    expect(r.ok && r.hits).toEqual([{ bucket: "bot:swarm", path: "/", count: 2 }]);
  });
});

describe("siteHost", async () => {
  const { siteHost } = await import("@/lib/tracker/botHits");
  it("normalises hostnames and URLs", () => {
    expect(siteHost("nichedb.dev")).toBe("nichedb.dev");
    expect(siteHost("https://www.RSSamp.com/x")).toBe("rssamp.com");
    expect(siteHost("")).toBe(null);
  });
});

describe("x402 funnel buckets", async () => {
  const { isX402Bucket, X402_EVENTS } = await import("@/lib/tracker/botHits");
  const { x402FromRows } = await import("@/lib/tracker/apiStats");

  it("accepts the five funnel events and nothing else under x402:", () => {
    const r = parseBotHits({
      site: "rssamp.com",
      hits: X402_EVENTS.map((e) => ({ bucket: `x402:${e}`, path: "/api/dataset/x?y=1", count: 1 })),
    });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.hits.every((h) => h.path === "/api/dataset/x")).toBe(true);
    expect(parseBotHits({ hits: [{ bucket: "x402:refund", path: "/", count: 1 }] }).ok).toBe(false);
    expect(parseBotHits({ hits: [{ bucket: "x402:", path: "/", count: 1 }] }).ok).toBe(false);
    expect(isX402Bucket("x402:settled")).toBe(true);
    expect(isX402Bucket("bot:swarm")).toBe(false);
  });

  it("sums rollup rows per step, ignoring other events", () => {
    expect(
      x402FromRows([
        { event: "x402:offer", count: 3 },
        { event: "x402:offer", count: "2" },
        { event: "x402:settled", count: 1 },
        { event: "pageview", count: 99 },
      ]),
    ).toEqual({ offer: 5, attempt: 0, settled: 1, first_read: 0, unpaid_delivery: 0 });
  });
});
