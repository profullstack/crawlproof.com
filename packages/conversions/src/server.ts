// Server only: how a merchant site (PWAmart, r4ck...) talks to CrawlProof, and how
// a listing owner proves a site or feed is theirs. Never import from a browser file.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { OrderEvent } from "./core";

export const SIGNATURE_HEADER = "x-conversions-signature";
export const MERCHANT_HEADER = "x-conversions-merchant";

/** One inbox, one customer: case, +tags and Gmail dots do not make a new person. */
export function normalizeInbox(email: string): string {
  const [local = "", domain = ""] = email.trim().toLowerCase().split("@");
  const host = domain === "googlemail.com" ? "gmail.com" : domain;
  const base = local.split("+")[0];
  return `${host === "gmail.com" ? base.replace(/\./g, "") : base}@${host}`;
}
/** What a merchant sends instead of an address. CrawlProof keys it again before storing. */
export const customerKey = (email: string) => createHash("sha256").update(normalizeInbox(email)).digest("hex");

const mac = (secret: string, t: string, merchant: string, body: string) =>
  createHmac("sha256", secret).update(`${t}.${merchant}.${body}`).digest("hex");

export function signRequest(secret: string, merchant: string, body: string, now = Date.now()): string {
  const t = String(Math.floor(now / 1000));
  return `t=${t},v1=${mac(secret, t, merchant, body)}`;
}
export function verifyRequest(secret: string, merchant: string, body: string, header: string | null, now = Date.now(), toleranceS = 300): boolean {
  const p = Object.fromEntries((header ?? "").split(",").map((kv) => kv.trim().split("=", 2)));
  if (!/^\d{1,12}$/.test(p.t ?? "") || !/^[0-9a-f]{64}$/.test(p.v1 ?? "")) return false;
  if (Math.abs(now / 1000 - Number(p.t)) > toleranceS) return false;
  return timingSafeEqual(Buffer.from(mac(secret, p.t, merchant, body), "hex"), Buffer.from(p.v1, "hex"));
}

export type Bound = { referralId: string | null; status: string; reason: string | null };
export type Exchanged = { referralId: string | null; reason: string; expiresAt: string | null };

/** Every call times out fast and throws; a caller must let the sale go on without it. */
export function createMerchantClient(o: { merchantId: string; secret: string; baseUrl?: string; fetch?: typeof fetch; timeoutMs?: number }) {
  const base = (o.baseUrl ?? "https://crawlproof.com").replace(/\/+$/, "");
  async function post<T>(path: string, payload: unknown): Promise<T> {
    const body = JSON.stringify(payload);
    const res = await (o.fetch ?? fetch)(base + path, {
      method: "POST",
      headers: { "content-type": "application/json", [MERCHANT_HEADER]: o.merchantId, [SIGNATURE_HEADER]: signRequest(o.secret, o.merchantId, body) },
      body, signal: AbortSignal.timeout(o.timeoutMs ?? 5000),
    });
    if (!res.ok) throw new Error(`conversions ${path} answered ${res.status}`);
    return (await res.json()) as T;
  }
  return {
    exchange: (token: string) => post<Exchanged>("/api/conversions/exchange", { token }),
    fromCode: (code: string) => post<Exchanged>("/api/conversions/exchange", { code }),
    bind: (i: { referralId: string; email: string; priorOrders: number | null; internal?: boolean }) =>
      post<Bound>("/api/conversions/bind", { referralId: i.referralId, customerKey: customerKey(i.email), priorOrders: i.priorOrders, internal: i.internal ?? false }),
    order: (e: Omit<OrderEvent, "schema" | "merchantId">) => post<{ ok: true; result: string }>("/api/conversions/orders", { schema: 1, merchantId: o.merchantId, ...e }),
  };
}

// ── claim proofs ────────────────────────────────────────────────────────────
// A challenge is shown once, stored as a hash, works once and expires. Where it is
// published (DNS TXT, a well-known file, a feed item) is what proves control.

export const CLAIM_PREFIX = "profullstack-claim=";
export const CLAIM_TTL_MS = 24 * 3600_000;
export function newClaimChallenge(now = Date.now()) {
  const token = randomBytes(24).toString("base64url");
  return { token, hash: claimHash(token), expiresAt: new Date(now + CLAIM_TTL_MS).toISOString(), publish: CLAIM_PREFIX + token };
}
export const claimHash = (token: string) => createHash("sha256").update(token).digest("hex");

export type ClaimState = { hash: string; expiresAt: string; usedAt: string | null };
/** `found` is whatever text the proof location returned (TXT records, file, feed). */
export function checkClaimProof(found: string[], claim: ClaimState, now = Date.now()): "ok" | "used" | "expired" | "missing" {
  if (claim.usedAt) return "used";
  if (Date.parse(claim.expiresAt) <= now) return "expired";
  for (const t of found)
    for (const m of t.matchAll(/profullstack-claim=([A-Za-z0-9_-]{32})(?![A-Za-z0-9_-])/g))
      if (timingSafeEqual(Buffer.from(claimHash(m[1]), "hex"), Buffer.from(claim.hash, "hex"))) return "ok";
  return "missing";
}
export type { OrderEvent } from "./core";
