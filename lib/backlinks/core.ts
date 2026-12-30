// Backlink marketplace: prices, list parsing and quotes. Pure, no server
// imports, so the paste box previews exactly what the API will store.
// Limits mirror 20261230120000_backlink_marketplace.sql.

import { normaliseDomain } from "@/lib/rating/core";

export const MAX_PASTE_ROWS = 5000;
export const MAX_LISTINGS = 20_000;
export const MAX_ORDER_ITEMS = 100;
/** CrawlProof's share of a completed order. */
export const FEE_RATE = 0.2;
export const HOLD_DAYS = 14;
/** Days past the promised turnaround before an undelivered order refunds itself. */
export const OVERDUE_REFUND_DAYS = 7;
export const MAX_CHECK_FAILURES = 3;
export const MIN_WITHDRAW_CENTS = 500;
const MAX_CENTS = 1_000_000;

export const RELS = ["sponsored", "nofollow", "dofollow"] as const;
export type Rel = (typeof RELS)[number];
export const PLACEMENTS = ["link", "post", "written"] as const;
export type Placement = (typeof PLACEMENTS)[number];
export const ADDONS = ["extra_link", "social"] as const;
export type Addon = (typeof ADDONS)[number];

export const PRICE_KEYS = ["link_cents", "post_cents", "written_cents", "extra_link_cents", "social_cents"] as const;
export type PriceKey = (typeof PRICE_KEYS)[number];
export type Prices = Record<PriceKey, number | null>;

/** Smallest price per key: a placement is $5 or more, an add-on $1. */
export const MIN_CENTS: Record<PriceKey, number> = {
  link_cents: 500,
  post_cents: 500,
  written_cents: 500,
  extra_link_cents: 100,
  social_cents: 100,
};

export const PRICE_LABEL: Record<PriceKey, string> = {
  link_cents: "Link",
  post_cents: "Blog post",
  written_cents: "Written post",
  extra_link_cents: "Extra link",
  social_cents: "Social share",
};
export const PRICE_HELP: Record<PriceKey, string> = {
  link_cents: "A link added to an existing page",
  post_cents: "Buyer sends the article, seller publishes it",
  written_cents: "Seller writes and publishes the article",
  extra_link_cents: "Add-on: a second link in the same placement",
  social_cents: "Add-on: seller shares the page on social",
};
export const PLACEMENT_KEY: Record<Placement, PriceKey> = { link: "link_cents", post: "post_cents", written: "written_cents" };
export const ADDON_KEY: Record<Addon, PriceKey> = { extra_link: "extra_link_cents", social: "social_cents" };

export type ListingPatch = Partial<Prices> & {
  niche?: string | null;
  notes?: string | null;
  rel?: Rel;
  turnaround_days?: number;
  status?: "active" | "paused";
};
export type ListingInput = ListingPatch & { url: string; domain: string };

export class BacklinkError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

export const usd = (cents: number): string =>
  `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

/** "$50", "50", "49.99", "1,200" to cents. Null when it is not a plain amount. */
export function parsePrice(raw: unknown): number | null {
  const s = String(raw ?? "")
    .trim()
    .replace(/^(?:usd|\$)\s*/i, "")
    .replace(/\s*(?:usd|\$)$/i, "")
    .replace(/,(?=\d{3}\b)/g, "");
  return /^\d{1,6}(\.\d{1,2})?$/.test(s) ? Math.round(Number(s) * 100) : null;
}

export function checkPrice(key: PriceKey, cents: number): string | null {
  if (!Number.isInteger(cents) || cents < MIN_CENTS[key] || cents > MAX_CENTS) {
    return `${PRICE_LABEL[key]} price must be between ${usd(MIN_CENTS[key])} and ${usd(MAX_CENTS)}.`;
  }
  return null;
}

/** One site per listing: https, no www, no query or hash, no trailing slash past the root. */
export function normaliseListingUrl(raw: unknown): { url: string; domain: string } | null {
  let s = String(raw ?? "").trim();
  if (!s || s.length > 500 || /\s/.test(s)) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol) || u.port || u.username) return null;
  const domain = normaliseDomain(u.hostname);
  if (!domain) return null;
  return { url: `https://${domain}${u.pathname.replace(/\/+$/, "") || "/"}`, domain };
}

const HEADER = /^(url|urls|domain|domains|site|website|page)$/i;
/** Columns a CSV header may name, so an export can be edited and pasted back. */
const COLUMNS: Record<string, PriceKey | "niche" | "notes" | "rel" | "turnaround_days"> = {
  link: "link_cents",
  link_price: "link_cents",
  price: "link_cents",
  post: "post_cents",
  post_price: "post_cents",
  guest_post: "post_cents",
  blog_post: "post_cents",
  written: "written_cents",
  written_price: "written_cents",
  written_post: "written_cents",
  extra_link: "extra_link_cents",
  social: "social_cents",
  niche: "niche",
  category: "niche",
  notes: "notes",
  rel: "rel",
  turnaround_days: "turnaround_days",
};

function splitCells(line: string): string[] {
  const sep = line.includes("\t") ? "\t" : line.includes("|") ? "|" : line.includes(";") ? ";" : ",";
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"' && !cur.trim()) {
      quoted = true;
      cur = "";
    } else if (c === sep) {
      out.push(cur.trim());
      cur = "";
    } else cur += c;
  }
  out.push(cur.trim());
  return out;
}

export type ParseResult = {
  rows: ListingInput[];
  errors: { line: number; text: string; reason: string }[];
  duplicates: number;
};

