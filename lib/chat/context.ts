// What the AI knows about a site when its owner wrote no notes: the site's
// /llms.txt if it has one, else its homepage title and meta description.
// Cached per origin for six hours; private targets are refused (the project
// URL is customer input).

import { assertPublicTarget } from "@/lib/net-guard";

const TTL = 6 * 3600_000;
const cache = new Map<string, { at: number; text: string }>();

function meta(html: string, re: RegExp): string {
  const m = html.match(re);
  return m ? m[1].replace(/\s+/g, " ").trim() : "";
}

async function get(url: string): Promise<Response | null> {
  try {
    await assertPublicTarget(url);
    return await fetch(url, {
      headers: { "user-agent": "CrawlProofChat/1.0 (+https://crawlproof.com/docs/statistics#chat)" },
      redirect: "follow",
      signal: AbortSignal.timeout(4000),
    });
  } catch {
    return null;
  }
}

export async function siteContext(siteUrl: string | null): Promise<string> {
  if (!siteUrl) return "";
  let origin: string;
  try {
    origin = new URL(siteUrl).origin;
  } catch {
    return "";
  }
  const hit = cache.get(origin);
  if (hit && Date.now() - hit.at < TTL) return hit.text;
  let text = "";
  const llms = await get(`${origin}/llms.txt`);
  if (llms?.ok && /text\/(plain|markdown)/i.test(llms.headers.get("content-type") ?? "")) {
    const body = (await llms.text()).trim();
    if (body.length > 40 && !/^<!doctype|^<html/i.test(body)) text = body.slice(0, 3500);
  }
  if (!text) {
    const home = await get(`${origin}/`);
    if (home?.ok) {
      const html = (await home.text()).slice(0, 200_000);
      const title = meta(html, /<title[^>]*>([^<]{1,300})<\/title>/i);
      const desc =
        meta(html, /<meta[^>]+name=["']description["'][^>]+content=["']([^"']{1,600})["']/i) ||
        meta(html, /<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']{1,600})["']/i);
      text = [title && `Homepage title: ${title}`, desc && `Description: ${desc}`].filter(Boolean).join("\n");
    }
  }
  cache.set(origin, { at: Date.now(), text });
  return text;
}

/** The page the visitor is on, as the widget reports it (untrusted, so short). */
export function pageContext(ctx: unknown): string {
  if (!ctx || typeof ctx !== "object") return "";
  const c = ctx as Record<string, unknown>;
  const clip = (v: unknown, n: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, n) : "");
  const title = clip(c.title, 200);
  const desc = clip(c.description, 400);
  if (!title && !desc) return "";
  return `The visitor is on a page titled "${title}"${desc ? ` described as: ${desc}` : ""}.`;
}
