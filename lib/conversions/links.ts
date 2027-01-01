// Referral links: made by a signed-in account, resolved by /go/<code>.
import { createHash, randomBytes, randomInt } from "node:crypto";
import { serviceClient } from "@/lib/supabase/service";
import { env } from "@/lib/env";
import { shareCopy } from "@/packages/conversions/src/core";
import { buyerKeyForEmail, conversionsSecret } from "@/lib/conversions/keys";

export const TOKEN_TTL_MS = 10 * 60_000;
export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz";
export const newCode = () => Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
export const linkUrl = (code: string) => `${env.siteUrl}/go/${code}`;

export type MadeLink = { code: string; url: string; destination: string; share: string; terms: string };

export async function createLink(userId: string, email: string | null, destinationKey: string): Promise<{ ok: true; link: MadeLink } | { ok: false; status: number; error: string }> {
  const no = (status: number, error: string) => ({ ok: false as const, status, error });
  if (!conversionsSecret()) return no(503, "Referrals are not switched on yet.");
  // Without a confirmed address we could not tell your own purchase from a friend's.
  if (!email) return no(409, "Confirm your email address first.");
  const db = serviceClient();
  const { data: d } = await db.from("cv_destinations").select("key, label, url, active, merchant_id, cv_merchants(program_id, active)").eq("key", destinationKey).maybeSingle();
  const merchant = d?.cv_merchants as unknown as { program_id: string | null; active: boolean } | null;
  if (!d?.active || !merchant?.active || !merchant.program_id) return no(404, "That is not something you can refer people to.");
  const { data: p } = await db.from("cv_programs").select("id, status, policy_version, terms, reward_cents").eq("id", merchant.program_id).maybeSingle();
  const { data: snap } = await db.rpc("cv_snapshot");
  const s = (snap ?? {}) as { open_programs?: string[]; paused?: string[] };
  if (!p || p.status !== "active" || !s.open_programs?.includes(p.id) || s.paused?.some((k) => k === "global:*" || k === `program:${p.id}`))
    return no(409, "This program is not taking new referrals right now.");

  const { error: idErr } = await db.from("cv_identities").upsert({ user_id: userId, buyer_key: buyerKeyForEmail(email) });
  if (idErr) return no(500, "Could not make a link. Try again.");

  const done = (code: string) => ({ ok: true as const, link: { code, url: linkUrl(code), destination: d.label as string, terms: p.terms as string, share: shareCopy(d.label as string, linkUrl(code), p.reward_cents as number) } });
  const { data: mine } = await db.from("cv_links").select("code").eq("owner_id", userId).eq("destination_key", destinationKey).eq("policy_version", p.policy_version).is("revoked_at", null).limit(1);
  if (mine?.[0]) return done(mine[0].code as string);
  const code = newCode();
  const { error } = await db.from("cv_links").insert({ code, program_id: p.id, owner_id: userId, destination_key: destinationKey, policy_version: p.policy_version });
  return error ? no(500, "Could not make a link. Try again.") : done(code);
}

/**
 * Where a share link goes. Always the destination we stored, never anything from
 * the request. A closed link still takes the visitor there, without a token.
 */
export async function resolveLink(code: string, countable: boolean): Promise<string | null> {
  if (!/^[A-Za-z0-9]{10,32}$/.test(code)) return null;
  const db = serviceClient();
  const { data: l } = await db.from("cv_links").select("code, program_id, expires_at, revoked_at, cv_destinations(url, active, merchant_id)").eq("code", code).maybeSingle();
  const d = l?.cv_destinations as unknown as { url: string; active: boolean; merchant_id: string } | null;
  if (!l || !d?.active) return null;
  const url = new URL(d.url);
  const open = !l.revoked_at && (!l.expires_at || Date.parse(l.expires_at as string) > Date.now());
  if (!open || !countable) return url.href;
  const token = randomBytes(24).toString("base64url");
  const { error } = await db.from("cv_tokens").insert({ token_hash: hashToken(token), code, merchant_id: d.merchant_id, expires_at: new Date(Date.now() + TOKEN_TTL_MS).toISOString() });
  if (!error) url.searchParams.set("cp_ref", token);
  return url.href;
}

export type Reward = { id: string; status: string; amount_cents: number; credits: number; granted: number; used: number; reason: string | null; created_at: string; release_at: string; expires_at: string | null };
/** What a referrer may see: status and value, never who bought or what. */
export async function referralSummary(userId: string) {
  const db = serviceClient();
  const [links, rewards, debt] = await Promise.all([
    db.from("cv_links").select("code, destination_key, created_at, revoked_at, cv_destinations(label)").eq("owner_id", userId).order("created_at", { ascending: false }).limit(50),
    db.from("cv_rewards").select("id, status, amount_cents, credits, granted, used, reason, created_at, release_at, expires_at").eq("referrer_id", userId).order("created_at", { ascending: false }).limit(200),
    db.from("cv_debts").select("credits").eq("user_id", userId).maybeSingle(),
  ]);
  if (links.error || rewards.error) throw new Error("referral summary unavailable");
  const rows = (rewards.data ?? []) as Reward[];
  const sum = (f: (r: Reward) => number) => rows.reduce((n, r) => n + f(r), 0) * 5;
  return {
    links: (links.data ?? []).map((l) => ({ code: l.code as string, url: linkUrl(l.code as string), label: (l.cv_destinations as unknown as { label: string } | null)?.label ?? "", created_at: l.created_at as string, active: !l.revoked_at })),
    rewards: rows,
    totals: {
      pending_cents: sum((r) => (r.status === "pending" || r.status === "review" ? r.credits : 0)),
      available_cents: sum((r) => (r.status === "available" ? r.granted - r.used : 0)),
      spent_cents: sum((r) => r.used),
      reversed_cents: sum((r) => (r.status === "reversed" ? r.credits : 0)),
      expired_cents: sum((r) => (r.status === "expired" ? r.granted - r.used : 0)),
      owed_cents: Number(debt.data?.credits ?? 0) * 5,
    },
  };
}
