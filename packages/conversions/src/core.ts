// Pure rules shared by the API, the browser module's server half and the tests.
// No I/O, no dependencies. Money is integer minor units with a currency; the
// database functions in 20270101180000_conversions.sql are what move balances.

/** Versioned on their own, so an old loader can meet a new config and ignore it. */
export const CONFIG_VERSION = 1;
export const ORDER_SCHEMA_VERSION = 1;

export type Mode = "off" | "observe" | "pilot" | "expand";
export type OfferKind = "upgrade" | "complement" | "referral" | "claim" | "cashback" | "retry";
export type RouteRule = { key: string; pattern: string };

/** Pages where nothing optional runs, whatever a host's rules say. */
export const EXCLUDED_PATH =
  /(^|\/)(log-?in|sign-?in|sign-?up|sign-?out|log-?out|auth|oauth|sso|register|password|reset|verify|2fa|checkout|cart|pay|payments?|billing|invoices?|wallets?|secrets?|vault|keys|tokens?|messages?|inbox|mail|chats?|dm|admin|settings|account|support|emergency|crisis|patients?|records?|medical)(\/|$|\.)/i;

export const isExcludedPath = (path: string) => EXCLUDED_PATH.test(path);

/** `*` matches within one segment, `**` matches the rest. Anything else is literal. */
export function matchPattern(pattern: string, path: string): boolean {
  const want = pattern.replace(/\/+$/, "") || "/";
  const have = path.replace(/\/+$/, "") || "/";
  const a = want.split("/"), b = have.split("/");
  for (let i = 0; i < a.length; i++) {
    if (a[i] === "**") return true;
    if (b[i] === undefined || (a[i] !== "*" && a[i] !== b[i])) return false;
    if (a[i] === "*" && b[i] === "") return false;
  }
  return a.length === b.length;
}

export function routeFor(rules: RouteRule[], path: string): string | null {
  if (isExcludedPath(path)) return null;
  return rules.find((r) => matchPattern(r.pattern, path))?.key ?? null;
}

/** FNV-1a into 0..9999: the same unit always lands in the same place. */
export function bucketOf(experiment: string, unit: string): number {
  let h = 0x811c9dc5;
  for (const ch of `${experiment}:${unit}`) {
    h ^= ch.codePointAt(0)!;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  h ^= h >>> 15; h = Math.imul(h, 0x85ebca6b) >>> 0; h ^= h >>> 13;
  return (h >>> 0) % 10_000;
}
export const armFor = (experiment: string, unit: string, controlPct: number): "control" | "treatment" =>
  bucketOf(experiment, unit) < controlPct * 100 ? "control" : "treatment";

export type OfferRow = {
  id: string; kind: OfferKind; status: string; title: string; body: string; cta: string; terms: string | null;
  sponsored: boolean; action_url: string; price_cents: number | null; hosts: string[]; routes: string[]; slot: string | null;
  rank: number; starts_at: string | null; ends_at: string | null; program_id: string | null; partner_id: string | null;
};
/** Same-task paid upgrade first, then something complementary, then a referral. */
const KIND_ORDER: Record<OfferKind, number> = { retry: 0, upgrade: 1, claim: 2, complement: 3, cashback: 4, referral: 5 };

export type Where = { host: string; route: string; slot: string | null; now?: number };
export type Blocked = { id: string; reason: string };

/** The one offer for this moment, and why each of the others was left out. */
export function selectOffer(
  offers: OfferRow[], where: Where, blocked: (o: OfferRow) => string | null = () => null,
): { offer: OfferRow | null; skipped: Blocked[] } {
  const now = where.now ?? Date.now();
  const skipped: Blocked[] = [];
  const ok = offers.filter((o) => {
    const reason =
      o.status !== "active" ? "offer_not_active"
      : !o.hosts.includes(where.host) ? "host_not_listed"
      : !o.routes.includes(where.route) ? "route_not_listed"
      : o.slot && o.slot !== where.slot ? "slot_missing"
      : o.starts_at && Date.parse(o.starts_at) > now ? "not_started"
      : o.ends_at && Date.parse(o.ends_at) <= now ? "ended"
      : blocked(o);
    if (reason) skipped.push({ id: o.id, reason });
    return !reason;
  });
  ok.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.rank - b.rank || a.id.localeCompare(b.id));
  return { offer: ok[0] ?? null, skipped };
}

/** A public id from the page is a hint: it only ever fills one URL segment. */
export const cleanEntity = (v: unknown): string | null =>
  typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(v) && !v.includes("..") ? v : null;

export function actionUrl(template: string, entity: string | null): string | null {
  if (!template.includes("{entity}")) return template;
  return entity ? template.replaceAll("{entity}", encodeURIComponent(entity)) : null;
}

export type OrderStatus = "created" | "failed" | "settled" | "refunded" | "fulfilled";
export type OrderEvent = {
  schema: 1; eventId: string; source: string; merchantId: string; orderId: string; status: OrderStatus;
  customerKey?: string; product?: string; currency?: string; eligibleNetMinor?: number; referralId?: string;
  decisionId?: string; priorOrders?: number; internal?: boolean; occurredAt?: string;
  refundId?: string; refundMinor?: number; reason?: string;
};
/** Why a payment did not go through, in words safe to store. Never provider text. */
export const FAILURE_REASONS = ["declined", "expired", "cancelled", "underpaid", "provider_error", "unknown"] as const;

