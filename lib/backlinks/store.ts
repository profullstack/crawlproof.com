// Backlink marketplace listings: mass create, update, delete, verify, export
// and the public market. Callers pass an owner id they have authenticated;
// the tables are service-role only.

import { randomBytes } from "node:crypto";
import { serviceClient } from "@/lib/supabase/service";
import {
  BacklinkError,
  MAX_LISTINGS,
  MAX_PASTE_ROWS,
  PRICE_KEYS,
  cleanPatch,
  csvCell,
  normaliseListingUrl,
  parseList,
  type ListingInput,
  type Placement,
  type Prices,
  type Rel,
} from "./core";
import { proveOwnership } from "./verify";

export type Listing = Prices & {
  id: string;
  url: string;
  domain: string;
  niche: string | null;
  notes: string | null;
  rel: Rel;
  turnaround_days: number;
  status: "active" | "paused";
  verified_at: string | null;
  verified_scope: "domain" | "page" | null;
  verify_checked_at: string | null;
  verify_error: string | null;
  hidden: boolean;
  created_at: string;
};
export type MarketRow = Prices & {
  id: string;
  url: string;
  domain: string;
  niche: string | null;
  notes: string | null;
  rel: Rel;
  turnaround_days: number;
  from_cents: number;
  dr: number | null;
  open_score: number | null;
  tranco_rank: number | null;
  rating: number | null;
  in_network: boolean;
};

export const STATES = ["live", "unverified", "unpriced", "paused"] as const;
export type State = (typeof STATES)[number];
/** Which listings a mass action covers: chosen ids, or everything matching the current filter. */
export type Selection = { ids: string[] | null; q: string | null; state: State | null };

const COLUMNS = `id, url, domain, niche, notes, rel, turnaround_days, ${PRICE_KEYS.join(", ")}, status, verified_at, verified_scope, verify_checked_at, verify_error, hidden, created_at`;
const MARKET_COLUMNS = `id, url, domain, niche, notes, rel, turnaround_days, ${PRICE_KEYS.join(", ")}, from_cents, dr, open_score, tranco_rank, rating, in_network`;
export const PAGE_SIZE = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

function fail(error: { message: string; code?: string } | null): void {
  if (!error) return;
  if (error.message.includes("listing limit reached")) throw new BacklinkError(`You can list up to ${MAX_LISTINGS.toLocaleString("en-US")} sites.`, 409);
  console.error("[backlinks]", error.message);
  throw new BacklinkError("Could not save that. Try again.", 500);
}

/** Search text safe inside a PostgREST or() filter. */
const searchable = (q: unknown) => String(q ?? "").trim().toLowerCase().replace(/[^\p{L}\p{N}.\-/_ ]/gu, "").slice(0, 80);
const like = (q: string) => `%${q.replace(/_/g, "\\_")}%`;

export function parseSelection(raw: unknown): Selection {
  const r = (raw ?? {}) as Record<string, unknown>;
  if (Array.isArray(r.ids)) {
    if (!r.ids.length || r.ids.length > MAX_LISTINGS || !r.ids.every(isUuid)) throw new BacklinkError("ids must be a list of listing ids.");
    return { ids: r.ids as string[], q: null, state: null };
  }
  // Acting on everything must be said out loud, so a missing `ids` never deletes an account's listings.
  if (r.all !== true) throw new BacklinkError('Say which listings: { "ids": [...] } or { "all": true, "q"?, "state"? }.');
  const state = r.state ? String(r.state) : null;
  if (state && !(STATES as readonly string[]).includes(state)) throw new BacklinkError(`state must be one of ${STATES.join(", ")}.`);
  return { ids: null, q: searchable(r.q) || null, state: state as State | null };
}

