// Shared plumbing for the Conversions routes.
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { serviceClient } from "@/lib/supabase/service";
import { createClient } from "@/lib/supabase/server";
import { authenticateBearer } from "@/lib/sp/apiAuth";
import { env } from "@/lib/env";
import { TtlCache } from "@/lib/tracker/ingest-guard";
import { categorize } from "@/lib/tracker/categorize";
import { clientIpFromHeaders } from "@/lib/tracker/geo";
import { MERCHANT_HEADER, SIGNATURE_HEADER, verifyRequest } from "@/packages/conversions/src/server";
import { conversionsSecret, merchantKey } from "@/lib/conversions/keys";
import type { ProjectFlags } from "@/lib/conversions/config";

export const NO_STORE = { "cache-control": "no-store" } as const;

/** Public, cookie-less calls from any site that carries the tag. */
export const cors = (req: Request): Record<string, string> => ({
  "access-control-allow-origin": req.headers.get("origin") ?? "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type",
  "access-control-max-age": "86400",
  vary: "Origin",
});
export const preflight = (req: Request) => new NextResponse(null, { status: 204, headers: cors(req) });
export const nothing = (req: Request) => new NextResponse(null, { status: 204, headers: { ...cors(req), ...NO_STORE } });
export const fail = (status: number, error: string, headers: Record<string, string> = {}) => NextResponse.json({ error }, { status, headers: { ...NO_STORE, ...headers } });

/** Reads at most `max` bytes of body; null when it is bigger or unreadable. */
export async function readBody(req: Request, max = 16_384): Promise<string | null> {
  if (Number(req.headers.get("content-length") ?? 0) > max) return null;
  const text = await req.text().catch(() => null);
  return text !== null && Buffer.byteLength(text) <= max ? text : null;
}
export function parseJson(text: string | null): unknown {
  try { return text === null ? undefined : JSON.parse(text); } catch { return undefined; }
}

const projects = new TtlCache<ProjectFlags>(30_000, 5_000);
export async function projectFlags(site: string): Promise<ProjectFlags> {
  const hit = projects.get(site);
  if (hit !== undefined) return hit;
  const { data, error } = await serviceClient().from("projects").select("conversions_enabled, tracker_enabled").eq("id", site).maybeSingle();
  if (error) return null;
  projects.set(site, (data as ProjectFlags) ?? null);
  return (data as ProjectFlags) ?? null;
}
/** After a switch is flipped: this process asks again at once, the others within 30 seconds. */
export const forgetProject = (site: string) => projects.delete(site);
export const siteId = z.guid();

/** The tracker's own bot rule. Crawlers are never eligible and never counted. */
export const isBot = (req: Request) =>
  categorize({ referrer: null, userAgent: req.headers.get("user-agent"), url: null }).bucket.startsWith("bot:");

// A small per-address limit for the public endpoints: enough for a shared office,
// too little for a script. In memory on purpose; the database has the real caps.
const hits = new Map<string, { n: number; until: number }>();
export function tooMany(req: Request, name: string, max: number, windowMs = 60_000, now = Date.now()): boolean {
  const key = `${name}:${clientIpFromHeaders(req.headers) ?? "?"}`;
  const h = hits.get(key);
  if (!h || h.until <= now) {
    if (hits.size > 20_000) for (const [k, v] of hits) if (v.until <= now) hits.delete(k);
    if (hits.size > 20_000) hits.clear();
    hits.set(key, { n: 1, until: now + windowMs });
    return false;
  }
  return ++h.n > max;
}

export type Merchant = { id: string; sandbox: boolean; project_id: string | null; program_id: string | null };

/** A signed call from a merchant's server. Returns the raw body that was signed. */
export async function merchantRequest(req: NextRequest): Promise<{ ok: true; merchant: Merchant; body: unknown } | { ok: false; res: NextResponse }> {
  const no = (status: number, error: string) => ({ ok: false as const, res: fail(status, error) });
  if (!conversionsSecret()) return no(503, "conversions are not configured");
  const raw = await readBody(req);
  if (raw === null) return no(413, "body too large");
  const id = req.headers.get(MERCHANT_HEADER) ?? "";
  if (!/^[a-z0-9_-]{1,60}$/.test(id)) return no(401, "unknown merchant");
  const { data, error } = await serviceClient().from("cv_merchants").select("id, sandbox, project_id, program_id, active, key_version").eq("id", id).maybeSingle();
  if (error) return no(503, "try again");
  // Same answer for a wrong name and a wrong signature.
  if (!data || !data.active || !verifyRequest(merchantKey(id, data.key_version as number), id, raw, req.headers.get(SIGNATURE_HEADER)))
    return no(401, "bad signature");
  const body = parseJson(raw);
  if (body === undefined) return no(400, "body must be JSON");
  return { ok: true, merchant: data as unknown as Merchant, body };
}

/** A signed-in person (cookie, same origin only) or a crp_ token. */
export async function signedIn(req: NextRequest): Promise<{ ok: true; userId: string; email: string | null } | { ok: false; res: NextResponse }> {
  if (req.headers.get("authorization")) {
    const a = await authenticateBearer(req);
    if (!a.ok) return { ok: false, res: fail(a.status, a.error) };
    const { data } = await serviceClient().auth.admin.getUserById(a.userId);
    return { ok: true, userId: a.userId, email: data?.user?.email_confirmed_at ? data.user.email ?? null : null };
  }
  if (req.method !== "GET" && req.headers.get("origin") !== new URL(env.siteUrl).origin) return { ok: false, res: fail(403, "cross-site request refused") };
  const { data } = await (await createClient()).auth.getUser();
  if (!data.user) return { ok: false, res: fail(401, "sign in first") };
  return { ok: true, userId: data.user.id, email: data.user.email_confirmed_at ? data.user.email ?? null : null };
}
