// The Domain Rating refresher, run by pg_cron through /api/cron/rating-refresh.
// One tick does three things, in this order, inside a time budget:
//   1. renew advanced domains whose 30 days ran out (1 credit each), or step
//      them down when the account has no credits. Nothing is ever owed.
//   2. re-measure tracked domains that are a day stale, and email the people
//      tracking a domain whose rating moved.
//   3. send weekly recaps that are due.

import type { SupabaseClient } from "@supabase/supabase-js";
import { consumeCredit } from "@/lib/rateLimit";
import { sendRatingEmail, type RatingEmailRow } from "@/lib/email";
import { env } from "@/lib/env";
import {
  RATING_ADVANCED_CREDITS,
  RATING_FREE_DOMAINS,
  RATING_GITHUB_STALE_MS,
  RATING_STALE_MS,
  deltaOver,
  fmtDelta,
  goalProgress,
  headline,
  milestoneCrossed,
  periodEnd,
  sourceLabel,
  type Snapshot,
} from "./core";
import { measureDomain, type DomainRow, type TrackRow } from "./store";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Svc = SupabaseClient<any>;

/** Tranco asks for at most one lookup a second. */
const PACE_MS = 1100;
const DASHBOARD = () => `${env.siteUrl}/dashboard/rating`;

export type Change = { ownerId: string; row: RatingEmailRow; ahrefs: boolean };

/**
 * Decide what one tracker should hear about a fresh measurement. Pure, so the
 * rules are testable: the first reading and a change of source only set the
 * baseline; after that any move of a whole point is news.
 */
export function changeFor(
  t: Pick<TrackRow, "domain" | "tier" | "goal" | "notify" | "last_notified" | "last_notified_source">,
  d: Pick<DomainRow, "dr" | "open_score" | "tranco_rank">,
): { baseline: { last_notified: number; last_notified_source: string } | null; row: RatingEmailRow | null } {
  const h = headline(d);
  if (!h) return { baseline: null, row: null };
  const baseline = { last_notified: h.value, last_notified_source: h.source };
  const prev = t.last_notified === null || t.last_notified === undefined ? null : Number(t.last_notified);
  if (prev === null || t.last_notified_source !== h.source) return { baseline, row: null };
  if (Math.abs(h.value - prev) < 1) return { baseline: null, row: null };
  if (!t.notify) return { baseline, row: null };
  const notes: string[] = [];
  if (t.tier === "advanced") {
    const m = milestoneCrossed(prev, h.value);
    if (m) notes.push(`Milestone: you passed ${m}.`);
  }
  if (t.goal && prev < t.goal && h.value >= t.goal) notes.push(`Goal reached: ${t.goal}.`);
  return {
    baseline,
    row: { domain: t.domain, label: sourceLabel(h.source), value: h.value, from: prev, trancoRank: d.tranco_rank, note: notes.join(" ") || undefined },
  };
}

async function emailsFor(svc: Svc, ownerIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!ownerIds.length) return out;
  const { data } = await svc.from("profiles").select("id, email").in("id", ownerIds);
  for (const p of (data ?? []) as Array<{ id: string; email: string | null }>) if (p.email) out.set(p.id, p.email);
  return out;
}

