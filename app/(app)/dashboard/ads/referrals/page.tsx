import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { serviceClient } from "@/lib/supabase/service";
import { referralSummary } from "@/lib/conversions/links";
import { snapshot } from "@/lib/conversions/config";
import { usd } from "@/packages/conversions/src/core";
import { ReferralLinks } from "./referral-links";

export const metadata = { title: "Referral credit · CrawlProof" };

const STATUS: Record<string, string> = {
  review: "Being checked by a person", pending: "Pending", available: "Ready to spend", spent: "Spent", reversed: "Taken back: the order was refunded", expired: "Expired", denied: "Not approved",
};
const day = (v: string | null) => (v ? new Date(v).toLocaleDateString("en-US", { dateStyle: "medium", timeZone: "UTC" }) : "");

export default async function ReferralsPage() {
  const { data: { user } } = await (await createClient()).auth.getUser();
  if (!user) redirect("/login?next=/dashboard/ads/referrals");
  const db = serviceClient();
  const [mine, s, { data: dest }] = await Promise.all([
    referralSummary(user.id), snapshot(),
    db.from("cv_destinations").select("key, label, cv_merchants(program_id, active, cv_programs(id, terms, reward_cents, min_order_cents))").eq("active", true).order("label"),
  ]);
  const open = (dest ?? []).flatMap((d) => {
    const m = d.cv_merchants as unknown as { active: boolean; cv_programs: { id: string; terms: string; reward_cents: number; min_order_cents: number } | null } | null;
    return m?.active && m.cv_programs && s.open_programs.includes(m.cv_programs.id) && !s.paused.includes("global:*") && !s.paused.includes(`program:${m.cv_programs.id}`)
      ? [{ key: d.key as string, label: d.label as string, program: m.cv_programs }] : [];
  });
  const t = mine.totals;
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div>
        <Link href="/dashboard/ads" className="text-sm underline">Ad campaigns</Link>
        <h1 className="text-3xl font-bold">Referral credit</h1>
        <p className="mt-1 text-[var(--color-muted)]">Send someone who buys, and get credit for your own CrawlProof ads.</p>
      </div>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {([["Pending", t.pending_cents], ["Ready to spend", t.available_cents], ["Spent on ads", t.spent_cents], ["Taken back or expired", t.reversed_cents + t.expired_cents]] as const).map(([label, v]) => (
          <div key={label} className="card p-3"><dt className="text-xs text-[var(--color-muted)]">{label}</dt><dd className="mt-1 text-xl font-semibold tabular-nums">{usd(v)}</dd></div>
        ))}
      </dl>
      {t.available_cents > 0 && <p className="text-sm">It is already in your ad balance and is used before anything you paid for. <Link href="/dashboard/ads/new" className="underline">Create an ad</Link></p>}
      {t.owed_cents > 0 && <p className="text-sm">A refunded order took back {usd(t.owed_cents)} that you had already spent. It comes out of your next referral credit, never out of credits you bought.</p>}

      <section className="card p-4 space-y-3">
        <h2 className="text-lg font-semibold">Your links</h2>
        <ReferralLinks destinations={open.map((d) => ({ key: d.key, label: d.label, reward: usd(d.program.reward_cents), min: usd(d.program.min_order_cents), terms: d.program.terms }))} links={mine.links} />
      </section>

      <section className="card p-4">
        <h2 className="mb-2 text-lg font-semibold">Rewards</h2>
        {!mine.rewards.length ? <p className="text-sm text-[var(--color-muted)]">None yet.</p> : (
          <div className="overflow-x-auto"><table className="w-full text-sm">
            <thead><tr>{["Earned", "Amount", "Status", "When"].map((h) => <th key={h} scope="col" className="py-1 pr-3 text-left font-medium">{h}</th>)}</tr></thead>
            <tbody>{mine.rewards.map((r) => (
              <tr key={r.id} className="border-t border-[var(--color-border)]">
                <td className="py-1 pr-3">{day(r.created_at)}</td><td className="py-1 pr-3 tabular-nums">{usd(r.amount_cents)}</td><td className="py-1 pr-3">{STATUS[r.status] ?? r.status}</td>
                <td className="py-1 pr-3">{r.status === "pending" ? `Ready on ${day(r.release_at)}` : r.status === "available" ? `${usd((r.granted - r.used) * 5)} left, until ${day(r.expires_at)}` : ""}</td>
              </tr>))}
            </tbody></table></div>
        )}
        <p className="mt-3 text-xs text-[var(--color-muted)]">You see the amount and the status, not who bought. If a reward looks wrong, write to support@crawlproof.com with the date.</p>
      </section>
    </div>
  );
}