/**
 * Read a pasted list. Accepts, in any mix:
 *   example.com                                 one per line
 *   a.com b.com, c.com                          several per line
 *   https://example.com/blog, 50, 120, saas     prices in order: link, post, written; then a niche
 *   url,link,post,written,niche                 a CSV with a header row (our own export)
 * Defaults fill whatever a line does not say.
 */
export function parseList(text: string, defaults: ListingPatch = {}): ParseResult {
  const seen = new Map<string, ListingInput>();
  const errors: ParseResult["errors"] = [];
  let duplicates = 0;
  let header: string[] | null = null;
  const put = (site: { url: string; domain: string }, extra: ListingPatch) => {
    if (seen.has(site.url)) duplicates++;
    seen.set(site.url, { ...defaults, ...extra, ...site });
  };

  const readLine = (line: string): string | null => {
    const cells = splitCells(line);
    if (HEADER.test(cells[0] ?? "")) {
      header = cells.map((c) => c.toLowerCase().replace(/[\s-]+/g, "_"));
      return null;
    }
    const extra: Record<string, unknown> = {};

    if (header) {
      const site = normaliseListingUrl(cells[0]);
      if (!site) return "Not a valid domain or URL.";
      for (let k = 1; k < cells.length; k++) {
        const col = COLUMNS[header[k] ?? ""];
        const v = cells[k]!;
        if (!col || !v) continue;
        if (col.endsWith("_cents")) {
          const cents = parsePrice(v);
          if (cents === null) return `"${v}" is not a price.`;
          extra[col] = cents;
        } else extra[col] = v;
      }
      const clean = cleanPatch(extra);
      if (!clean.ok) return clean.error;
      put(site, clean.patch);
      return null;
    }

    // No header: every cell that is a site is a listing; the rest describe it.
    const tokens = cells.flatMap((c) => {
      const parts = c.split(/\s+/).filter(Boolean);
      return parts.length > 1 && parts.every((p) => normaliseListingUrl(p) || parsePrice(p) !== null) ? parts : [c];
    });
    const sites = tokens.map(normaliseListingUrl);
    if (!sites[0]) return "Not a valid domain or URL.";
    const order: PriceKey[] = ["link_cents", "post_cents", "written_cents"];
    let slot = 0;
    for (const [k, t] of tokens.entries()) {
      if (sites[k]) continue;
      if (/^[\d$]/.test(t)) {
        const cents = parsePrice(t);
        const key = order[slot++];
        if (cents === null || !key) return `"${t}" is not a price.`;
        extra[key] = cents;
      } else if (!t || t === "-") slot++;
      else extra.niche = t;
    }
    const clean = cleanPatch(extra);
    if (!clean.ok) return clean.error;
    for (const s of sites) if (s) put(s, clean.patch);
    return null;
  };

  String(text ?? "")
    .split(/\r\n|\r|\n/)
    .forEach((raw, i) => {
      const line = raw.trim().replace(/^[-*•]\s+/, "");
      if (!line || line.startsWith("#")) return;
      const reason = readLine(line);
      if (reason) errors.push({ line: i + 1, text: line.slice(0, 120), reason });
    });
  return { rows: [...seen.values()], errors, duplicates };
}

const tidy = (v: unknown, max: number): string | null =>
  String(v ?? "").trim().replace(/\s+/g, " ").slice(0, max) || null;

/** Validate listing fields from any caller. Unknown keys are refused, not ignored. */
export function cleanPatch(raw: unknown): { ok: true; patch: ListingPatch } | { ok: false; error: string } {
  const patch: Record<string, unknown> = {};
  for (const [k, v] of Object.entries((raw ?? {}) as Record<string, unknown>)) {
    if (v === undefined) continue;
    if ((PRICE_KEYS as readonly string[]).includes(k)) {
      if (v !== null) {
        const err = typeof v === "number" ? checkPrice(k as PriceKey, v) : `${k} must be a number of cents.`;
        if (err) return { ok: false, error: err };
      }
      patch[k] = v;
    } else if (k === "niche") patch.niche = tidy(v, 60)?.toLowerCase() ?? null;
    else if (k === "notes") patch.notes = tidy(v, 500);
    else if (k === "rel") {
      if (!RELS.includes(v as Rel)) return { ok: false, error: `rel must be one of ${RELS.join(", ")}.` };
      patch.rel = v;
    } else if (k === "status") {
      if (v !== "active" && v !== "paused") return { ok: false, error: "status must be active or paused." };
      patch.status = v;
    } else if (k === "turnaround_days") {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > 60) return { ok: false, error: "Turnaround must be 1 to 60 days." };
      patch.turnaround_days = n;
    } else return { ok: false, error: `Unknown field "${k.slice(0, 40)}".` };
  }
  return { ok: true, patch: patch as ListingPatch };
}

/** Price of one placement on one listing, or why it cannot be bought. */
export function quote(
  listing: Prices,
  placement: Placement,
  addons: readonly Addon[],
): { ok: true; price_cents: number; fee_cents: number } | { ok: false; error: string } {
  let price = 0;
  for (const key of [PLACEMENT_KEY[placement], ...[...new Set(addons)].map((a) => ADDON_KEY[a])]) {
    const cents = listing[key];
    if (cents === null || cents === undefined) return { ok: false, error: `does not offer "${PRICE_LABEL[key]}"` };
    price += cents;
  }
  return { ok: true, price_cents: price, fee_cents: Math.round(price * FEE_RATE) };
}

/** RFC 4180 cell; a leading formula character is neutralised for spreadsheets. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