/** Step 1. Returns a notice per owner whose domain stopped being advanced. */
async function renewAdvanced(svc: Svc): Promise<{ renewed: number; lapsed: number; notices: Map<string, string[]> }> {
  const notices = new Map<string, string[]>();
  const { data } = await svc
    .from("rating_tracks")
    .select("id, owner_id, domain")
    .eq("tier", "advanced")
    .eq("active", true)
    .lt("paid_until", new Date().toISOString())
    .order("paid_until", { ascending: true })
    .limit(200);
  let renewed = 0;
  let lapsed = 0;
  for (const t of (data ?? []) as Array<{ id: string; owner_id: string; domain: string }>) {
    const paid = await consumeCredit(t.owner_id, RATING_ADVANCED_CREDITS);
    if (paid.ok) {
      await svc.from("rating_tracks").update({ paid_until: periodEnd() }).eq("id", t.id);
      renewed++;
      continue;
    }
    lapsed++;
    const { count } = await svc
      .from("rating_tracks")
      .select("id", { count: "exact", head: true })
      .eq("owner_id", t.owner_id)
      .eq("tier", "basic")
      .eq("active", true);
    const freeSlot = (count ?? 0) < RATING_FREE_DOMAINS;
    await svc
      .from("rating_tracks")
      .update(freeSlot ? { tier: "basic", listed: false } : { active: false, listed: false, paused_reason: "out_of_credits" })
      .eq("id", t.id);
    const list = notices.get(t.owner_id) ?? [];
    list.push(
      freeSlot
        ? `${t.domain}: advanced tracking ended (no credits left). It moved to a free slot and is still tracked daily.`
        : `${t.domain}: tracking paused. Advanced tracking ended (no credits left) and all ${RATING_FREE_DOMAINS} free slots are in use.`,
    );
    notices.set(t.owner_id, list);
  }
  return { renewed, lapsed, notices };
}

/** Step 2 for one domain: measure, then work out who to tell. */
async function refreshDomain(svc: Svc, domain: string, githubCheckedAt: string | null): Promise<Change[]> {
  const github = !githubCheckedAt || Date.now() - Date.parse(githubCheckedAt) > RATING_GITHUB_STALE_MS;
  const { row } = await measureDomain(domain, { force: true, github });
  const { data } = await svc
    .from("rating_tracks")
    .select("id, owner_id, domain, tier, goal, notify, last_notified, last_notified_source")
    .eq("domain", domain)
    .eq("active", true);
  const changes: Change[] = [];
  for (const t of (data ?? []) as Array<TrackRow>) {
    const c = changeFor(t, row);
    if (c.baseline) await svc.from("rating_tracks").update(c.baseline).eq("id", t.id);
    if (c.row) changes.push({ ownerId: t.owner_id, row: c.row, ahrefs: c.baseline?.last_notified_source === "ahrefs" });
  }
  return changes;
}

/** Step 3. Owners with active tracks whose last recap is a week old (or who have tracked for a week with none). */
async function sendRecaps(svc: Svc, max: number): Promise<number> {
  const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const { data: tracks } = await svc
    .from("rating_tracks")
    .select("owner_id, domain, goal, created_at")
    .eq("active", true)
    .lt("created_at", weekAgo)
    .limit(5000);
  const byOwner = new Map<string, Array<{ domain: string; goal: number | null }>>();
  for (const t of (tracks ?? []) as Array<{ owner_id: string; domain: string; goal: number | null }>) {
    const list = byOwner.get(t.owner_id) ?? [];
    list.push({ domain: t.domain, goal: t.goal });
    byOwner.set(t.owner_id, list);
  }
  if (!byOwner.size) return 0;
  const owners = [...byOwner.keys()];
  const { data: prefs } = await svc.from("rating_prefs").select("owner_id, weekly_recap, last_recap_at").in("owner_id", owners);
  const prefBy = new Map(((prefs ?? []) as Array<{ owner_id: string; weekly_recap: boolean; last_recap_at: string | null }>).map((p) => [p.owner_id, p]));
  const due = owners.filter((o) => {
    const p = prefBy.get(o);
    if (p && !p.weekly_recap) return false;
    return !p?.last_recap_at || p.last_recap_at < weekAgo;
  });
  const batch = due.slice(0, max);
  const emails = await emailsFor(svc, batch);
  let sent = 0;
  for (const owner of batch) {
    // Stamp first: a failed send must not retry every fifteen minutes.
    await svc.from("rating_prefs").upsert({ owner_id: owner, last_recap_at: new Date().toISOString() }, { onConflict: "owner_id", ignoreDuplicates: false });
    const to = emails.get(owner);
    if (!to) continue;
    const mine = byOwner.get(owner)!;
    const domains = mine.map((m) => m.domain);
    const [{ data: rows }, { data: snaps }] = await Promise.all([
      svc.from("rating_domains").select("domain, dr, open_score, tranco_rank").in("domain", domains),
      svc
        .from("rating_snapshots")
        .select("domain, day, dr, open_score, tranco_rank")
        .in("domain", domains)
        .gte("day", new Date(Date.now() - 8 * 86_400_000).toISOString().slice(0, 10))
        .order("day", { ascending: true }),
    ]);
    const hist = new Map<string, Snapshot[]>();
    for (const s of (snaps ?? []) as Array<Snapshot & { domain: string }>) hist.set(s.domain, [...(hist.get(s.domain) ?? []), s]);
    const rowBy = new Map(((rows ?? []) as DomainRow[]).map((r) => [r.domain, r]));
    let ahrefs = false;
    const out: RatingEmailRow[] = mine.map((m) => {
      const d = rowBy.get(m.domain);
      const h = headline(d);
      if (h?.source === "ahrefs") ahrefs = true;
      const progress = goalProgress(h?.value ?? null, m.goal);
      return {
        domain: m.domain,
        label: h ? sourceLabel(h.source) : "Rating",
        value: h?.value ?? null,
        change: fmtDelta(deltaOver(hist.get(m.domain) ?? [], 7)),
        trancoRank: d?.tranco_rank ?? null,
        note: progress === null ? undefined : `Goal ${m.goal}: ${progress}% of the way.`,
      };
    });
    const r = await sendRatingEmail({ to, kind: "recap", rows: out, dashboardUrl: DASHBOARD(), ahrefs });
    if (r.sent) sent++;
  }
  return sent;
}

