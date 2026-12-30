import { describe, expect, it, vi } from "vitest";
import { parseOutline, tidySection, writeArticleInParts } from "@/lib/lx/articleParts";
import { collectLinkViolations } from "@/lib/lx/articleGen";

const OUTLINE = "**TITLE:** How to keep a small forum alive\nSUMMARY: What a forum owner can do each week so members keep posting and reading.\n1. Why it goes quiet\n2) Ask better questions\n3. Pick moderators\n4. **Weekly routine**\n5. When to prune\n6. Next steps\n7. Extra";
const body = "Members reply when a post asks for something specific. ".repeat(16);
const input = {
  topic: "keep a forum active", brand: { domain: "a.com", description: "A forum host. More." }, audience: "owners",
  links: [{ url: "https://a.com/x", about: "X" }, { url: "https://p.com/y", about: "Y", partner: true }],
};

describe("writing in parts", () => {
  it("reads a decorated outline and refuses a useless one", () => {
    expect(parseOutline(OUTLINE)).toMatchObject({ title: "How to keep a small forum alive", sections: ["Why it goes quiet", "Ask better questions", "Pick moderators", "Weekly routine", "When to prune", "Next steps"] });
    expect(parseOutline("Sure! Here is an outline.")).toBeNull();
  });
  it("drops headings, HTML, images and links nobody asked for", () => {
    const t = tidySection('## Heading\n\nA [bad](https://evil.com) and [good](https://a.com/x) <script>x</script> ![i](https://a.com/i.png)', "https://a.com/x");
    expect(t).toBe("A bad and [good](https://a.com/x) x");
  });
  it("retries a short section, and claims only links that are really there", async () => {
    let n = 0;
    const write = vi.fn(async ({ name, user }: { name: string; user: string }) => {
      if (name === "lx_outline") return OUTLINE;
      if (++n === 1) return "Too short.";
      return body + (user.includes("https://a.com/x") ? " See [X](https://a.com/x)." : "");
    });
    const a = await writeArticleInParts(input, write);
    expect(write).toHaveBeenCalledTimes(1 + 6 + 1);
    expect(a.used_internal_link_urls).toEqual(["https://a.com/x"]);
    expect(a.used_exchange_link_urls).toEqual([]);
    expect(collectLinkViolations(a, new Set(["https://p.com/y"]))).toEqual([]);
    expect(a.slug).toBe("how-to-keep-a-small-forum-alive");
    expect(a.markdown_body.match(/^## /gm)).toHaveLength(6);
  });
  it("writes a section again when it holds a blank to fill in", async () => {
    let n = 0;
    const write = vi.fn(async ({ name }: { name: string }) => (name === "lx_outline" ? OUTLINE : ++n === 1 ? `${body} Sign it with your company name.` : `${body} Keep a todo list. [Your guide](https://evil.com)`));
    const a = await writeArticleInParts({ ...input, links: [] }, write);
    expect(write).toHaveBeenCalledTimes(1 + 6 + 1);
    expect(a.markdown_body).not.toContain("company name");
  });
  it("always credits a guest author", async () => {
    const a = await writeArticleInParts({ ...input, links: [], credit: { url: "https://g.com", name: "g.com" } }, async ({ name }) => (name === "lx_outline" ? OUTLINE : body));
    expect(a.markdown_body).toContain("[g.com](https://g.com)");
    expect(a.used_internal_link_urls).toEqual(["https://g.com"]);
  });
  it("writes two articles at a time, and a failure frees its place", async () => {
    // An article makes one call at a time, so calls in flight = articles being written.
    let now = 0, most = 0, n = 0;
    const one = () => {
      const fail = n++ === 0;
      return writeArticleInParts({ ...input, links: [] }, async ({ name }) => {
        most = Math.max(most, ++now);
        await new Promise((r) => setTimeout(r, 1));
        now--;
        if (fail) throw new Error("x");
        return name === "lx_outline" ? OUTLINE : body;
      });
    };
    const done = await Promise.allSettled(Array.from({ length: 6 }, one));
    expect(done.filter((d) => d.status === "fulfilled")).toHaveLength(5);
    expect(most).toBe(2);
  });
  it("gives up with the provider's error instead of looping", async () => {
    const write = vi.fn(async () => { throw new Error("c0mpute down"); });
    await expect(writeArticleInParts(input, write)).rejects.toThrow("c0mpute down");
    expect(write).toHaveBeenCalledTimes(3);
  });
});

import { parseKeywordLines } from "@/lib/lx/buyerJourneyKeywords";
import { parseTopics, researchHostedTopics } from "@/lib/lx/keywordsResearch";

describe("topics as plain lines", () => {
  it("reads keyword lines and ignores chatter and unknown kinds", () => {
    const o = parseKeywordLines("Here you go:\n1. comparison | commercial | \"Uptime tools vs cron jobs\"\nnonsense | commercial | a b c\nproblem_aware | informational | server keeps going down", { seedQuery: "s", offer: "o" });
    expect(o.keyword_clusters.map((c) => c.keywords[0]!.keyword)).toEqual(["uptime tools vs cron jobs", "server keeps going down"]);
  });
  it("cleans topics and skips ones already covered", () => {
    expect(parseTopics("Topics:\n1. **How to run a quiet forum**\n- how to run a quiet forum\n2. Short\n3. Picking your first forum moderators", new Set(["picking your first forum moderators"]))).toEqual(["how to run a quiet forum"]);
  });
  it("queues topics for a hosted blog without any paid lookup, and refuses a site it knows nothing about", async () => {
    const inserted: unknown[] = [];
    const db = { from: () => ({ select: () => ({ eq: () => ({ limit: async () => ({ data: [], error: null }) }) }), insert: async (r: unknown[]) => (inserted.push(...r), { error: null }) }) };
    const site = { domain: "a.com", name: "A", description: "A bulletin board for people who restore radios.", publish_days: [1], publish_hour: 9, daily_article_count: 1 };
    const write = vi.fn(async () => "1. How to clean an old radio dial\n2. Finding parts for tube radios today");
    expect(await researchHostedTopics("s", site, db as never, write)).toEqual({ ok: true, inserted: 2, apiCost: 0 });
    expect(inserted).toHaveLength(2);
    expect((await researchHostedTopics("s", { ...site, description: "" }, db as never, write)).ok).toBe(false);
  });
});
