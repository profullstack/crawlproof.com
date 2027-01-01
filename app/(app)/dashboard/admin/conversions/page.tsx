import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { serviceClient } from "@/lib/supabase/service";
import { conversionsReport, machineReport } from "@/lib/conversions/report";
import { HumanReport, MachineSales } from "@/components/conversions-report";
import { StatsUnavailable } from "@/components/stats-unavailable";
import { usd } from "@/packages/conversions/src/core";
import { HostForm, PauseForm, ProgramForm, ReviewForm } from "./forms";

export const metadata = { title: "Conversions · Admin", robots: { index: false, follow: false } };

export default async function AdminConversions() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const { data: me } = await supabase.from("profiles").select("is_admin").eq("id", user.id).maybeSingle();
  if (!me?.is_admin) notFound();
  const db = serviceClient();
  const [people, machines, sandbox, hosts, programs, held, paused, alerts, rewards, claims, partners, audit] = await Promise.all([
    conversionsReport(null, 30).catch(() => null), machineReport(null, 30).catch(() => null), machineReport(null, 30, true).catch(() => null),
    db.from("cv_hosts").select("host, mode, cohort, sensitive, enrolled, disposition, last_health_at").order("host").limit(1000),
    db.from("cv_programs").select("*").order("id"),
    db.from("cv_reservations").select("program_id, amount_cents, status").in("status", ["held", "consumed"]).limit(1000),
    db.from("cv_controls").select("scope, key, reason, updated_at").eq("paused", true),
    db.from("cv_alerts").select("key, detail, first_at").is("resolved_at", null),
    db.from("cv_rewards").select("id, amount_cents, reason, created_at").eq("status", "review").order("created_at").limit(50),
    db.from("cv_aff_claims").select("id, partner_id, rebate_cents, commission_cents, reason, status").in("status", ["review", "disputed"]).limit(50),
    db.from("cv_partners").select("id, name, status").order("id"),
    db.from("cv_audit").select("at, action, target, reason").order("id", { ascending: false }).limit(20),
  ]);
  const live = (hosts.data ?? []).filter((h) => h.enrolled);
  const waiting = [...(rewards.data ?? []).map((r) => ({ kind: "reward" as const, id: r.id as string, text: `${usd(r.amount_cents as number)} reward, ${String(r.reason ?? "").replaceAll("_", " ")}` })),
    ...(claims.data ?? []).map((c) => ({ kind: "cashback" as const, id: c.id as string, text: `${usd(c.rebate_cents as number)} cashback from ${c.partner_id}, commission ${usd(c.commission_cents as number)}, ${String(c.reason ?? c.status).replaceAll("_", " ")}` }))];
  return (
    <div className="mx-auto max-w-5xl space-y-8">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-3xl font-bold">Conversions</h1>
        <a className="btn" href="/api/conversions/coverage">Download site coverage (CSV)</a>
      </div>

      {(alerts.data ?? []).length > 0 && (
        <section role="alert" className="card border-amber-500 p-4"><h2 className="font-semibold">Needs attention</h2>
          <ul className="mt-1 text-sm">{alerts.data!.map((a) => <li key={a.key as string}>{String(a.key).replaceAll("_", " ")}: {String((a.detail as { count?: number }).count ?? "")} since {String(a.first_at).slice(0, 10)}</li>)}</ul>
        </section>
      )}
      <section className="card p-4 space-y-3">
        <h2 className="text-lg font-semibold">Stop or start</h2>
        <p className="text-sm text-[var(--color-muted)]">A pause reaches open pages within about five minutes. Money rules see it at once. Rewards already promised, refunds and checks carry on.</p>
        {(paused.data ?? []).map((c) => <PauseForm key={`${c.scope}:${c.key}`} fixed={{ scope: c.scope as string, key: c.key as string }} label={`${c.scope === "global" ? "Everything" : `${c.scope} ${c.key}`} is paused: ${c.reason ?? ""}`} />)}
        <PauseForm />
      </section>
      <section className="card p-4 space-y-4">
        <h2 className="text-lg font-semibold">Referral programs</h2>
        {(programs.data ?? []).map((p) => (
          <ProgramForm key={p.id as string} p={p as never} used={(held.data ?? []).filter((r) => r.program_id === p.id).reduce((s, r) => s + (r.amount_cents as number), 0)} />
        ))}
        <p className="text-sm text-[var(--color-muted)]">Cashback partners: {(partners.data ?? []).length ? partners.data!.map((x) => `${x.name} (${x.status})`).join(", ") : "none. Cashback stays off until a partner gives written permission."}</p>
      </section>
      <section className="card p-4 space-y-3">
        <h2 className="text-lg font-semibold">Waiting for a decision</h2>
        {!waiting.length && <p className="text-sm text-[var(--color-muted)]">Nothing.</p>}
        {waiting.map((w) => <ReviewForm key={w.id} {...w} />)}
      </section>
      <section className="card p-4 space-y-3">
        <h2 className="text-lg font-semibold">Sites</h2>
        <p className="text-sm text-[var(--color-muted)]">{live.length} of {(hosts.data ?? []).length} listed sites are enrolled: {["observe", "pilot", "expand", "off"].map((m) => `${live.filter((h) => h.mode === m).length} ${m}`).join(", ")}.</p>
        <HostForm hosts={live.filter((h) => !h.sensitive).map((h) => ({ host: h.host as string, mode: h.mode as string }))} />
      </section>
      {people ? <HumanReport r={people} /> : <StatsUnavailable what="conversion counts" />}
      {machines ? <MachineSales r={machines} days={30} /> : <StatsUnavailable what="machine sales" />}
      {sandbox && sandbox.gateways.length > 0 && <MachineSales r={sandbox} days={30} sandbox />}
      <section className="card p-4"><h2 className="mb-2 text-lg font-semibold">Recent changes</h2>
        <ul className="space-y-1 text-sm">{(audit.data ?? []).map((a, i) => <li key={i}>{String(a.at).slice(0, 16).replace("T", " ")} · {a.action} · {a.target} · {a.reason}</li>)}</ul>
      </section>
    </div>
  );
}