export async function verifyToken(ownerId: string): Promise<string> {
  const sellers = () => serviceClient().from("bl_sellers");
  const have = await sellers().select("verify_token").eq("owner_id", ownerId).maybeSingle();
  if (have.data) return have.data.verify_token as string;
  // Take the token from the write itself. While a page renders, Next answers a
  // repeated GET from its first response, so reading back the same way still
  // says "no row" and crashed every seller's first visit.
  const made = await sellers()
    .upsert({ owner_id: ownerId, verify_token: randomBytes(16).toString("hex") }, { onConflict: "owner_id", ignoreDuplicates: true })
    .select("verify_token")
    .maybeSingle();
  if (made.data) return made.data.verify_token as string;
  // Another request won the race. A different select is a different URL, so this one is really sent.
  const other = await sellers().select("owner_id, verify_token").eq("owner_id", ownerId).maybeSingle();
  if (other.data) return other.data.verify_token as string;
  console.error("[backlinks] verify token:", (other.error ?? made.error ?? have.error)?.message ?? "no row");
  throw new BacklinkError("Could not create your verification token. Try again.", 500);
}

/** Mass create from pasted text or a list of objects. */
export async function createListings(ownerId: string, body: Record<string, unknown>) {
  const defaults = cleanPatch(body.defaults);
  if (!defaults.ok) throw new BacklinkError(`Defaults: ${defaults.error}`);
  let rows: ListingInput[] = [];
  let errors: { line: number; text: string; reason: string }[] = [];
  let duplicates = 0;
  if (typeof body.text === "string") {
    if (body.text.length > 2_000_000) throw new BacklinkError("That list is too large. Split it up.", 413);
    ({ rows, errors, duplicates } = parseList(body.text, defaults.patch));
  } else if (Array.isArray(body.listings)) {
    const seen = new Map<string, ListingInput>();
    body.listings.forEach((item, i) => {
      const { url, ...rest } = (item ?? {}) as Record<string, unknown>;
      const site = normaliseListingUrl(url);
      const clean = cleanPatch(rest);
      if (!site) errors.push({ line: i + 1, text: String(url ?? "").slice(0, 120), reason: "Not a valid domain or URL." });
      else if (!clean.ok) errors.push({ line: i + 1, text: site.url, reason: clean.error });
      else {
        if (seen.has(site.url)) duplicates++;
        seen.set(site.url, { ...defaults.patch, ...clean.patch, ...site });
      }
    });
    rows = [...seen.values()];
  } else throw new BacklinkError("Send text (a pasted list) or listings (an array).");
  if (!rows.length) throw new BacklinkError(errors[0] ? `Line ${errors[0].line}: ${errors[0].reason}` : "Paste at least one domain or URL.");
  if (rows.length > MAX_PASTE_ROWS) throw new BacklinkError(`Up to ${MAX_PASTE_ROWS.toLocaleString("en-US")} sites at a time; that list has ${rows.length.toLocaleString("en-US")}.`, 413);

  const { data, error } = await serviceClient().rpc("bl_bulk_upsert", {
    p_owner: ownerId,
    p_rows: rows,
    p_update: body.update_existing === true,
    p_max: MAX_LISTINGS,
  });
  fail(error);
  const r = (data as { inserted: number; updated: number; skipped: number }[])[0]!;
  return { ...r, duplicates, errors: errors.slice(0, 200), error_count: errors.length };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function filtered(q: any, sel: Pick<Selection, "q" | "state">) {
  if (sel.q) q = q.or(`url.ilike.${like(sel.q)},niche.ilike.${like(sel.q)}`);
  if (sel.state === "live") q = q.eq("status", "active").not("verified_at", "is", null).or("link_cents.not.is.null,post_cents.not.is.null,written_cents.not.is.null");
  if (sel.state === "unverified") q = q.is("verified_at", null);
  if (sel.state === "unpriced") q = q.is("link_cents", null).is("post_cents", null).is("written_cents", null);
  if (sel.state === "paused") q = q.eq("status", "paused");
  return q;
}

export async function listListings(ownerId: string, opts: { q?: unknown; state?: unknown; page?: unknown } = {}) {
  const sel = parseSelection({ all: true, q: opts.q, state: opts.state });
  const page = Math.max(1, Math.min(1000, Math.trunc(Number(opts.page)) || 1));
  const { data, count, error } = await filtered(
    serviceClient().from("bl_listings").select(COLUMNS, { count: "exact" }).eq("owner_id", ownerId),
    sel,
  )
    .order("created_at", { ascending: false })
    .order("id")
    .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1);
  // PGRST103: a page past the end, e.g. after a mass delete.
  if (error && error.code !== "PGRST103") fail(error);
  return { listings: (data ?? []) as Listing[], total: count ?? 0, page, page_size: PAGE_SIZE };
}

