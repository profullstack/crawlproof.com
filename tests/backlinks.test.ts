import { describe, expect, it, vi } from "vitest";
import { cleanPatch, csvCell, normaliseListingUrl, parseList, parsePrice, quote, type Prices } from "@/lib/backlinks/core";
import { linkProblem, provesOwnership, withinListing, type Page } from "@/lib/backlinks/page";
import { proveOwnership, txtNames } from "@/lib/backlinks/verify";
import { afterCheck } from "@/lib/backlinks/tick";
import { checkOrder, orderView, type Order } from "@/lib/backlinks/orders";
import { parseSelection } from "@/lib/backlinks/store";
import { runBacklinks } from "@/lib/backlinks/cli";

const NONE: Prices = { link_cents: null, post_cents: null, written_cents: null, extra_link_cents: null, social_cents: null };

describe("pasted lists", () => {
  it("reads one per line, several per line, URLs, bullets and comments", () => {
    const r = parseList("example.com\n- https://www.Foo.org/blog/?utm=1#x\n# note\n\na.com b.com, c.com", { link_cents: 5000 });
    expect(r.rows.map((x) => x.url)).toEqual(["https://example.com/", "https://foo.org/blog", "https://a.com/", "https://b.com/", "https://c.com/"]);
    expect(r.rows.every((x) => x.link_cents === 5000)).toBe(true);
    expect(r.errors).toEqual([]);
  });
  it("reads per-line prices and niche over the defaults", () => {
    const r = parseList("a.com, 50, $1200.50, 200, SaaS\nb.com\t\t80\nc.com 25", { link_cents: 9900, rel: "nofollow" });
    expect(r.rows[0]).toMatchObject({ link_cents: 5000, post_cents: 120050, written_cents: 20000, niche: "saas", rel: "nofollow" });
    expect(r.rows[1]).toMatchObject({ link_cents: 9900, post_cents: 8000 });
    expect(r.rows[2]).toMatchObject({ link_cents: 2500 });
  });
  it("reads its own CSV export back", () => {
    const r = parseList('url,link,post,written,extra_link,social,niche,rel,turnaround_days,notes,status,verified\r\nhttps://a.com/,50.00,,75.50,10.00,,"food, drink",dofollow,3,"say ""hi""",active,yes');
    expect(r.errors).toEqual([]);
    expect(r.rows).toEqual([{ url: "https://a.com/", domain: "a.com", link_cents: 5000, written_cents: 7550, extra_link_cents: 1000, niche: "food, drink", rel: "dofollow", turnaround_days: 3, notes: 'say "hi"' }]);
  });
  it("names the bad lines and keeps the good ones; the last duplicate wins", () => {
    const r = parseList("not a site\na.com, 1\na.com, 50\nwww.a.com, 60\nlocalhost\n10.0.0.1\njavascript:alert(1)");
    expect(r.rows).toEqual([{ url: "https://a.com/", domain: "a.com", link_cents: 6000 }]);
    expect(r.duplicates).toBe(1);
    expect(r.errors.map((e) => e.line)).toEqual([1, 2, 5, 6, 7]);
  });
  it("handles 5,000 lines quickly", () => {
    const t = Date.now();
    expect(parseList(Array.from({ length: 5000 }, (_, i) => `site${i}.com, ${i % 90 + 10}`).join("\n")).rows).toHaveLength(5000);
    expect(Date.now() - t).toBeLessThan(2000);
  });
  it("parses prices strictly", () => {
    expect([parsePrice("$50"), parsePrice("1,200"), parsePrice("49.99 usd"), parsePrice("5e3"), parsePrice("-5"), parsePrice("")]).toEqual([5000, 120000, 4999, null, null, null]);
  });
});

describe("fields", () => {
  it("refuses unknown keys, wrong types and out-of-range prices", () => {
    expect(cleanPatch({ verified_at: "now" }).ok).toBe(false);
    expect(cleanPatch({ link_cents: "5000" }).ok).toBe(false);
    expect(cleanPatch({ link_cents: 499 }).ok).toBe(false);
    expect(cleanPatch({ rel: "x" }).ok).toBe(false);
    expect(cleanPatch({ link_cents: null, social_cents: 100 })).toEqual({ ok: true, patch: { link_cents: null, social_cents: 100 } });
  });
  it("needs ids or an explicit all, so an empty body cannot delete everything", () => {
    expect(() => parseSelection({})).toThrow(/Say which/);
    expect(() => parseSelection({ ids: [] })).toThrow();
    expect(() => parseSelection({ ids: ["1"] })).toThrow();
    expect(parseSelection({ all: true, q: "Sa,as)" })).toEqual({ ids: null, q: "saas", state: null });
  });
  it("neutralises spreadsheet formulas", () => {
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
  });
});

