// Where the rating numbers come from. Every source takes a bare domain name
// and asks a third-party index about it; the domain itself is never fetched.
//
// A source that fails or is rate limited returns `undefined` ("no answer"),
// which the caller treats as "keep yesterday's value". Only a real answer of
// "nothing found" is 0 / null. Mixing those two up would draw a cliff in
// every chart each time GitHub throttles us.

import { env } from "@/lib/env";
import type { Signals } from "./core";

const UA = "CrawlProof-Rating/1.0 (+https://crawlproof.com/bot)";
const TIMEOUT_MS = 12_000;

export type Evidence = { source: "wikipedia" | "hackernews" | "github"; title: string; url: string };
/** Evidence per source; a source that gave no answer is absent, so its old list is kept. */
export type EvidenceMap = Partial<Record<Evidence["source"], Evidence[]>>;
export type Measured = { [K in keyof Signals]: Signals[K] | undefined } & { evidence: EvidenceMap };

type Fetcher = typeof fetch;

async function getJson(f: Fetcher, url: string, headers: Record<string, string> = {}): Promise<unknown | undefined> {
  try {
    const res = await f(url, {
      headers: { "user-agent": UA, accept: "application/json", ...headers },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
    if (!res.ok) return undefined;
    return await res.json();
  } catch {
    return undefined;
  }
}

/** Domain Rating by Ahrefs. Free endpoint, needs a (free) Ahrefs API key. */
export async function ahrefsDr(domain: string, f: Fetcher = fetch): Promise<number | null | undefined> {
  if (!env.ahrefsApiKey) return undefined;
  const j = (await getJson(f, `https://api.ahrefs.com/v3/public/domain-rating-free?target=${encodeURIComponent(domain)}`, {
    authorization: `Bearer ${env.ahrefsApiKey}`,
  })) as { domain_rating?: { domain_rating?: number | null } } | undefined;
  if (!j || typeof j !== "object" || !("domain_rating" in j)) return undefined;
  const v = j.domain_rating?.domain_rating;
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

export type TrancoDay = { date: string; rank: number };

// Tranco allows one lookup a second. Every call in this process queues behind
// the previous one, so a burst of instant checks cannot trip the limit.
const TRANCO_GAP_MS = 1100;
let trancoQueue: Promise<void> = Promise.resolve();
function trancoTurn(): Promise<void> {
  const turn = trancoQueue;
  trancoQueue = turn.then(() => new Promise((r) => setTimeout(r, TRANCO_GAP_MS)));
  return turn;
}

/** Tranco top-1M rank, with about a month of history. Empty list = not ranked. */
export async function trancoRanks(domain: string, f: Fetcher = fetch): Promise<TrancoDay[] | undefined> {
  const url = `https://tranco-list.eu/api/ranks/domain/${encodeURIComponent(domain)}`;
  type Body = { ranks?: Array<{ date?: string; rank?: number }> } | undefined;
  let j: Body;
  // Injected fetchers (tests) skip the pacing.
  for (let attempt = 0; attempt < 3 && !Array.isArray(j?.ranks); attempt++) {
    if (f === fetch) await trancoTurn();
    j = (await getJson(f, url)) as Body;
    if (f !== fetch) break;
  }
  if (!j || !Array.isArray(j.ranks)) return undefined;
  return j.ranks
    .filter((r): r is TrancoDay => typeof r.date === "string" && typeof r.rank === "number" && r.rank > 0)
    .sort((a, b) => b.date.localeCompare(a.date));
}

/** English Wikipedia articles that link to the domain. Counted up to 500. */
export async function wikipediaLinks(domain: string, f: Fetcher = fetch): Promise<{ count: number; evidence: Evidence[] } | undefined> {
  const j = (await getJson(
    f,
    `https://en.wikipedia.org/w/api.php?action=query&list=exturlusage&euquery=${encodeURIComponent(domain)}&eulimit=500&eunamespace=0&euprop=title%7Curl&format=json`,
  )) as { query?: { exturlusage?: Array<{ title?: string; url?: string }> } } | undefined;
  const rows = j?.query?.exturlusage;
  if (!Array.isArray(rows)) return undefined;
  const titles = [...new Set(rows.map((r) => r.title).filter((t): t is string => !!t))];
  return {
    count: titles.length,
    evidence: titles.slice(0, 15).map((t) => ({
      source: "wikipedia" as const,
      title: t,
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(t.replace(/ /g, "_"))}`,
    })),
  };
}

/** Hacker News stories whose URL is on the domain. Quoted + no typo tolerance, or Algolia returns lookalikes. */
export async function hackerNewsStories(domain: string, f: Fetcher = fetch): Promise<{ count: number; evidence: Evidence[] } | undefined> {
  const j = (await getJson(
    f,
    `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(`"${domain}"`)}&restrictSearchableAttributes=url&typoTolerance=false&tags=story&hitsPerPage=15`,
  )) as { nbHits?: number; hits?: Array<{ title?: string; objectID?: string; url?: string }> } | undefined;
  if (!j || typeof j.nbHits !== "number") return undefined;
  const onDomain = (u: string | undefined) => {
    try {
      const h = new URL(u ?? "").hostname.replace(/^www\./, "");
      return h === domain || h.endsWith(`.${domain}`);
    } catch {
      return false;
    }
  };
  const page = j.hits ?? [];
  const hits = page.filter((h) => onDomain(h.url));
  return {
    // Algolia matches word prefixes, so a page can hold lookalike hosts. Scale
    // the total by the share of this page that really is on the domain.
    count: page.length ? Math.round((j.nbHits * hits.length) / page.length) : 0,
    evidence: hits.slice(0, 15).map((h) => ({
      source: "hackernews" as const,
      title: h.title ?? h.url ?? "",
      url: `https://news.ycombinator.com/item?id=${h.objectID}`,
    })),
  };
}

/** Public GitHub repositories whose README names the domain. */
export async function githubRepos(domain: string, f: Fetcher = fetch): Promise<{ count: number; evidence: Evidence[] } | undefined> {
  const j = (await getJson(
    f,
    `https://api.github.com/search/repositories?q=${encodeURIComponent(`"${domain}" in:readme`)}&sort=stars&per_page=15`,
    { accept: "application/vnd.github+json" },
  )) as { total_count?: number; items?: Array<{ full_name?: string; html_url?: string }> } | undefined;
  if (!j || typeof j.total_count !== "number") return undefined;
  return {
    count: j.total_count,
    evidence: (j.items ?? [])
      .filter((i) => i.full_name && i.html_url)
      .slice(0, 15)
      .map((i) => ({ source: "github" as const, title: i.full_name!, url: i.html_url! })),
  };
}

/**
 * Ask every source about one domain. `github: false` skips the slow,
 * tightly limited GitHub search (the refresher only asks it weekly).
 */
export async function measure(
  domain: string,
  opts: { github?: boolean; fetcher?: Fetcher } = {},
): Promise<Measured & { tranco_history: TrancoDay[] }> {
  const f = opts.fetcher ?? fetch;
  const [dr, tranco, wiki, hn, gh] = await Promise.all([
    ahrefsDr(domain, f),
    trancoRanks(domain, f),
    wikipediaLinks(domain, f),
    hackerNewsStories(domain, f),
    opts.github === false ? Promise.resolve(undefined) : githubRepos(domain, f),
  ]);
  return {
    dr,
    tranco_rank: tranco === undefined ? undefined : (tranco[0]?.rank ?? null),
    tranco_history: tranco ?? [],
    wiki_links: wiki?.count,
    hn_stories: hn?.count,
    github_repos: gh?.count,
    evidence: {
      ...(wiki ? { wikipedia: wiki.evidence } : {}),
      ...(hn ? { hackernews: hn.evidence } : {}),
      ...(gh ? { github: gh.evidence } : {}),
    },
  };
}
