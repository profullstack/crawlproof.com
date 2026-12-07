import { describe, expect, it } from "vitest";
import {
  RATING_ADVANCED_CREDITS,
  RATING_FREE_DOMAINS,
  advancedPrice,
  deltaOver,
  goalProgress,
  headline,
  milestoneCrossed,
  normaliseDomain,
  openScore,
} from "@/lib/rating/core";
import { githubRepos, hackerNewsStories, measure, trancoRanks, wikipediaLinks } from "@/lib/rating/sources";
import { changeFor } from "@/lib/rating/run";
import { runRating } from "@/lib/rating/cli";

describe("normaliseDomain", () => {
  it("reduces what people paste to a bare hostname", () => {
    expect(normaliseDomain("https://www.Example.com/pricing?x=1#top")).toBe("example.com");
    expect(normaliseDomain("  blog.example.co.uk. ")).toBe("blog.example.co.uk");
    expect(normaliseDomain("http://user:pw@example.com:8080/")).toBe("example.com");
  });
  it("rejects anything that is not a public DNS name", () => {
    for (const bad of ["", "localhost", "example", "127.0.0.1", "foo.local", "exa mple.com", "-bad.com", "a.b", "x.onion", "[::1]", "javascript:alert(1)"]) {
      expect(normaliseDomain(bad), bad).toBeNull();
    }
  });
});

describe("openScore", () => {
  it("is 100 at rank 1 and 40 at rank one million, before evidence", () => {
    expect(openScore({ tranco_rank: 1, wiki_links: 0, hn_stories: 0, github_repos: 0 })).toBe(100);
    expect(openScore({ tranco_rank: 1000, wiki_links: 0, hn_stories: 0, github_repos: 0 })).toBe(70);
    expect(openScore({ tranco_rank: 1_000_000, wiki_links: 0, hn_stories: 0, github_repos: 0 })).toBe(40);
  });
  it("caps an unranked site below every ranked one", () => {
    const huge = openScore({ tranco_rank: null, wiki_links: 1e6, hn_stories: 1e6, github_repos: 1e6 });
    expect(huge).toBe(39);
    expect(openScore({ tranco_rank: null, wiki_links: 0, hn_stories: 0, github_repos: 0 })).toBe(0);
  });
  it("never goes down when an input goes up", () => {
    const base = { tranco_rank: 50_000, wiki_links: 3, hn_stories: 10, github_repos: 40 };
    const s = openScore(base);
    expect(openScore({ ...base, wiki_links: 30 })).toBeGreaterThanOrEqual(s);
    expect(openScore({ ...base, hn_stories: 100 })).toBeGreaterThanOrEqual(s);
    expect(openScore({ ...base, github_repos: 400 })).toBeGreaterThanOrEqual(s);
    expect(openScore({ ...base, tranco_rank: 5_000 })).toBeGreaterThan(s);
  });
  it("adds at most 15 for evidence and stays within 100", () => {
    expect(openScore({ tranco_rank: 230, wiki_links: 48, hn_stories: 2440, github_repos: 43571 })).toBe(91);
    expect(openScore({ tranco_rank: 2, wiki_links: 1e6, hn_stories: 1e6, github_repos: 1e6 })).toBe(100);
  });
});