export async function updateListings(ownerId: string, sel: Selection, set: unknown, percent: unknown) {
  const clean = cleanPatch(set);
  if (!clean.ok) throw new BacklinkError(clean.error);
  const pct = percent === undefined || percent === null || percent === "" ? null : Number(percent);
  if (pct !== null && (!Number.isFinite(pct) || pct < -90 || pct > 500)) throw new BacklinkError("Price change must be between -90% and +500%.");
  if (!Object.keys(clean.patch).length && !pct) throw new BacklinkError("Nothing to change.");
  const { data, error } = await serviceClient().rpc("bl_bulk_update", {
    p_owner: ownerId, p_ids: sel.ids, p_q: sel.q, p_state: sel.state, p_set: clean.patch, p_percent: pct,
  });
  fail(error);
  return { updated: Number(data ?? 0) };
}

export async function deleteListings(ownerId: string, sel: Selection) {
  const { data, error } = await serviceClient().rpc("bl_bulk_delete", { p_owner: ownerId, p_ids: sel.ids, p_q: sel.q, p_state: sel.state });
  fail(error);
  return { deleted: Number(data ?? 0) };
}

/** Every listing as CSV; paste it back with "update existing" on to mass-edit in a spreadsheet. */
export async function exportCsv(ownerId: string): Promise<string> {
  const lines = ["url,link,post,written,extra_link,social,niche,rel,turnaround_days,notes,status,verified"];
  const price = (c: number | null) => (c === null ? "" : (c / 100).toFixed(2));
  // Keyset pages: PostgREST caps a response at 1,000 rows.
  for (let after = ""; ; ) {
    let q = serviceClient().from("bl_listings").select(COLUMNS).eq("owner_id", ownerId).order("url").limit(1000);
    if (after) q = q.gt("url", after);
    const { data, error } = await q;
    fail(error);
    const rows = (data ?? []) as unknown as Listing[];
    for (const l of rows) {
      lines.push(
        [l.url, price(l.link_cents), price(l.post_cents), price(l.written_cents), price(l.extra_link_cents), price(l.social_cents),
          l.niche, l.rel, l.turnaround_days, l.notes, l.status, l.verified_at ? "yes" : "no"].map(csvCell).join(","),
      );
    }
    if (rows.length < 1000) break;
    after = rows[rows.length - 1]!.url;
  }
  return `${lines.join("\r\n")}\r\n`;
}

// ---------------------------------------------------------------- verification

type VerifyRow = { id: string; owner_id: string; url: string; domain: string; verified_at: string | null; verify_failures: number };

async function projectIds(ownerId: string): Promise<Set<string>> {
  const { data, error } = await serviceClient().from("projects").select("id").eq("owner_id", ownerId).limit(1000);
  // A failed read must not count as "no proof" against a verified site.
  if (error) throw new Error(error.message);
  return new Set(((data ?? []) as { id: string }[]).map((p) => p.id.toLowerCase()));
}

/** Check a batch, ten at a time. A verified site is only dropped after three misses in a row. */
export async function verifyRows(rows: VerifyRow[], deadline: number): Promise<{ checked: number; verified: number }> {
  const svc = serviceClient();
  const owners = new Map<string, Promise<{ token: string; projects: Set<string> }>>();
  const ownerOf = (id: string) => {
    if (!owners.has(id)) owners.set(id, Promise.all([verifyToken(id), projectIds(id)]).then(([token, projects]) => ({ token, projects })));
    return owners.get(id)!;
  };
  const queue = [...rows];
  let checked = 0;
  let verified = 0;
  await Promise.all(
    Array.from({ length: 10 }, async () => {
      for (let row = queue.shift(); row && Date.now() < deadline; row = queue.shift()) {
        const { token, projects } = await ownerOf(row.owner_id);
        const proof = await proveOwnership(row, token, projects);
        const now = new Date().toISOString();
        const failures = row.verify_failures + 1;
        const patch = proof.ok
          ? { verified_at: row.verified_at ?? now, verified_scope: proof.scope, verify_failures: 0, verify_error: null }
          : { verify_failures: failures, verify_error: proof.error, ...(row.verified_at && failures < 3 ? {} : { verified_at: null, verified_scope: null }) };
        await svc.from("bl_listings").update({ ...patch, verify_checked_at: now }).eq("id", row.id);
        checked++;
        if (proof.ok) verified++;
      }
    }),
  );
  return { checked, verified };
}