describe("quote", () => {
  it("adds add-ons once and takes the fee", () => {
    const l = { ...NONE, link_cents: 5000, social_cents: 1000 };
    expect(quote(l, "link", ["social", "social"])).toEqual({ ok: true, price_cents: 6000, fee_cents: 1200 });
    expect(quote(l, "post", []).ok).toBe(false);
    expect(quote(l, "link", ["extra_link"]).ok).toBe(false);
  });
});

const page = (html: string, over: Partial<Page> = {}): Page => ({ url: "https://a.com/p", status: 200, html, robots: "", ...over });

describe("live-link check", () => {
  const T = "https://buyer.com/page";
  it("finds the link whatever the scheme, www or trailing slash", () => {
    expect(linkProblem(page('<a href="http://www.buyer.com/page/#x">b</a>'), T, "sponsored")).toBeNull();
  });
  it("rejects a missing, commented-out, inert or lookalike link", () => {
    for (const h of ["", `<!-- <a href="${T}">b</a> -->`, `<template><a href="${T}">b</a></template>`, `<a href="${T}-2">b</a>`, `<a href="https://buyer.com.evil.com/page">b</a>`]) {
      expect(linkProblem(page(h), T, "sponsored"), h).toMatch(/No link/);
    }
  });
  it("holds a dofollow listing to its promise and refuses noindex", () => {
    const nf = `<a rel="nofollow noopener" href="${T}">b</a>`;
    expect(linkProblem(page(nf), T, "sponsored")).toBeNull();
    expect(linkProblem(page(nf), T, "dofollow")).toMatch(/nofollowed/);
    expect(linkProblem(page(`<meta name="robots" content="index, nofollow"><a href="${T}">b</a>`), T, "dofollow")).toMatch(/nofollowed/);
    expect(linkProblem(page(`<a href="${T}">b</a>`, { robots: "noindex" }), T, "sponsored")).toMatch(/noindex/);
    expect(linkProblem(page("", { status: 404 }), T, "sponsored")).toMatch(/404/);
  });
  it("keeps the placement on the listed site, or under the one proved page", () => {
    expect(withinListing("https://blog.a.com/x", "https://a.com/", "domain")).toBe(true);
    expect(withinListing("https://nota.com/x", "https://a.com/", "domain")).toBe(false);
    expect(withinListing("https://a.com/me/post", "https://a.com/me", "page")).toBe(true);
    expect(withinListing("https://a.com/meow", "https://a.com/me", "page")).toBe(false);
  });
});

describe("ownership", () => {
  const token = "tok123";
  const own = "11111111-2222-3333-4444-555555555555";
  const ids = new Set([own]);
  const site = { url: "https://blog.a.com/", domain: "blog.a.com" };
  const nothing = async () => { throw new Error("down"); };

  it("accepts the DNS record on the site or a parent", async () => {
    expect(txtNames("blog.a.com")).toEqual(["_crawlproof.blog.a.com", "_crawlproof.a.com"]);
    const txt = async (n: string) => (n === "_crawlproof.a.com" ? [`crawlproof-verify=${token}`] : []);
    expect(await proveOwnership(site, token, ids, { txt, fetchPage: nothing })).toEqual({ ok: true, scope: "domain" });
  });
  it("accepts our tag only for the seller's own project and only from our host", () => {
    const tag = (id: string, host = "crawlproof.com") => `<script data-site="${id}" src="https://${host}/stats.js"></script>`;
    expect(provesOwnership(tag(own), token, ids)).toBe(true);
    expect(provesOwnership(tag("99999999-2222-3333-4444-555555555555"), token, ids)).toBe(false);
    expect(provesOwnership(tag(own, "evil.com"), token, ids)).toBe(false);
    expect(provesOwnership(`<p>&lt;meta name="crawlproof-verify" content="${token}"&gt;</p>`, token, ids)).toBe(false);
  });
  it("does not accept proof served by another host after a redirect", async () => {
    const fetchPage = async () => ({ url: "https://mine.com/", status: 200, html: token, robots: "" });
    expect((await proveOwnership(site, token, ids, { txt: async () => [], fetchPage })).ok).toBe(false);
  });
  it("limits a page-level tag to that page", async () => {
    const listing = { url: "https://a.com/me", domain: "a.com" };
    const fetchPage = async (url: string) => ({ url, status: 200, robots: "", html: url === listing.url ? `<meta name="crawlproof-verify" content="${token}">` : "" });
    expect(await proveOwnership(listing, token, ids, { txt: async () => [], fetchPage })).toEqual({ ok: true, scope: "page" });
  });
});