describe("headline and deltas", () => {
  it("prefers Domain Rating and falls back to the open score", () => {
    expect(headline({ dr: "41.5", open_score: 30 })).toEqual({ value: 41.5, source: "ahrefs" });
    expect(headline({ dr: null, open_score: 30 })).toEqual({ value: 30, source: "open" });
    expect(headline({ dr: null, open_score: null })).toBeNull();
  });
  it("compares only points from the same source", () => {
    const now = new Date("2026-12-07T12:00:00Z");
    const hist = [
      { day: "2026-11-20", dr: null, open_score: 30, tranco_rank: null },
      { day: "2026-12-01", dr: null, open_score: 33, tranco_rank: null },
      { day: "2026-12-07", dr: null, open_score: 36, tranco_rank: null },
    ];
    expect(deltaOver(hist, 7, now)).toBe(3);
    expect(deltaOver(hist, 30, now)).toBe(6);
    // The latest point is DR, the earlier ones are open ratings: nothing to compare.
    expect(deltaOver([...hist.slice(0, 2), { day: "2026-12-07", dr: 12, open_score: 36, tranco_rank: null }], 30, now)).toBeNull();
    expect(deltaOver(hist.slice(2), 30, now)).toBeNull();
  });
  it("ignores backfilled rank-only days", () => {
    const now = new Date("2026-12-07T12:00:00Z");
    const hist = [
      { day: "2026-12-01", dr: null, open_score: null, tranco_rank: 900_000 },
      { day: "2026-12-06", dr: null, open_score: 40, tranco_rank: 890_000 },
      { day: "2026-12-07", dr: null, open_score: 41, tranco_rank: 880_000 },
    ];
    expect(deltaOver(hist, 30, now)).toBe(1);
  });
  it("finds the milestone crossed and the goal progress", () => {
    expect(milestoneCrossed(28, 31)).toBe(30);
    expect(milestoneCrossed(31, 33)).toBeNull();
    expect(milestoneCrossed(31, 28)).toBeNull();
    expect(milestoneCrossed(9.4, 10)).toBe(10);
    expect(goalProgress(20, 40)).toBe(50);
    expect(goalProgress(50, 40)).toBe(100);
    expect(goalProgress(null, 40)).toBeNull();
    expect(goalProgress(20, null)).toBeNull();
  });
  it("prices advanced domains per domain", () => {
    expect(RATING_FREE_DOMAINS).toBe(6);
    expect(advancedPrice(3)).toBe(3 * RATING_ADVANCED_CREDITS);
  });
});

const json = (body: unknown, ok = true) => (async () => ({ ok, json: async () => body })) as unknown as typeof fetch;

describe("sources", () => {
  it("reads Tranco ranks newest first, and tells unranked from no answer", async () => {
    const r = await trancoRanks("x.com", json({ ranks: [{ date: "2026-12-01", rank: 9 }, { date: "2026-12-03", rank: 7 }] }));
    expect(r?.[0]).toEqual({ date: "2026-12-03", rank: 7 });
    expect(await trancoRanks("x.com", json({ ranks: [] }))).toEqual([]);
    expect(await trancoRanks("x.com", json({}, false))).toBeUndefined();
  });
  it("counts distinct Wikipedia articles", async () => {
    const r = await wikipediaLinks("x.com", json({ query: { exturlusage: [{ title: "A" }, { title: "A" }, { title: "B b" }] } }));
    expect(r?.count).toBe(2);
    expect(r?.evidence[1]?.url).toBe("https://en.wikipedia.org/wiki/B_b");
  });
  it("scales the Hacker News total by the share of hits really on the domain", async () => {
    const r = await hackerNewsStories(
      "x.com",
      json({ nbHits: 40, hits: [{ url: "https://x.com/a", objectID: "1", title: "a" }, { url: "https://blog.x.com/b", objectID: "2" }, { url: "https://notx.com/c", objectID: "3" }, { url: "https://x.community/d", objectID: "4" }] }),
    );
    expect(r?.count).toBe(20);
    expect(r?.evidence.map((e) => e.url)).toEqual(["https://news.ycombinator.com/item?id=1", "https://news.ycombinator.com/item?id=2"]);
  });
  it("treats a GitHub rate limit as no answer, not zero", async () => {
    expect(await githubRepos("x.com", json({ message: "rate limit" }, false))).toBeUndefined();
    expect((await githubRepos("x.com", json({ total_count: 3, items: [{ full_name: "a/b", html_url: "https://github.com/a/b" }] })))?.count).toBe(3);
  });
  it("measure() leaves a failed source undefined so yesterday's value is kept", async () => {
    const fetcher = (async (url: string) => {
      if (String(url).includes("tranco")) return { ok: true, json: async () => ({ ranks: [{ date: "2026-12-06", rank: 500 }] }) };
      return { ok: false, json: async () => ({}) };
    }) as unknown as typeof fetch;
    const m = await measure("x.com", { fetcher });
    expect(m.tranco_rank).toBe(500);
    expect(m.wiki_links).toBeUndefined();
    expect(m.hn_stories).toBeUndefined();
    expect(m.github_repos).toBeUndefined();
    expect(m.dr).toBeUndefined();
    expect(m.evidence).toEqual({});
  });
});

