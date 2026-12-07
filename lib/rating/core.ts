// Domain Rating tracker: the pure parts. No database, no network, so the
// browser bundle, the CLI and the tests can all import this file.
//
// Two numbers exist for a domain:
//   dr          Domain Rating by Ahrefs (their free public endpoint). Present
//               only when AHREFS_API_KEY is configured and Ahrefs answered.
//   open_score  CrawlProof's own 0-100 rating, computed from open data anyone
//               can check: the Tranco top-1M rank plus links found on
//               Wikipedia, Hacker News and GitHub. Always present.
// The headline is dr when we have it, the open score otherwise. They are never
// compared with each other: a change is only a change within one source.

/** Domains an account tracks free, refreshed daily. */
export const RATING_FREE_DOMAINS = 6;
/** Credits for one advanced domain for RATING_PERIOD_DAYS. Pay as you go: no plan. */
export const RATING_ADVANCED_CREDITS = 1;
export const RATING_PERIOD_DAYS = 30;
/** Hard ceiling per account, so one account cannot queue the whole refresher. */
export const RATING_MAX_DOMAINS = 500;
/** A domain is re-measured at most this often, whoever asks. */
export const RATING_REFRESH_MIN_MS = 60 * 60 * 1000;
/** The refresher re-measures tracked domains once they are this stale. */
export const RATING_STALE_MS = 20 * 60 * 60 * 1000;
/** GitHub's unauthenticated search allows ten calls a minute; weekly is plenty. */
export const RATING_GITHUB_STALE_MS = 7 * 24 * 60 * 60 * 1000;
/** Anonymous instant checks per IP per day on /rating. */
export const RATING_ANON_DAILY_CHECKS = 20;

export const AHREFS_ATTRIBUTION = "Domain Rating by Ahrefs";
export const AHREFS_URL = "https://ahrefs.com/";

export type RatingSource = "ahrefs" | "open";
export type RatingTier = "basic" | "advanced";

export type Signals = {
  dr: number | null;
  tranco_rank: number | null;
  wiki_links: number | null;
  hn_stories: number | null;
  github_repos: number | null;
};

export type Headline = { value: number; source: RatingSource } | null;

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

/**
 * Reduce whatever a person pastes (URL, www host, mixed case, trailing dot) to
 * a bare hostname. Returns null for anything that is not a public DNS name.
 * We never fetch the domain itself, only pass the name to the data sources.
 */
export function normaliseDomain(input: unknown): string | null {
  let s = String(input ?? "").trim().toLowerCase();
  if (!s || s.length > 300) return null;
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  s = s.split(/[/?#]/)[0] ?? "";
  s = s.replace(/^[^@]*@/, "").replace(/:\d+$/, "").replace(/\.$/, "").replace(/^www\./, "");
  if (s.length < 4 || s.length > 253) return null;
  const labels = s.split(".");
  if (labels.length < 2) return null;
  if (!labels.every((l) => LABEL.test(l))) return null;
  const tld = labels[labels.length - 1]!;
  if (!/^[a-z]{2,63}$|^xn--[a-z0-9-]{1,59}$/.test(tld)) return null;
  if (["localhost", "local", "internal", "test", "invalid", "example", "onion"].includes(tld)) return null;
  return s;
}

const log10p = (n: number | null | undefined) => Math.log10(1 + Math.max(0, n ?? 0));

/**
 * CrawlProof open rating, 0-100, logarithmic like every authority score.
 *
 *   ranked in the Tranco top 1M:  100 - 10*log10(rank)        (40 at rank 1M, 100 at rank 1)
 *                                 + up to 15 for link evidence
 *   not ranked:                   link evidence only, capped at 39 so an
 *                                 unranked site never outscores a ranked one
 *
 * Link evidence = 9*log10(1+wikipedia) + 7*log10(1+hn) + 5*log10(1+github).
 * Every input only ever raises the score, and the formula is published on
 * /rating so anyone can recompute it.
 */
export function openScore(s: Pick<Signals, "tranco_rank" | "wiki_links" | "hn_stories" | "github_repos">): number {
  const evidence = 9 * log10p(s.wiki_links) + 7 * log10p(s.hn_stories) + 5 * log10p(s.github_repos);
  const rank = s.tranco_rank && s.tranco_rank > 0 ? s.tranco_rank : null;
  if (!rank) return Math.round(Math.min(39, evidence));
  const base = Math.max(40, 100 - 10 * Math.log10(rank));
  return Math.round(Math.min(100, base + Math.min(15, evidence / 4)));
}

export function headline(row: { dr?: number | string | null; open_score?: number | null } | null | undefined): Headline {
  if (!row) return null;
  const dr = row.dr === null || row.dr === undefined || row.dr === "" ? NaN : Number(row.dr);
  if (Number.isFinite(dr)) return { value: Math.round(dr * 10) / 10, source: "ahrefs" };
  if (typeof row.open_score === "number") return { value: row.open_score, source: "open" };
  return null;
}

export function sourceLabel(source: RatingSource): string {
  return source === "ahrefs" ? "DR" : "Open rating";
}

export type Snapshot = { day: string; dr: number | string | null; open_score: number | null; tranco_rank: number | null };

/**
 * Change over the last `days` days, within one source only. Null when there is
 * no earlier point from the same source to compare against.
 */
export function deltaOver(history: Snapshot[], days: number, now = new Date()): number | null {
  if (history.length < 2) return null;
  const sorted = [...history].sort((a, b) => a.day.localeCompare(b.day));
  const latest = headline(sorted[sorted.length - 1]);
  if (!latest) return null;
  const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
  // The oldest point inside the window from the same source.
  const base = sorted.find((p) => p.day >= cutoff && headline(p)?.source === latest.source);
  const from = base ? headline(base) : null;
  if (!from || base === sorted[sorted.length - 1]) return null;
  return Math.round((latest.value - from.value) * 10) / 10;
}

/** The multiple of ten a rating crossed going up, e.g. 28 -> 31 gives 30. */
export function milestoneCrossed(from: number, to: number): number | null {
  if (!(to > from)) return null;
  const m = Math.floor(to / 10) * 10;
  return m > from && m > 0 ? m : null;
}

export function goalProgress(value: number | null, goal: number | null): number | null {
  if (!goal || goal <= 0 || value === null) return null;
  return Math.max(0, Math.min(100, Math.round((value / goal) * 100)));
}

export function periodEnd(from = new Date()): string {
  return new Date(from.getTime() + RATING_PERIOD_DAYS * 86_400_000).toISOString();
}

/** What an account pays to keep `advanced` domains on for a period. */
export function advancedPrice(domains: number): number {
  return Math.max(0, domains) * RATING_ADVANCED_CREDITS;
}

export function fmtDelta(d: number | null): string {
  if (d === null) return "";
  if (d === 0) return "0";
  return `${d > 0 ? "+" : ""}${d}`;
}
