// Numbers for the dashboards. Counting only what the database has; a figure nobody
// recorded is null and shown as "not recorded", never as zero.
import { serviceClient } from "@/lib/supabase/service";
import { compareArms, contributionPer1000 } from "@/packages/conversions/src/core";

type Daily = { host: string; offer_id: string; variant: string; device: string; metric: string; n: number; cents: number };
export type Cell = { n: number; cents: number };
export type OfferArm = { offer: string; variant: string; m: Record<string, Cell> };
export const METRICS = ["eligible_session", "suppressed", "offer_view", "offer_click", "dismiss", "checkout_started", "payment_failed", "settled", "settled_referred", "first_buyer", "refunded", "fulfilled"] as const;

const since = (days: number) => new Date(Date.now() - (days - 1) * 86400_000).toISOString().slice(0, 10);

/** PostgREST answers at most 1,000 rows a call, so ask until a short page. */
async function dailyRows(projectId: string | null, days: number): Promise<Daily[]> {
  const out: Daily[] = [];
  for (let from = 0; ; from += 1000) {
    let q = serviceClient().from("cv_daily").select("day, project_id, host, offer_id, variant, device, metric, n, cents").gte("day", since(days));
    if (projectId) q = q.eq("project_id", projectId);
    const { data, error } = await q.order("day").order("project_id").order("host").order("offer_id").order("variant").order("device").order("metric").range(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...((data ?? []) as unknown as Daily[]));
    if ((data ?? []).length < 1000) return out;
  }
}
const add = (m: Record<string, Cell>, k: string, r: Daily) => { const c = (m[k] ??= { n: 0, cents: 0 }); c.n += Number(r.n); c.cents += Number(r.cents); };

export async function conversionsReport(projectId: string | null, days: number) {
  const rows = await dailyRows(projectId, days);
  const totals: Record<string, Cell> = {}, byHost: Record<string, Record<string, Cell>> = {}, arms = new Map<string, OfferArm>(), devices: Record<string, Cell> = {};
  for (const r of rows) {
    add(totals, r.metric, r);
    if (r.host) add((byHost[r.host] ??= {}), r.metric, r);
    if (r.metric === "offer_view") add(devices, r.device || "unknown", r);
    if (r.offer_id) { const k = `${r.offer_id}|${r.variant}`; if (!arms.has(k)) arms.set(k, { offer: r.offer_id, variant: r.variant, m: {} }); add(arms.get(k)!.m, r.metric, r); }
  }
  const { data: x } = await serviceClient().from("cv_experiments").select("id, offer_id, status, control_pct, sample_per_arm, starts_at, ends_at, attribution_days");
  const experiments = (x ?? []).map((e) => {
    const arm = (v: string) => arms.get(`${e.offer_id}|${v}`)?.m ?? {};
    const t = arm("treatment"), c = arm("control"), n = (m: Record<string, Cell>, k: string) => m[k]?.n ?? 0;
    // Net sales only. Fees, fulfilment and reward cost are not recorded per arm
    // yet, so this is not called contribution.
    const sales = (m: Record<string, Cell>) => contributionPer1000({ sessions: n(m, "eligible_session"), netSalesCents: (m.settled?.cents ?? 0) - (m.refunded?.cents ?? 0), commissionsCents: 0, paymentFeesCents: 0, fulfilmentCents: 0, cashbackCents: 0, promoCostCents: 0 });
    return {
      id: e.id as string, offer: e.offer_id as string, status: e.status as string, samplePerArm: e.sample_per_arm as number | null,
      treatment: { sessions: n(t, "eligible_session"), orders: n(t, "settled"), salesPer1000: sales(t) },
      control: { sessions: n(c, "eligible_session"), orders: n(c, "settled"), salesPer1000: sales(c) },
      result: compareArms({ n: n(t, "eligible_session"), x: n(t, "settled") }, { n: n(c, "eligible_session"), x: n(c, "settled") }, e.sample_per_arm as number | null),
    };
  }).filter((e) => arms.has(`${e.offer}|treatment`) || arms.has(`${e.offer}|control`) || projectId === null);
  return { days, totals, byHost, arms: [...arms.values()], devices, experiments };
}

export type MachineReport = {
  rows: { host: string; gateway: string; actor: string; sku: string; network: string; metric: string; n: number; cents: number }[];
  totals: Record<string, Cell>; fees_cents: number;
  gateways: { id: string; host: string; runtime: string | null; version: string | null; last_seen_at: string | null; reporting: boolean }[];
};
export async function machineReport(projectId: string | null, days: number, sandbox = false): Promise<MachineReport> {
  const { data, error } = await serviceClient().rpc("cv_machine_report", { p_project: projectId, p_days: days, p_sandbox: sandbox });
  if (error) throw new Error(error.message);
  return data as MachineReport;
}
/** Settled quotes over distinct quotes, and sales per 1,000 eligible machine requests. */
export function machineRates(t: Record<string, Cell>) {
  const n = (k: string) => Number(t[k]?.n ?? 0), c = (k: string) => Number(t[k]?.cents ?? 0);
  return {
    quoteToSale: n("quote") ? n("quote_settled") / n("quote") : null,
    netPer1000: n("eligible") ? (1000 * (c("settled") - c("refunded"))) / n("eligible") : null,
  };
}