const STATUSES: OrderStatus[] = ["created", "failed", "settled", "refunded", "fulfilled"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const cents = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= 100_000_000;
const text = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max;

/** Strict: a bad money field is an error, never a guess. Unknown fields are dropped. */
export function parseOrderEvent(raw: unknown): { ok: true; event: OrderEvent } | { ok: false; error: string } {
  const bad = (error: string) => ({ ok: false as const, error });
  if (!raw || typeof raw !== "object") return bad("body must be an object");
  const r = raw as Record<string, unknown>;
  if (r.schema !== ORDER_SCHEMA_VERSION) return bad("schema must be 1");
  for (const k of ["eventId", "source", "merchantId", "orderId"]) if (!text(r[k], 200)) return bad(`${k} is required`);
  if (!STATUSES.includes(r.status as OrderStatus)) return bad("unknown status");
  const status = r.status as OrderStatus;
  for (const [k, max] of [["customerKey", 200], ["product", 80], ["referralId", 80]] as const)
    if (r[k] !== undefined && !text(r[k], max)) return bad(`${k} is not valid`);
  if (r.currency !== undefined && !/^[A-Z]{3}$/.test(String(r.currency))) return bad("currency must be a 3-letter code");
  if (r.eligibleNetMinor !== undefined && !cents(r.eligibleNetMinor)) return bad("eligibleNetMinor must be whole minor units");
  if (r.priorOrders !== undefined && !cents(r.priorOrders)) return bad("priorOrders must be a whole number");
  if (r.internal !== undefined && typeof r.internal !== "boolean") return bad("internal must be true or false");
  if (r.decisionId !== undefined && !UUID.test(String(r.decisionId))) return bad("decisionId is not valid");
  if (r.occurredAt !== undefined && (!text(r.occurredAt, 40) || Number.isNaN(Date.parse(r.occurredAt)))) return bad("occurredAt is not a date");
  if (status === "settled" && (r.eligibleNetMinor === undefined || r.currency === undefined || r.product === undefined))
    return bad("a settled order needs eligibleNetMinor, currency and product");
  if (status === "refunded" && (!text(r.refundId, 200) || !cents(r.refundMinor) || r.refundMinor === 0))
    return bad("a refund needs refundId and refundMinor");
  const e: OrderEvent = { schema: 1, eventId: r.eventId as string, source: r.source as string, merchantId: r.merchantId as string, orderId: r.orderId as string, status };
  for (const k of ["customerKey", "product", "currency", "eligibleNetMinor", "referralId", "decisionId", "priorOrders", "internal", "occurredAt"] as const)
    if (r[k] !== undefined) (e as Record<string, unknown>)[k] = r[k];
  if (status === "refunded") { e.refundId = r.refundId as string; e.refundMinor = r.refundMinor as number; }
  if (status === "failed") e.reason = (FAILURE_REASONS as readonly string[]).includes(r.reason as string) ? (r.reason as string) : "unknown";
  return { ok: true, event: e };
}

export const usd = (minor: number) => `$${(minor / 100).toFixed(minor % 100 === 0 ? 0 : 2)}`;

/** Share copy always says there is something in it for the person sharing. */
export const shareCopy = (label: string, url: string, rewardCents: number) =>
  `${label}: ${url}\n(Referral link: I get ${usd(rewardCents)} in ad credit if you buy.)`;

/** Contribution for one arm of a test, per 1,000 eligible active sessions. */
export type ArmMoney = {
  sessions: number; netSalesCents: number; commissionsCents: number; paymentFeesCents: number;
  fulfilmentCents: number; cashbackCents: number; promoCostCents: number;
};
export function contributionPer1000(a: ArmMoney): number | null {
  if (!(a.sessions > 0)) return null;
  return (1000 * (a.netSalesCents + a.commissionsCents - a.paymentFeesCents - a.fulfilmentCents - a.cashbackCents - a.promoCostCents)) / a.sessions;
}

/** Difference in conversion rate with a 95% interval, and whether it is enough to say anything. */
export function compareArms(t: { n: number; x: number }, c: { n: number; x: number }, samplePerArm: number | null) {
  if (!t.n || !c.n) return { diff: null, low: null, high: null, verdict: "not enough data" as const };
  const pt = t.x / t.n, pc = c.x / c.n, diff = pt - pc;
  const half = 1.96 * Math.sqrt((pt * (1 - pt)) / t.n + (pc * (1 - pc)) / c.n);
  const planned = samplePerArm !== null && samplePerArm > 0;
  const enough = planned && t.n >= samplePerArm && c.n >= samplePerArm && t.x + c.x >= 20;
  const verdict = !enough ? "not enough data" : diff - half > 0 ? "treatment ahead" : diff + half < 0 ? "control ahead" : "no clear difference";
  return { diff, low: diff - half, high: diff + half, verdict };
}
