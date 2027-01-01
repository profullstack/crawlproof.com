// What a page may show, decided on the server. The browser only ever receives
// plain text and a link; it never receives rules for another host.
import { serviceClient } from "@/lib/supabase/service";
import { actionUrl, armFor, cleanEntity, selectOffer, type Mode, type OfferRow, type RouteRule } from "@/packages/conversions/src/core";

export type HostRow = { host: string; project_id: string; mode: Mode; cohort: string | null; routes: RouteRule[]; sensitive: boolean };
export type Snapshot = {
  hosts: HostRow[]; offers: (OfferRow & { daily_cap: number | null })[];
  experiments: { id: string; offer_id: string; control_pct: number }[];
  paused: string[]; open_programs: string[]; active_partners: string[]; views_today: Record<string, number>;
};
const EMPTY: Snapshot = { hosts: [], offers: [], experiments: [], paused: [], open_programs: [], active_partners: [], views_today: {} };

/** Well inside the five minutes a pause is allowed to take to reach a browser. */
const TTL_MS = 30_000;
let held: { at: number; value: Promise<Snapshot> } | null = null;
export const resetSnapshot = () => { held = null; };

export function snapshot(now = Date.now()): Promise<Snapshot> {
  if (held && now - held.at < TTL_MS) return held.value;
  const value = (async () => {
    const { data, error } = await serviceClient().rpc("cv_snapshot");
    // No answer means nothing is shown. It is asked again in 30 seconds.
    if (error) { console.error("[conversions] snapshot", error.message); return EMPTY; }
    return { ...EMPTY, ...(data as Partial<Snapshot>) };
  })().catch(() => EMPTY);
  held = { at: now, value };
  return value;
}

export type ProjectFlags = { conversions_enabled?: boolean | null; tracker_enabled?: boolean | null } | null;

/** The Origin header names the host; the page cannot choose it. */
export function originHost(origin: string | null): string | null {
  try {
    const u = new URL(origin ?? "");
    return u.protocol === "https:" ? u.hostname.toLowerCase() : null;
  } catch { return null; }
}

export type HostVerdict = { ok: true; host: HostRow } | { ok: false; reason: string };
export function hostVerdict(s: Snapshot, site: string, host: string | null, project: ProjectFlags): HostVerdict {
  const no = (reason: string): HostVerdict => ({ ok: false, reason });
  if (s.paused.includes("global:*")) return no("paused");
  if (!project || project.tracker_enabled !== true) return no("tracker_off");
  if (project.conversions_enabled === false) return no("turned_off");
  if (!host) return no("no_origin");
  const row = s.hosts.find((h) => h.host === host && h.project_id === site);
  if (!row) return no("host_not_enrolled");
  if (row.mode === "off") return no("host_off");
  if (row.sensitive) return no("sensitive_host");
  if (s.paused.includes(`host:${host}`)) return no("host_paused");
  return { ok: true, host: row };
}

export type Decided = {
  outcome: "eligible" | "suppressed"; reason: string | null; offer: OfferRow | null; experiment: string | null;
  variant: "none" | "treatment" | "control"; show: boolean; url: string | null; skipped: { id: string; reason: string }[];
};

export function decide(s: Snapshot, host: HostRow, i: { route: string; slot: string | null; entity: string | null; visitor: string; dismissed: string[] }): Decided {
  const entity = cleanEntity(i.entity);
  const { offer, skipped } = selectOffer(s.offers, { host: host.host, route: i.route, slot: i.slot }, (o) => {
    const cap = (o as Snapshot["offers"][number]).daily_cap;
    return s.paused.includes(`offer:${o.id}`) ? "offer_paused"
      : i.dismissed.includes(o.id) ? "dismissed"
      : o.program_id && (!s.open_programs.includes(o.program_id) || s.paused.includes(`program:${o.program_id}`)) ? "program_not_funded"
      : (o.partner_id || o.kind === "cashback") && (!o.partner_id || !s.active_partners.includes(o.partner_id) || s.paused.includes(`partner:${o.partner_id}`)) ? "partner_not_approved"
      : cap !== null && cap !== undefined && (s.views_today[o.id] ?? 0) >= cap ? "daily_cap"
      : !actionUrl(o.action_url, entity) ? "entity_missing"
      : null;
  });
  if (!offer) return { outcome: "suppressed", reason: skipped.find((x) => !/_not_listed$/.test(x.reason))?.reason ?? "no_offer", offer: null, experiment: null, variant: "none", show: false, url: null, skipped };
  const url = actionUrl(offer.action_url, entity);
  // Observe counts who would have been eligible and shows nobody anything, so it
  // has no arms: a baseline must not look like a treatment that did nothing.
  if (host.mode === "observe") return { outcome: "eligible", reason: "observe", offer, experiment: null, variant: "none", show: false, url, skipped };
  const x = s.experiments.find((e) => e.offer_id === offer.id);
  const variant = x ? armFor(x.id, i.visitor, x.control_pct) : "treatment";
  return { outcome: "eligible", reason: null, offer, experiment: x?.id ?? null, variant, show: variant === "treatment", url, skipped };
}
