// Publish a paid blog-post order on the seller's own blog: a hosted one, or any
// site already connected to autoblog. The order is then delivered through the
// same live check as a hand-placed link.
import { randomUUID } from "node:crypto";
import { serviceClient } from "@/lib/supabase/service";
import { markdownToHtml } from "@/lib/markdown";
import { slugify, uniqueSlug } from "@/lib/lx/articleGen";
import { deliverArticle } from "@/lib/lx/webhookDeliver";
import { cleanArticle, splitTitle } from "@/lib/hosted-blog/clean";
import { BacklinkError } from "./core";
import type { Order } from "./orders";

const domainOf = (o: Pick<Order, "listing_url">) => new URL(o.listing_url).hostname;

/** Which of these domains the owner can publish to with one click. */
export async function publishableDomains(ownerId: string, domains: string[]): Promise<Set<string>> {
  if (!domains.length) return new Set();
  const { data } = await serviceClient()
    .from("lx_site").select("domain").eq("user_id", ownerId).neq("status", "flagged")
    .in("domain", [...new Set(domains)]).or("hosted_blog.eq.true,webhook_url.not.is.null");
  return new Set(((data ?? []) as { domain: string }[]).map((r) => r.domain));
}

/** Creates (or reuses) the article and returns its live URL. */
export async function publishOrder(o: Order & { article_id?: string | null }, input: { title?: unknown; article?: unknown }): Promise<string> {
  if (o.placement === "link") throw new BacklinkError("A link order goes on an existing page. Submit that page's URL.");
  const svc = serviceClient();
  const { data: site } = await svc.from("lx_site").select("id, blog_root_url, domain").eq("user_id", o.seller_id).eq("domain", domainOf(o)).or("hosted_blog.eq.true,webhook_url.not.is.null").limit(1).maybeSingle();
  if (!site) throw new BacklinkError("This site has no connected blog. Publish the post yourself and submit its URL.", 409);
  const root = String(site.blog_root_url || `https://${site.domain}/blog`).replace(/\/$/, "");

  if (o.article_id) {
    const { data: had } = await svc.from("lx_article").select("slug, status").eq("id", o.article_id).maybeSingle();
    if (had?.status === "published") return `${root}/${had.slug}`;
  }
  const source = String(input.article ?? o.brief ?? "").trim().slice(0, 60_000);
  const parts = splitTitle(source);
  const title = String(input.title ?? "").trim().slice(0, 160) || parts.title;
  const body = parts.title ? parts.body : source;
  if (!title || body.split(/\s+/).length < 100) {
    throw new BacklinkError(o.placement === "written" ? "Write the article first: a title and at least 100 words." : "The brief is not a full article. Paste the article here: a title and at least 100 words.");
  }
  const links = [{ url: o.target_url, anchor: o.anchor }, ...(o.extra_target_url ? [{ url: o.extra_target_url, anchor: o.extra_anchor ?? o.extra_target_url }] : [])];
  const html = cleanArticle(await markdownToHtml(body), links, o.rel);
  const summary = body.replace(/[#*_>`[\]]|\(https?:[^)]*\)/g, " ").replace(/\s+/g, " ").trim().slice(0, 155);
  const id = randomUUID();
  const slug = await uniqueSlug(svc, site.id as string, slugify(title) || `post-${id.slice(0, 8)}`);
  const { error } = await svc.from("lx_article").insert({
    id, site_id: site.id, title, slug, meta_description: summary, excerpt: summary, content_markdown: body, content_html: html,
    status: "ready", published_at: new Date().toISOString(), outbound_links: links,
  });
  if (error) throw new BacklinkError("Could not save the article. Try again.", 500);
  await svc.from("bl_orders").update({ article_id: id }).eq("id", o.id);
  const sent = await deliverArticle(id, { supabase: svc });
  if (sent.status === "failed") throw new BacklinkError(`The blog did not accept the post: ${sent.error ?? "unknown error"}`, 502);
  return `${root}/${slug}`;
}
