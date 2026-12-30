// Fetching and reading other people's pages: ownership proof and live-link
// checks. Every hop is checked against private address space first.

import * as cheerio from "cheerio";
import { assertPublicTarget } from "@/lib/net-guard";
import { normaliseDomain } from "@/lib/rating/core";
import type { Rel } from "./core";

// The same crawler identity every CrawlProof check uses (lib/audit/fetch.ts).
const UA = "CrawlProofBot/1.0 (+https://crawlproof.com/bot)";
const MAX_BYTES = 3_000_000;

export type Page = { url: string; status: number; html: string; robots: string };
export type Fetcher = (url: string) => Promise<Page>;

export async function fetchPage(url: string): Promise<Page> {
  let current = url;
  const signal = AbortSignal.timeout(15_000);
  for (let hop = 0; hop < 6; hop++) {
    if (!/^https?:$/.test(new URL(current).protocol)) throw new Error("Not a web page.");
    await assertPublicTarget(current);
    const res = await fetch(current, {
      redirect: "manual",
      signal,
      headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5" },
      cache: "no-store",
    });
    const next = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (next) {
      await res.body?.cancel();
      current = new URL(next, current).toString();
      continue;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = res.body?.getReader();
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
      if (size > MAX_BYTES) {
        await reader.cancel();
        break;
      }
    }
    return {
      url: current,
      status: res.status,
      html: Buffer.concat(chunks).toString("utf8"),
      robots: res.headers.get("x-robots-tag") ?? "",
    };
  }
  throw new Error("Too many redirects.");
}

/** Same page, ignoring scheme, www, hash and a trailing slash. */
export function samePage(a: string, b: string): boolean {
  const key = (s: string) => {
    const u = new URL(s);
    return `${u.hostname.toLowerCase().replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}${u.search}`;
  };
  try {
    return key(a) === key(b);
  } catch {
    return false;
  }
}

/** Whether a page sits on what the seller listed: the domain, or under the one page they proved. */
export function withinListing(pageUrl: string, listingUrl: string, scope: "domain" | "page"): boolean {
  let page: URL;
  let listed: URL;
  try {
    page = new URL(pageUrl);
    listed = new URL(listingUrl);
  } catch {
    return false;
  }
  const host = normaliseDomain(page.hostname);
  const want = normaliseDomain(listed.hostname);
  if (!host || !want) return false;
  if (scope === "domain") return host === want || host.endsWith(`.${want}`);
  const base = listed.pathname.replace(/\/+$/, "");
  return host === want && (page.pathname.replace(/\/+$/, "") === base || page.pathname.startsWith(`${base}/`));
}

/** The site turned our crawler away, which says nothing about the link. */
export const turnedAway = (status: number): boolean => [402, 403, 429].includes(status);

/** Why this page does not carry a live, indexable link to `target` with the promised rel. Null = it does. */
export function linkProblem(page: Page, target: string, rel: Rel): string | null {
  if (page.status !== 200) return `The page answered HTTP ${page.status}.`;
  const $ = cheerio.load(page.html);
  const robots = [
    page.robots,
    ...$("meta")
      .toArray()
      .filter((m) => /^(robots|googlebot)$/i.test($(m).attr("name") ?? ""))
      .map((m) => $(m).attr("content") ?? ""),
  ]
    .join(",")
    .toLowerCase();
  if (/\b(noindex|none)\b/.test(robots)) return "The page is marked noindex, so search engines skip it.";
  let base = page.url;
  try {
    base = new URL($("base[href]").attr("href") ?? "", page.url).toString();
  } catch {
    /* keep the page URL */
  }
  // Inert markup is not a link anyone can follow.
  $("template, noscript, script, style").remove();
  const links = $("a[href]")
    .toArray()
    .filter((a) => {
      try {
        return samePage(new URL($(a).attr("href")!, base).toString(), target);
      } catch {
        return false;
      }
    });
  if (!links.length) return `No link to ${target} on the page.`;
  if (rel === "dofollow") {
    const followed = links.some((a) => !/\b(nofollow|sponsored|ugc)\b/i.test($(a).attr("rel") ?? ""));
    if (!followed || /\bnofollow\b/.test(robots)) return "The link is there but nofollowed, and the listing sold it as dofollow.";
  }
  return null;
}

/** Ownership proof inside a page: our meta tag, or a CrawlProof script tag for one of the seller's own projects. */
export function provesOwnership(html: string, token: string, projectIds: ReadonlySet<string>): boolean {
  const $ = cheerio.load(html);
  const meta = $("meta")
    .toArray()
    .some((m) => $(m).attr("name")?.toLowerCase() === "crawlproof-verify" && $(m).attr("content")?.trim() === token);
  if (meta) return true;
  return $("script[src][data-site]")
    .toArray()
    .some((s) => {
      const src = $(s).attr("src") ?? "";
      const site = ($(s).attr("data-site") ?? "").trim().toLowerCase();
      return /^(https:)?\/\/crawlproof\.com\//.test(src) && projectIds.has(site);
    });
}