describe("changeFor", () => {
  const track = { domain: "x.com", tier: "advanced" as const, goal: 30, notify: true, last_notified: 28, last_notified_source: "open" };
  const dom = (open_score: number, dr: number | null = null) => ({ dr, open_score, tranco_rank: 1000 });

  it("sets a baseline without emailing on the first reading", () => {
    const c = changeFor({ ...track, last_notified: null, last_notified_source: null }, dom(28));
    expect(c.row).toBeNull();
    expect(c.baseline).toEqual({ last_notified: 28, last_notified_source: "open" });
  });
  it("reports a move with milestone and goal", () => {
    const c = changeFor(track, dom(31));
    expect(c.row).toMatchObject({ domain: "x.com", from: 28, value: 31, label: "Open rating" });
    expect(c.row?.note).toContain("Milestone: you passed 30.");
    expect(c.row?.note).toContain("Goal reached: 30.");
  });
  it("keeps milestones for advanced domains", () => {
    expect(changeFor({ ...track, tier: "basic", goal: null }, dom(31)).row?.note).toBeUndefined();
  });
  it("stays quiet under one point, and when the source changes", () => {
    expect(changeFor(track, dom(28)).row).toBeNull();
    expect(changeFor(track, dom(28)).baseline).toBeNull();
    const switched = changeFor(track, dom(31, 12));
    expect(switched.row).toBeNull();
    expect(switched.baseline).toEqual({ last_notified: 12, last_notified_source: "ahrefs" });
  });
  it("moves the baseline silently when alerts are off", () => {
    const c = changeFor({ ...track, notify: false }, dom(35));
    expect(c.row).toBeNull();
    expect(c.baseline?.last_notified).toBe(35);
  });
});

describe("crawlproof rating CLI", () => {
  const run = async (positional: string[], flags: Record<string, string | boolean>, reply: { status: number; json: Record<string, unknown> }) => {
    const calls: Array<{ method: string; path: string; body?: Record<string, unknown> }> = [];
    const lines: string[] = [];
    const errors: string[] = [];
    const code = await runRating(
      positional,
      flags,
      async (method, path, body) => {
        calls.push({ method, path, body });
        return reply;
      },
      { write: (l) => lines.push(l), error: (l) => errors.push(l) },
    );
    return { code, calls, lines, errors };
  };

  it("checks a domain and prints the attribution when the number is Ahrefs'", async () => {
    const r = await run(["check", "Example.com"], {}, {
      status: 200,
      json: { domain: "example.com", rating: 41.5, source: "ahrefs", tranco_rank: 1200, attribution: "Domain Rating by Ahrefs", attribution_url: "https://ahrefs.com/" },
    });
    expect(r.code).toBe(0);
    expect(r.calls[0]).toMatchObject({ method: "GET", path: "/api/rating/v1/check?domain=Example.com" });
    expect(r.lines.join("\n")).toContain("41.5 DR");
    expect(r.lines.join("\n")).toContain("Domain Rating by Ahrefs (https://ahrefs.com/)");
  });
  it("adds, sets and removes through the API", async () => {
    const ok = { status: 200, json: { domain: { domain: "x.com", rating: 12, source: "open" } } };
    expect((await run(["add", "x.com"], { advanced: true }, ok)).calls[0]).toMatchObject({ method: "POST", path: "/api/rating/v1/domains", body: { domain: "x.com", advanced: true } });
    const set = await run(["set", "x.com"], { goal: "40", listed: "on", notify: "off" }, ok);
    expect(set.calls[0]).toMatchObject({ method: "PATCH", path: "/api/rating/v1/domains/x.com", body: { goal: 40, listed: true, notify: false } });
    expect((await run(["set", "x.com"], { goal: "none" }, ok)).calls[0]?.body).toEqual({ goal: null });
    expect((await run(["remove", "x.com"], {}, { status: 200, json: { ok: true } })).calls[0]).toMatchObject({ method: "DELETE" });
  });
  it("returns 1 with the API's message, 2 on bad usage", async () => {
    const r = await run(["add", "x.com"], {}, { status: 402, json: { error: "out of credits" } });
    expect(r.code).toBe(1);
    expect(r.errors[0]).toBe("error: out of credits");
    expect((await run(["set", "x.com"], {}, { status: 200, json: {} })).code).toBe(2);
    expect((await run(["nope"], {}, { status: 200, json: {} })).code).toBe(2);
  });
});
