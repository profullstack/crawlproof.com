// The pages of a hosted blog, as plain HTML with no client code of ours beyond
// the site's own stats tag.
import { buildArticleJsonLd } from "@/lib/lx/webhookDeliver";

export type HostedSite = { id: string; domain: string; name: string | null; description: string | null; project_id: string; author_name: string | null; author_url: string | null };
export type HostedPost = { title: string; slug: string; excerpt: string | null; meta_description: string; content_html: string; image_url: string | null; tags: string[] | null; published_at: string | null; created_at: string; updated_at: string | null };

export const esc = (s: unknown) =>
  String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const blog = (s: HostedSite) => `https://${s.domain}/blog`;
const when = (p: HostedPost) => p.published_at ?? p.created_at;
const label = (s: HostedSite) => s.name?.trim() || s.domain;
const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });

const CSS = `:root{color-scheme:light dark}*{box-sizing:border-box}body{margin:0;font:17px/1.65 system-ui,sans-serif;background:Canvas;color:CanvasText}
.w{max-width:44rem;margin:0 auto;padding:1.5rem 1.25rem 4rem}header{display:flex;gap:1rem;justify-content:space-between;padding-bottom:1rem;border-bottom:1px solid color-mix(in srgb,CanvasText 18%,transparent)}
header a{font-weight:650;color:inherit;text-decoration:none}h1{font-size:clamp(1.8rem,5vw,2.5rem);line-height:1.15;margin:2.5rem 0 .5rem;text-wrap:balance}h2,h3{line-height:1.25;margin:2rem 0 .5rem}
.m{color:color-mix(in srgb,CanvasText 65%,transparent);font-size:.92rem}img{max-width:100%;height:auto;border-radius:.5rem}pre{overflow-x:auto;padding:1rem;background:color-mix(in srgb,CanvasText 7%,transparent);border-radius:.5rem}
table{display:block;overflow-x:auto;border-collapse:collapse}td,th{padding:.4rem .7rem;border:1px solid color-mix(in srgb,CanvasText 18%,transparent)}blockquote{margin:1.5rem 0;padding-left:1rem;border-left:3px solid color-mix(in srgb,CanvasText 25%,transparent)}
ul.p{list-style:none;padding:0}ul.p li{padding:1.25rem 0;border-bottom:1px solid color-mix(in srgb,CanvasText 14%,transparent)}ul.p a{font-size:1.2rem;font-weight:650}body{overflow-wrap:break-word}`;

function page(site: HostedSite, o: { title: string; description: string; url: string; body: string; head?: string }): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(o.title)}</title>
<meta name="description" content="${esc(o.description.slice(0, 300))}"><link rel="canonical" href="${esc(o.url)}"><link rel="alternate" type="application/rss+xml" title="${esc(label(site))}" href="${blog(site)}/rss.xml">
<meta property="og:title" content="${esc(o.title)}"><meta property="og:description" content="${esc(o.description.slice(0, 300))}"><meta property="og:url" content="${esc(o.url)}">${o.head ?? ""}<style>${CSS}</style></head>
<body><div class="w"><header><a href="https://${esc(site.domain)}/">${esc(label(site))}</a><a href="${blog(site)}">Blog</a></header><main>${o.body}</main></div>
<script async data-site="${esc(site.project_id)}" src="https://crawlproof.com/stats.js"></script></body></html>`;
}

export function renderIndex(site: HostedSite, posts: HostedPost[]): string {
  const items = posts.map((p) => `<li><a href="${blog(site)}/${esc(p.slug)}">${esc(p.title)}</a><div class="m">${day(when(p))}</div><p>${esc(p.excerpt || p.meta_description)}</p></li>`).join("");
  return page(site, {
    title: `Blog: ${label(site)}`,
    description: site.description || `Articles from ${label(site)}.`,
    url: blog(site),
    // An empty blog has nothing to index.
    head: posts.length ? "" : '<meta name="robots" content="noindex">',
    body: `<h1>${esc(label(site))} blog</h1>${items ? `<ul class="p">${items}</ul>` : '<p class="m">No posts yet.</p>'}`,
  });
}

export function renderPost(site: HostedSite, p: HostedPost): string {
  const url = `${blog(site)}/${p.slug}`;
  const description = p.excerpt || p.meta_description;
  const ld = buildArticleJsonLd({ url, title: p.title, description, imageUrl: p.image_url, publishedAt: when(p), updatedAt: p.updated_at ?? when(p), authorName: site.author_name, authorUrl: site.author_url, publisherName: label(site), tags: p.tags ?? [] });
  return page(site, {
    title: p.title,
    description,
    url,
    head: `<meta property="og:type" content="article">${p.image_url ? `<meta property="og:image" content="${esc(p.image_url)}">` : ""}${ld}`,
    body: `<article><h1>${esc(p.title)}</h1><p class="m">${day(when(p))}${site.author_name ? ` · ${esc(site.author_name)}` : ""}</p>${p.image_url ? `<img src="${esc(p.image_url)}" alt="">` : ""}${p.content_html}</article>`,
  });
}

export function renderRss(site: HostedSite, posts: HostedPost[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>${esc(label(site))}</title><link>${blog(site)}</link><description>${esc(site.description || `Articles from ${label(site)}`)}</description>${posts
    .map((p) => `<item><title>${esc(p.title)}</title><link>${blog(site)}/${esc(p.slug)}</link><guid>${blog(site)}/${esc(p.slug)}</guid><pubDate>${new Date(when(p)).toUTCString()}</pubDate><description>${esc(p.excerpt || p.meta_description)}</description></item>`)
    .join("")}</channel></rss>`;
}

export function renderSitemap(site: HostedSite, posts: HostedPost[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${posts.length ? `<url><loc>${blog(site)}</loc></url>` : ""}${posts
    .map((p) => `<url><loc>${blog(site)}/${esc(p.slug)}</loc><lastmod>${new Date(p.updated_at ?? when(p)).toISOString()}</lastmod></url>`)
    .join("")}</urlset>`;
}
