// Server-side bot hits: requests a site's gateway refused (402) and so never
// ran the beacon. Without this a refused swarm is invisible to CrawlProof,
// and the slice of it that slipped through before the refusal started reads
// as human. The gateway batches counts per bucket and path and posts them.

export const BOT_HIT_BUCKET = /^bot:[a-z0-9_]{1,40}$/;

/**
 * The x402 paid-path funnel a gateway reports alongside its bot counts.
 *
 *   offer            a 402 with a payment offer went out
 *   attempt          a request arrived carrying a payment proof
 *   settled          a proof was verified and settled (a sale)
 *   first_read       the first request a newly bought pass made that was served
 *   unpaid_delivery  pass-gated content served 200 with no pass, session or key
 *                    (a leak: the target is 0)
 *
 * These are not visits, so they never touch tracker_daily_stats (where any
 * non-`bot:` bucket would count as a person). They land in
 * tracker_event_daily_stats as events named after the bucket, kind 'bot'.
 */
export const X402_EVENTS = ["offer", "attempt", "settled", "first_read", "unpaid_delivery"] as const;
export type X402Event = (typeof X402_EVENTS)[number];
export const X402_BUCKET = new RegExp(`^x402:(${X402_EVENTS.join("|")})$`);

export const isX402Bucket = (bucket: string): boolean => X402_BUCKET.test(bucket);
export const MAX_PER_ROW = 1_000_000;
export const MAX_ROWS = 200;
/** The most hits one unauthenticated call may add: a minute of a big swarm. */
export const ANON_MAX_TOTAL = 20_000;

export type BotHit = { bucket: string; path: string; count: number };

/** Validate and normalise a posted batch. Null with a reason when it is not one. */
export function parseBotHits(body: unknown): { ok: true; site: string | null; hits: BotHit[] } | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "Expected a JSON object." };
  const b = body as { site?: unknown; hits?: unknown };
  if (!Array.isArray(b.hits) || !b.hits.length) return { ok: false, error: "hits must be a non-empty array." };
  if (b.hits.length > MAX_ROWS) return { ok: false, error: `At most ${MAX_ROWS} rows per call.` };
  const merged = new Map<string, BotHit>();
  for (const raw of b.hits) {
    const h = raw as { bucket?: unknown; path?: unknown; count?: unknown };
    const bucket = typeof h.bucket === "string" ? h.bucket : "";
    if (!BOT_HIT_BUCKET.test(bucket) && !X402_BUCKET.test(bucket)) {
      return { ok: false, error: `Bucket must match ${BOT_HIT_BUCKET} or ${X402_BUCKET}: ${String(h.bucket)}` };
    }
    const count = Number(h.count);
    if (!Number.isInteger(count) || count < 1 || count > MAX_PER_ROW) return { ok: false, error: `count must be an integer 1-${MAX_PER_ROW}.` };
    let path = typeof h.path === "string" && h.path.startsWith("/") ? h.path.split("?")[0]!.slice(0, 512) : "/";
    if (!path) path = "/";
    const key = `${bucket}\u0000${path}`;
    const prev = merged.get(key);
    merged.set(key, { bucket, path, count: Math.min(MAX_PER_ROW, (prev?.count ?? 0) + count) });
  }
  const site = typeof b.site === "string" && b.site.trim() ? b.site.trim() : null;
  return { ok: true, site, hits: [...merged.values()] };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The bare hostname a site string names, lowercased, without www. */
export function siteHost(site: string): string | null {
  try {
    const u = new URL(site.includes("://") ? site : `https://${site}`);
    return u.hostname.toLowerCase().replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

type Sb = { from: (t: string) => any };

/**
 * A tracker-enabled project by id or hostname, for unauthenticated calls.
 * Several projects can share a hostname (an empty duplicate shadowing the
 * real one has happened), so the one with an organization and the oldest
 * creation wins.
 */
export async function resolveTrackedSite(sb: Sb, site: string): Promise<string | null> {
  if (UUID.test(site)) {
    const { data } = await sb.from("projects").select("id, tracker_enabled").eq("id", site).maybeSingle();
    return data?.tracker_enabled ? (data.id as string) : null;
  }
  const host = siteHost(site);
  if (!host) return null;
  const { data } = await sb
    .from("projects")
    .select("id, url, organization_id, created_at, tracker_enabled")
    .eq("tracker_enabled", true)
    .or(`url.ilike.%//${host}%,url.ilike.%//www.${host}%`)
    .order("created_at", { ascending: true })
    .limit(20);
  const rows = ((data ?? []) as { id: string; url: string | null; organization_id: string | null }[]).filter(
    (p) => siteHost(p.url ?? "") === host,
  );
  const pick = rows.find((p) => p.organization_id) ?? rows[0];
  return pick?.id ?? null;
}
