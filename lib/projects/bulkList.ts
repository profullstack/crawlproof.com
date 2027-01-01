// Reading a pasted or uploaded list of sites for the bulk "New project" form.
// Pure, and shared by the form (live count) and the server action (the list
// that is actually created), so both always agree on what the list says.

/** Sites in one submission. */
export const BULK_MAX = 500;
/** Characters in one submission, far above BULK_MAX ordinary URLs. */
export const BULK_MAX_CHARS = 200_000;

const DAY_MS = 24 * 60 * 60 * 1000;
/** Scheduled audits run hourly: six minutes apart is ten sites an hour. */
const STAGGER_MS = 6 * 60 * 1000;

export type BulkSchedule = "off" | "daily" | "weekly" | "monthly";
export const SCHEDULE_DAYS: Record<Exclude<BulkSchedule, "off">, number> = {
  daily: 1,
  weekly: 7,
  monthly: 30,
};

export function isBulkSchedule(v: unknown): v is BulkSchedule {
  return v === "off" || v === "daily" || v === "weekly" || v === "monthly";
}

// A bare domain, with an optional port and path. The last label must start with
// a letter, so "3.5" and "v1.2" in a spreadsheet column are not sites.
const BARE_DOMAIN =
  /^(?:[\p{L}\p{N}_](?:[\p{L}\p{N}_-]*[\p{L}\p{N}])?\.)+\p{L}[\p{L}\p{N}-]*\.?(?::\d+)?(?:[/?#].*)?$/u;

function looksLikeSite(token: string): boolean {
  return /^https?:\/\/./i.test(token) || BARE_DOMAIN.test(token);
}

export type ParsedList = {
  /** Sites as written, in order, each once. */
  sites: string[];
  /** Lines with no site in them. */
  unreadable: string[];
  /** Entries dropped because the same site is earlier in the list. */
  duplicates: number;
};

/**
 * One site per line, or several separated by spaces, commas, semicolons or
 * tabs. Other text on a line that does hold a site (a CSV's other columns) is
 * ignored; a line with none is reported, apart from "#" comments and a header.
 * `firstPerLine` is for files, where a second URL is another column.
 */
export function parseSiteList(text: string, opts: { firstPerLine?: boolean } = {}): ParsedList {
  const sites: string[] = [];
  const unreadable: string[] = [];
  const seen = new Set<string>();
  let duplicates = 0;
  let first = true;

  for (const raw of text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const isFirst = first;
    first = false;

    const tokens = line
      .split(/[\s,;]+/)
      .map((t) => t.replace(/^["'<(\[]+|["'>)\]]+$/g, ""))
      .filter(Boolean);
    let found = tokens.filter(looksLikeSite);
    if (found.length === 0) {
      const header = isFirst && /^["']?(domains?|urls?|web ?sites?|sites?|hosts?|hostnames?|names?)\b/i.test(line);
      if (!header) unreadable.push(line.slice(0, 200));
      continue;
    }
    if (opts.firstPerLine) found = found.slice(0, 1);
    for (const site of found) {
      const key = siteKey(site);
      if (seen.has(key)) {
        duplicates++;
        continue;
      }
      seen.add(key);
      sites.push(site);
    }
  }
  return { sites, unreadable, duplicates };
}

function parse(site: string): URL | null {
  try {
    return new URL(/^https?:\/\//i.test(site) ? site : `https://${site}`);
  } catch {
    return null;
  }
}

/**
 * What makes two entries the same site: host without "www." plus path and
 * query. http/https, a trailing slash and a #fragment do not count.
 */
export function siteKey(site: string): string {
  const u = parse(site);
  if (!u) return site.trim().toLowerCase();
  const host = u.host.replace(/^www\./, "").replace(/\.$/, "");
  return `${host}${u.pathname.replace(/\/+$/, "")}${u.search}`;
}

/** Project name: the domain, with the path when the entry is a page. */
export function siteName(site: string): string {
  const u = parse(site);
  if (!u) return site.slice(0, 120);
  return `${u.hostname.replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}`.slice(0, 120);
}

/**
 * First run of each of `total` sites. One site's first run is one period from
 * now; a list is spread out after that, because every audit that falls due
 * together runs together, and 80 at once took the site down (2026-11-18). Later
 * runs keep the spread. It never exceeds one period.
 */
export function staggeredRun(
  schedule: BulkSchedule,
  index: number,
  total: number,
  now = Date.now(),
): string | null {
  if (schedule === "off") return null;
  const period = SCHEDULE_DAYS[schedule] * DAY_MS;
  const step = Math.min(STAGGER_MS, period / Math.max(1, total));
  return new Date(now + period + index * step).toISOString();
}