export async function ratingTick(svc: Svc, budgetMs = 240_000) {
  const started = Date.now();
  const left = () => budgetMs - (Date.now() - started);
  const renewal = await renewAdvanced(svc);

  const { data: due, error } = await svc.rpc("rating_due_domains", {
    p_before: new Date(Date.now() - RATING_STALE_MS).toISOString(),
    p_limit: 200,
  });
  if (error) throw new Error(error.message);
  const changes: Change[] = [];
  let measured = 0;
  const errors: string[] = [];
  for (const d of (due ?? []) as Array<{ domain: string; github_checked_at: string | null }>) {
    if (left() < 20_000) break;
    const t0 = Date.now();
    try {
      changes.push(...(await refreshDomain(svc, d.domain, d.github_checked_at)));
      measured++;
    } catch (err) {
      errors.push(`${d.domain}: ${err instanceof Error ? err.message : String(err)}`);
    }
    const wait = PACE_MS - (Date.now() - t0);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  }

  // One email per person per tick, however many of their domains moved.
  const perOwner = new Map<string, { rows: RatingEmailRow[]; ahrefs: boolean }>();
  for (const c of changes) {
    const e = perOwner.get(c.ownerId) ?? { rows: [], ahrefs: false };
    e.rows.push(c.row);
    e.ahrefs ||= c.ahrefs;
    perOwner.set(c.ownerId, e);
  }
  for (const owner of renewal.notices.keys()) if (!perOwner.has(owner)) perOwner.set(owner, { rows: [], ahrefs: false });
  const emails = await emailsFor(svc, [...perOwner.keys()]);
  let alerts = 0;
  for (const [owner, e] of perOwner) {
    const to = emails.get(owner);
    if (!to) continue;
    const r = await sendRatingEmail({
      to,
      kind: "change",
      rows: e.rows,
      notices: renewal.notices.get(owner),
      dashboardUrl: DASHBOARD(),
      ahrefs: e.ahrefs,
    });
    if (r.sent) alerts++;
  }

  const recaps = left() > 30_000 ? await sendRecaps(svc, 25) : 0;
  return {
    renewed: renewal.renewed,
    lapsed: renewal.lapsed,
    due: (due ?? []).length,
    measured,
    alerts,
    recaps,
    ...(errors.length ? { errors: errors.slice(0, 10) } : {}),
  };
}
