// Affiliate cashback. A click id is made here and rides to the merchant as its
// sub-id; only a signed postback or a reconciled settlement row can move a claim.
import { randomBytes } from "node:crypto";
import { serviceClient } from "@/lib/supabase/service";

export type Partner = {
  id: string; status: string; sandbox: boolean; destination_hosts: string[]; channels: string[]; countries: string[]; plans: string[];
  sub_id_param: string; rebate_cents: number; disclosure: string | null; starts_at: string | null; ends_at: string | null;
};
export type ClickInput = { url: string; channel: string; country: string | null; plan: string | null };

/** Why this link cannot carry cashback, or the tracked URL. Pure, so it is testable. */
export function trackedUrl(p: Partner, i: ClickInput, clickId: string, now = Date.now()): { ok: true; url: string } | { ok: false; reason: string } {
  const no = (reason: string) => ({ ok: false as const, reason });
  let u: URL;
  try { u = new URL(i.url); } catch { return no("bad_url"); }
  if (u.protocol !== "https:" || u.username || u.password || u.port || !p.destination_hosts.includes(u.hostname.toLowerCase())) return no("destination_not_approved");
  if (p.status !== "active") return no("partner_inactive");
  if ((p.starts_at && Date.parse(p.starts_at) > now) || (p.ends_at && Date.parse(p.ends_at) <= now)) return no("outside_dates");
  if (p.channels.length && !p.channels.includes(i.channel)) return no("channel_not_permitted");
  if (p.countries.length && (!i.country || !p.countries.includes(i.country))) return no("country_not_eligible");
  if (p.plans.length && (!i.plan || !p.plans.includes(i.plan))) return no("plan_not_eligible");
  u.searchParams.set(p.sub_id_param, clickId);
  return { ok: true, url: u.href };
}

export async function startClick(userId: string, partnerId: string, i: ClickInput) {
  const db = serviceClient();
  const { data } = await db.from("cv_partners").select("*").eq("id", partnerId).maybeSingle();
  if (!data) return { ok: false as const, reason: "unknown_partner" };
  const p = data as Partner;
  const { data: stop } = await db.from("cv_controls").select("scope, key").eq("paused", true);
  if (stop?.some((c) => (c.scope === "global" && c.key === "*") || (c.scope === "partner" && c.key === p.id))) return { ok: false as const, reason: "paused" };
  const id = `cb${randomBytes(15).toString("hex")}`;
  const t = trackedUrl(p, i, id);
  if (!t.ok) return t;
  // The rebate shown is the rebate recorded, whatever the partner row says later.
  const { error } = await db.from("cv_aff_clicks").insert({ id, partner_id: p.id, user_id: userId, plan: i.plan, rebate_cents: p.rebate_cents, expires_at: new Date(Date.now() + 90 * 86400_000).toISOString() });
  if (error) return { ok: false as const, reason: "try_again" };
  return { ok: true as const, url: t.url, clickId: id, rebateCents: p.rebate_cents, disclosure: p.disclosure };
}

const STATUS = ["reported", "approved", "commission_received", "rejected", "expired", "disputed", "reversed"];
export type PartnerEvent = { eventId: string; externalId: string; status: string; clickId?: string; currency?: string; commissionMinor?: number; plan?: string };
export function parsePartnerEvent(raw: unknown): { ok: true; event: PartnerEvent } | { ok: false; error: string } {
  const r = (raw ?? {}) as Record<string, unknown>;
  const str = (v: unknown, max = 200) => typeof v === "string" && v.length > 0 && v.length <= max;
  if (!str(r.eventId) || !str(r.externalId)) return { ok: false, error: "eventId and externalId are required" };
  if (!STATUS.includes(r.status as string)) return { ok: false, error: "unknown status" };
  if (r.commissionMinor !== undefined && (!Number.isSafeInteger(r.commissionMinor) || (r.commissionMinor as number) < 0)) return { ok: false, error: "commissionMinor must be whole minor units" };
  if (r.status === "commission_received" && r.commissionMinor === undefined) return { ok: false, error: "commission_received needs commissionMinor" };
  const e: PartnerEvent = { eventId: r.eventId as string, externalId: r.externalId as string, status: r.status as string };
  if (str(r.clickId)) e.clickId = r.clickId as string;
  if (str(r.currency, 3)) e.currency = r.currency as string;
  if (str(r.plan, 80)) e.plan = r.plan as string;
  if (r.commissionMinor !== undefined) e.commissionMinor = r.commissionMinor as number;
  return { ok: true, event: e };
}
export async function takePartnerEvent(partnerId: string, e: PartnerEvent): Promise<string> {
  const { eventId, ...payload } = e;
  const { data, error } = await serviceClient().rpc("cv_aff_event", { p_partner: partnerId, p_event_id: eventId, p_payload: payload });
  if (error) throw new Error(error.message);
  return data as string;
}
