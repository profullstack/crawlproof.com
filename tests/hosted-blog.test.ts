import { describe, expect, it } from "vitest";
import { cleanArticle, splitTitle } from "@/lib/hosted-blog/clean";
import { renderIndex, renderPost, renderRss, type HostedPost, type HostedSite } from "@/lib/hosted-blog/render";
import { linkProblem } from "@/lib/backlinks/page";

const T = "https://buyer.com/page";
const link = [{ url: T, anchor: "Buyer" }];

describe("buyer content", () => {
  it("strips everything that could run or restyle the page", () => {
    const out = cleanArticle(
      `<script>alert(1)</script><p onclick="x()" style="position:fixed">Hi <a href="${T}" onmouseover="x()">me</a></p><iframe src="//evil"></iframe><svg onload=x()></svg><form><input></form><img src="javascript:x()"><img src="https://ok.com/a.png" onerror="x()"><div><a href="javascript:x()">j</a></div>`,
      link, "sponsored",
    );
    expect(out).not.toMatch(/script|iframe|svg|form|input|on\w+=|style=|javascript|<div/i);
    expect(out).toContain(`<a href="${T}" rel="sponsored">me</a>`);
    expect(out).toContain('src="https://ok.com/a.png"');
  });
  it("keeps only the links that were paid for", () => {
    const out = cleanArticle(`<p><a href="https://casino.example/x">casino</a> and <a href="http://www.buyer.com/page/">ours</a></p>`, link, "dofollow");
    expect(out.match(/<a /g)).toHaveLength(1);
    expect(out).toContain("casino and");
    expect(out).not.toContain("rel=");
  });
  it("adds a paid link the article forgot, and the live check then passes", () => {
    const html = cleanArticle("<p>No link here.</p>", [{ url: T, anchor: '<b>"x"</b>' }], "nofollow");
    expect(html).toContain("&lt;b&gt;");
    expect(linkProblem({ url: "https://a.com/blog/x", status: 200, html, robots: "" }, T, "nofollow")).toBeNull();
  });
  it("reads the title from the first line", () => {
    expect(splitTitle("# **Big** title\n\nBody\n")).toEqual({ title: "Big title", body: "Body" });
    expect(splitTitle("x".repeat(300)).title).toBe("");
  });
});

describe("hosted pages", () => {
  const site = { id: "1", domain: "a.com", name: 'A "<x>"', description: null, project_id: "p", author_name: null, author_url: null } as HostedSite;
  const post = { title: "T </title><script>x", slug: "t", excerpt: "e", meta_description: "m", content_html: "<p>body</p>", image_url: null, tags: [], published_at: "2026-12-30T00:00:00Z", created_at: "2026-12-30T00:00:00Z", updated_at: null } as HostedPost;
  it("escapes titles and points the canonical at the real site", () => {
    const html = renderPost(site, post);
    expect(html).toContain('rel="canonical" href="https://a.com/blog/t"');
    expect(html).not.toContain("<script>x");
    expect(html).toContain("<p>body</p>");
    expect(renderRss(site, [post])).toContain("https://a.com/blog/t");
  });
  it("keeps an empty blog out of search", () => {
    expect(renderIndex(site, [])).toContain("noindex");
    expect(renderIndex(site, [post])).not.toContain("noindex");
  });
});
