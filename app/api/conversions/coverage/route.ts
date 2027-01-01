// The coverage report with live database facts, for operators.
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { serviceClient } from "@/lib/supabase/service";
import { toCsv, type CoverageRow, type ManifestHost } from "@/lib/conversions/coverage";
import manifest from "@/ops/conversions/hosts.json";
import { fail } from "@/lib/conversions/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const { data: me } = user ? await supabase.from("profiles").select("is_admin").eq("id", user.id).maybeSingle() : { data: null };
  if (!me?.is_admin) return fail(404, "not found");
  const db = serviceClient();
  const [hosts, offers, merchants, gateways] = await Promise.all([
    db.from("cv_hosts").select("host, project_id, mode, cohort, routes, disposition, last_health_at, sensitive, enrolled").limit(1000),
    db.from("cv_offers").select("id, hosts, status"), db.from("cv_merchants").select("id, project_id, sandbox"),
    db.from("cv_gateways").select("host, runtime, version, enforcement_layer, sandbox, last_seen_at"),
  ]);
  if (hosts.error) return fail(503, "try again");
  const now = new Date().toISOString();
  const rows = (manifest as ManifestHost[]).map((m): CoverageRow => {
    const h = hosts.data.find((x) => x.host === m.host), g = (gateways.data ?? []).find((x) => x.host === m.host), merchant = (merchants.data ?? []).find((x) => x.project_id && x.project_id === m.project_id);
    return {
      host: m.host, canonical_host: m.canonical, project_id: m.project_id ?? "", repo: m.repo ?? "", template: "", stats_present: h?.last_health_at ? "yes" : "see audit", plugin_observed: h?.last_health_at ? "yes" : "no",
      mode: h?.enrolled ? (h.mode as string) : "off", cohort: (h?.cohort as string) ?? "", eligible_routes: m.routes.map((r) => `${r.key}=${r.pattern}`).join(" "),
      offer: (offers.data ?? []).filter((o) => (o.hosts as string[]).includes(m.host)).map((o) => o.id).join(" "), checkout_adapter: merchant ? `${merchant.id}${merchant.sandbox ? " (sandbox)" : ""}` : "",
      gateway_runtime: (g?.runtime as string) ?? "", gateway_version: (g?.version as string) ?? "", enforcement_layer: (g?.enforcement_layer as string) ?? "", bot_policy: "", billing_unit: "", x402_mode: g ? (g.sandbox ? "sandbox" : "enforce") : "",
      x402_sandbox_verified: "see audit", settlement_verified: "see audit", fulfillment_verified: "see audit", last_checked_utc: now,
      disposition: m.canonical !== m.host ? "alias" : ["private", "sensitive", "opted_out"].includes(m.class) ? "excluded_private" : m.class === "non_web" ? "non_web" : h?.last_health_at ? "observe_only" : "unresolved", blocker: m.class === "unreviewed" ? "not reviewed yet" : "", next_action: "",
    };
  });
  return new NextResponse(toCsv(rows), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="conversions-coverage.csv"', "cache-control": "no-store" } });
}
