// GET /hosted-blog/<host>[/rss.xml|/sitemap.xml|/<slug>]
// A site's web server proxies its /blog here. Public, no session, no app shell.
import { type NextRequest } from "next/server";
import { renderIndex, renderPost, renderRss, renderSitemap, type HostedPost, type HostedSite } from "@/lib/hosted-blog/render";
import { normaliseDomain } from "@/lib/rating/core";
import { serviceClient } from "@/lib/supabase/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const POST = "title, slug, excerpt, meta_description, content_html, image_url, tags, published_at, created_at, updated_at";
const send = (body: string, type: string, status = 200) =>
  new Response(body, {
    status,
    headers: { "content-type": `${type}; charset=utf-8`, "cache-control": status === 200 ? "public, max-age=60, s-maxage=300" : "no-store", "x-content-type-options": "nosniff" },
  });

export async function GET(_req: NextRequest, ctx: { params: Promise<{ host: string; path?: string[] }> }) {
  const { host, path = [] } = await ctx.params;
  const domain = normaliseDomain(host);
  const svc = serviceClient();
  const found = domain
    ? await svc.from("lx_site").select("id, domain, name, description, project_id, author_name, author_url").eq("domain", domain).eq("hosted_blog", true).neq("status", "flagged").limit(1).maybeSingle()
    : { data: null, error: null };
  if (found.error) return send("Temporarily unavailable.", "text/plain", 503);
  const site = found.data as HostedSite | null;
  if (!site || path.length > 1) return send("Not found.", "text/plain", 404);

  // A guest post is hosted by its target, not by the site that wrote it.
  const posts = () => svc.from("lx_article").select(POST).eq("status", "published").or(`target_site_id.eq.${site.id},and(site_id.eq.${site.id},target_site_id.is.null)`);
  const slug = path[0];
  if (slug && slug !== "rss.xml" && slug !== "sitemap.xml") {
    const { data, error } = await posts().eq("slug", slug).limit(1).maybeSingle();
    if (error) return send("Temporarily unavailable.", "text/plain", 503);
    return data ? send(renderPost(site, data as HostedPost), "text/html") : send("Not found.", "text/plain", 404);
  }
  const { data, error } = await posts().order("published_at", { ascending: false, nullsFirst: false }).limit(slug === "sitemap.xml" ? 1000 : 50);
  if (error) return send("Temporarily unavailable.", "text/plain", 503);
  const rows = (data ?? []) as HostedPost[];
  if (slug === "rss.xml") return send(renderRss(site, rows), "application/rss+xml");
  if (slug === "sitemap.xml") return send(renderSitemap(site, rows), "application/xml");
  return send(renderIndex(site, rows), "text/html");
}