describe("hold", () => {
  const now = Date.parse("2027-01-10T00:00:00Z");
  const ok = { problem: null, blocked: false };
  const gone = { problem: "gone", blocked: false };
  it("never refunds or pays because a site blocked the checker", async () => {
    const o = { listing_url: "https://a.com/", listing_scope: "domain", rel: "sponsored", target_url: "https://b.com/", extra_target_url: null } as const;
    const seen = await checkOrder(o, "https://a.com/p", async (url) => ({ url, status: 429, html: "", robots: "" }));
    expect(seen.blocked).toBe(true);
    expect(afterCheck({ release_at: "2027-01-09T00:00:00Z", check_failures: 2 }, seen, now)).toMatchObject({ act: "wait", failures: 2 });
    expect(afterCheck({ release_at: "2026-12-01T00:00:00Z", check_failures: 2 }, seen, now).act).toBe("review");
    expect((await checkOrder(o, "https://a.com/p", async (url) => ({ url, status: 404, html: "", robots: "" }))).blocked).toBe(false);
  });
  it("releases only after the hold and refunds after three failed days", () => {
    expect(afterCheck({ release_at: "2027-01-11T00:00:00Z", check_failures: 0 }, ok, now)).toEqual({ act: "wait", failures: 0, next: "2027-01-11T00:00:00.000Z" });
    expect(afterCheck({ release_at: "2027-01-10T00:00:00Z", check_failures: 2 }, ok, now).act).toBe("release");
    // Past the release date a broken link still is not paid for.
    expect(afterCheck({ release_at: "2027-01-01T00:00:00Z", check_failures: 0 }, gone, now)).toMatchObject({ act: "wait", failures: 1 });
    expect(afterCheck({ release_at: "2027-01-01T00:00:00Z", check_failures: 2 }, gone, now).act).toBe("refund");
  });
  it("never shows either party the other's account id", () => {
    const v = orderView({ buyer_id: "b", seller_id: "s", price_cents: 100, fee_cents: 20 } as Order, "s");
    expect(v).toMatchObject({ role: "seller", seller_gets_cents: 80 });
    expect(JSON.stringify(v)).not.toMatch(/buyer_id|seller_id|checkout_id/);
  });
});

describe("crawlproof backlinks CLI", () => {
  const run = async (pos: string[], flags: Record<string, string | boolean>, json = {}) => {
    const call = vi.fn(async () => ({ status: 200, json }));
    const err: string[] = [];
    const code = await runBacklinks(pos, flags, call as never, { write: () => {}, error: (l) => err.push(l) }, () => "a.com\nb.com");
    return { code, call, err };
  };
  it("adds a file with dollar prices", async () => {
    const r = await run(["add", "sites.txt"], { link: "50", post: "off", update: true }, { inserted: 2, updated: 0, skipped: 0, error_count: 0, errors: [] });
    expect(r.call).toHaveBeenCalledWith("POST", "/api/backlinks/v1/listings", { text: "a.com\nb.com", defaults: { link_cents: 5000, post_cents: null }, update_existing: true });
  });
  it("reprices everything, and will not delete without --yes or a selection", async () => {
    expect((await run(["set"], { all: true, percent: "10" })).call.mock.calls[0]).toEqual(["PATCH", "/api/backlinks/v1/listings", { all: true, q: undefined, state: undefined, set: {}, percent: 10 }]);
    for (const [pos, flags] of [[["delete"], { yes: true }], [["delete", "x"], {}]] as const) {
      const r = await run([...pos], flags as never);
      expect(r.code).toBe(2);
      expect(r.call).not.toHaveBeenCalled();
    }
  });
});
