// One CSV row per listed host, the same shape from the audit script and the dashboard.
export const COVERAGE_COLUMNS = [
  "host", "canonical_host", "project_id", "repo", "template", "stats_present", "plugin_observed", "mode", "cohort", "eligible_routes", "offer", "checkout_adapter",
  "gateway_runtime", "gateway_version", "enforcement_layer", "bot_policy", "billing_unit", "x402_mode", "x402_sandbox_verified",
  "settlement_verified", "fulfillment_verified", "last_checked_utc", "disposition", "blocker", "next_action",
] as const;
export const DISPOSITIONS = ["verified_live", "sandbox_verified", "observe_only", "alias", "excluded_private", "non_web", "missing_tag", "missing_access", "unresolved"] as const;
export type CoverageRow = Record<(typeof COVERAGE_COLUMNS)[number], string>;

/** Quoted when needed, and a leading = + - @ is defused so a spreadsheet reads text. */
const cell = (v: string) => { const s = /^[=+\-@\t]/.test(v) ? `'${v}` : v; return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s; };
export const toCsv = (rows: CoverageRow[]) => [COVERAGE_COLUMNS.join(","), ...rows.map((r) => COVERAGE_COLUMNS.map((c) => cell(r[c] ?? "")).join(","))].join("\n") + "\n";

export type ManifestHost = {
  host: string; canonical: string; project_id: string | null; repo: string | null; group: string;
  class: "reviewed" | "unreviewed" | "sensitive" | "private" | "opted_out" | "non_web"; routes: { key: string; pattern: string }[];
};
/** Shown on nothing until a person has looked at the host and it has a project of ours. */
export const mayEnrol = (h: ManifestHost) => h.project_id !== null && h.canonical === h.host && (h.class === "reviewed" || h.class === "unreviewed");

export function manifestProblems(listed: string[], manifest: ManifestHost[]): string[] {
  const out: string[] = [], seen = new Set<string>(), want = new Set(listed);
  if (want.size !== listed.length) out.push("hosts.txt lists a host twice");
  for (const h of manifest) {
    if (seen.has(h.host)) out.push(`${h.host}: listed twice`);
    seen.add(h.host);
    if (!want.has(h.host)) out.push(`${h.host}: not in hosts.txt`);
    if (!["reviewed", "unreviewed", "sensitive", "private", "opted_out", "non_web"].includes(h.class)) out.push(`${h.host}: no class`);
    if (h.canonical !== h.host && !want.has(h.canonical)) out.push(`${h.host}: canonical host ${h.canonical} is not listed`);
    if (h.routes.length && h.class !== "reviewed") out.push(`${h.host}: has offer routes but has not been reviewed`);
  }
  for (const h of want) if (!seen.has(h)) out.push(`${h}: not classified in hosts.json`);
  return out;
}