const VERIFY_COLUMNS = "id, owner_id, url, domain, verified_at, verify_failures";

/** "Check now": up to 60 unverified sites, longest-waiting first; the scheduled job does the rest. */
export async function verifyNow(ownerId: string, sel: Selection) {
  let q = filtered(serviceClient().from("bl_listings").select(VERIFY_COLUMNS).eq("owner_id", ownerId), sel).is("verified_at", null);
  if (sel.ids) q = q.in("id", sel.ids.slice(0, 60));
  const { data, error } = await q.order("verify_checked_at", { ascending: true, nullsFirst: true }).limit(60);
  fail(error);
  const result = await verifyRows((data ?? []) as VerifyRow[], Date.now() + 45_000);
  const { count } = await serviceClient().from("bl_listings").select("id", { count: "exact", head: true }).eq("owner_id", ownerId).is("verified_at", null);
  return { ...result, still_unverified: count ?? 0 };
}

/** Scheduled: new sites straight away, unverified ones every 6 hours for 30 days, verified ones monthly. */
export async function verifyDue(limit: number, deadline: number) {
  const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
  const { data, error } = await serviceClient()
    .from("bl_listings")
    .select(VERIFY_COLUMNS)
    .or(
      [
        "verify_checked_at.is.null",
        `and(verified_at.is.null,verify_checked_at.lt.${ago(6)},updated_at.gt.${ago(720)},created_at.gt.${ago(720)})`,
        `and(verified_at.not.is.null,verify_failures.gt.0,verify_checked_at.lt.${ago(24)})`,
        `and(verified_at.not.is.null,verify_checked_at.lt.${ago(720)})`,
      ].join(","),
    )
    .order("verify_checked_at", { ascending: true, nullsFirst: true })
    .limit(limit);
  if (error) throw new Error(error.message);
  return verifyRows((data ?? []) as VerifyRow[], deadline);
}

// ---------------------------------------------------------------- public market

export const SORTS = { rating: ["rating", false], price: ["from_cents", true], new: ["verified_at", false] } as const;
export type MarketQuery = { q?: unknown; offer?: unknown; rel?: unknown; max?: unknown; min_rating?: unknown; sort?: unknown; page?: unknown };

export async function searchMarket(opts: MarketQuery) {
  const page = Math.max(1, Math.min(1000, Math.trunc(Number(opts.page)) || 1));
  let q = serviceClient().from("bl_market").select(MARKET_COLUMNS, { count: "exact" });
  const text = searchable(opts.q);
  if (text) q = q.or(`url.ilike.${like(text)},niche.ilike.${like(text)}`);
  const offer = ["link", "post", "written"].includes(String(opts.offer)) ? (`${opts.offer as Placement}_cents` as const) : null;
  if (offer) q = q.not(offer, "is", null);
  if (["sponsored", "nofollow", "dofollow"].includes(String(opts.rel))) q = q.eq("rel", String(opts.rel));
  const max = Number(opts.max);
  if (max > 0) q = q.lte(offer ?? "from_cents", Math.round(max * 100));
  const min = Number(opts.min_rating);
  if (min > 0) q = q.gte("rating", min);
  const [column, ascending] = SORTS[(String(opts.sort) in SORTS ? String(opts.sort) : "rating") as keyof typeof SORTS];
  const { data, count, error } = await q
    .order(column, { ascending, nullsFirst: false })
    .order("id")
    .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1);
  if (error && error.code !== "PGRST103") fail(error);
  return { listings: (data ?? []) as unknown as MarketRow[], total: count ?? 0, page, page_size: PAGE_SIZE };
}

export async function marketByIds(ids: string[]): Promise<(MarketRow & { owner_id: string; verified_scope: "domain" | "page" })[]> {
  const { data, error } = await serviceClient().from("bl_market").select(`${MARKET_COLUMNS}, owner_id, verified_scope`).in("id", ids);
  fail(error);
  return (data ?? []) as unknown as (MarketRow & { owner_id: string; verified_scope: "domain" | "page" })[];
}
