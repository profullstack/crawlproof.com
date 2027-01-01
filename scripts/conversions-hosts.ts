// The portfolio manifest (ops/conversions/hosts.txt + hosts.json) and what is live.
//
//   bun scripts/conversions-hosts.ts sql      print SQL that loads hosts and offers (pipe to psql)
//   bun scripts/conversions-hosts.ts audit [--repos DIR] [--evidence FILE]
//                                             read every host once, write ops/conversions/coverage.csv
//
// `sql` never changes a host's mode, cohort or a pause an operator set, and never
// enrols a host that is private, sensitive, opted out, an alias or has no project.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { mayEnrol, toCsv, type CoverageRow, type ManifestHost } from "../lib/conversions/coverage";

const hosts = JSON.parse(readFileSync("ops/conversions/hosts.json", "utf8")) as ManifestHost[];
const offers = JSON.parse(readFileSync("ops/conversions/offers.json", "utf8")) as (Record<string, any> & { id: string })[];
const [cmd, ...args] = process.argv.slice(2);
const opt = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const q = (v: unknown) => (v === null || v === undefined ? "null" : typeof v === "number" || typeof v === "boolean" ? String(v) : `'${String(v).replaceAll("'", "''")}'`);
const arr = (v: string[]) => `array[${v.map(q).join(",")}]::text[]`;

function sql() {
  const out = ["begin;"];
  for (const h of hosts) {
    const on = mayEnrol(h), sensitive = h.class === "sensitive" || h.class === "private";
    // The project must exist here, so a wrong id leaves the host unenrolled, not broken.
    out.push(`insert into public.cv_hosts (host, project_id, canonical_host, enrolled, sensitive, routes, disposition, verified_at)
  select ${q(h.host)}, p.id, ${q(h.canonical)}, ${on} and p.id is not null, ${sensitive}, ${q(JSON.stringify(h.routes))}::jsonb, ${q(h.class)}, case when ${on} and p.id is not null then now() end
  from (select 1) x left join public.projects p on p.id = ${q(h.project_id)}::uuid
  on conflict (host) do update set project_id = excluded.project_id, canonical_host = excluded.canonical_host, enrolled = excluded.enrolled, sensitive = excluded.sensitive,
    routes = excluded.routes, disposition = excluded.disposition, verified_at = coalesce(public.cv_hosts.verified_at, excluded.verified_at), updated_at = now();`);
  }
  for (const o of offers) {
    out.push(`insert into public.cv_offers (id, kind, status, title, body, cta, terms, action_url, price_cents, price_source, hosts, routes, slot, rank, program_id)
  values (${[o.id, o.kind, o.status, o.title, o.body, o.cta, o.terms, o.action_url, o.price_cents, o.price_source].map(q).join(", ")}, ${arr(o.hosts)}, ${arr(o.routes)}, ${q(o.slot)}, ${o.rank}, ${q(o.program_id)})
  on conflict (id) do update set title = excluded.title, body = excluded.body, cta = excluded.cta, terms = excluded.terms, action_url = excluded.action_url, price_cents = excluded.price_cents,
    price_source = excluded.price_source, hosts = excluded.hosts, routes = excluded.routes, slot = excluded.slot, rank = excluded.rank, program_id = excluded.program_id, updated_at = now();`);
    if (o.experiment) out.push(`insert into public.cv_experiments (id, offer_id, control_pct) values (${q(o.experiment.id)}, ${q(o.id)}, ${o.experiment.control_pct}) on conflict do nothing;`);
  }
  out.push("commit;");
  console.log(out.join("\n"));
}

type Seen = { status?: number; final?: string; error?: string; site?: string | null; tag: boolean; gate?: { selling: boolean; price: string; minutes: number | null; v2: boolean } | null };
// A plain browser string with no contact details: some of our own gateways answer 402 to anything else.
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
async function look(host: string, known: Set<string>): Promise<Seen> {
  const s: Seen = { tag: false };
  for (let attempt = 0; attempt < 2; attempt++) try {
    if (attempt) await new Promise((f) => setTimeout(f, 4000));
    const r = await fetch(`https://${host}/`, { signal: AbortSignal.timeout(25_000), headers: { "user-agent": UA, accept: "text/html", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", "sec-fetch-site": "none" } });
    const body = await r.text();
    s.status = r.status; s.final = new URL(r.url).hostname;
    s.tag = /crawlproof\.com\/stats\.js/.test(body);
    // React pages carry the id in a payload instead of an attribute: accept any id that is one of ours, next to the tag.
    const at = body.indexOf("crawlproof.com/stats.js");
    const near = at < 0 ? "" : body.slice(Math.max(0, at - 1500), at + 1500);
    s.site = [...near.matchAll(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi)].map((m) => m[0].toLowerCase()).find((id) => known.has(id)) ?? null;
    delete s.error;
    if (r.status < 500) break;
  } catch (e) { s.error = String((e as { code?: string }).code ?? (e as Error).message).slice(0, 60); }
  // The sales page every gateway version answers, asked for as JSON. Reading an offer buys nothing.
  try {
    const b = await fetch(`https://${host}/crawl`, { signal: AbortSignal.timeout(15_000), headers: { accept: "application/json", "user-agent": "crawlproof-coverage/1.0" } });
    const j = (b.headers.get("content-type") ?? "").includes("json") ? await b.json() : null;
    s.gate = j && Array.isArray(j.accepts) ? { selling: j.accepts.length > 0, price: j.pass?.price ?? "", minutes: j.pass?.minutes ?? null, v2: b.headers.has("payment-required") } : null;
  } catch { s.gate = null; }
  return s;
}
/** The gateway version a repository pins on its default branch, if a checkout is at hand. */
function pinned(dir: string | undefined, repo: string | null): string {
  if (!dir || !repo || repo === "private" || !existsSync(`${dir}/${repo}/.git`)) return "";
  try {
    const files = execFileSync("git", ["-C", `${dir}/${repo}`, "grep", "-h", "@profullstack/x402-gateway\"", "origin/HEAD", "--", "package.json", "apps/*/package.json", "packages/*/package.json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return /x402-gateway"\s*:\s*"([^"]+)"/.exec(files)?.[1] ?? "";
  } catch { return ""; }
}

async function audit() {
  const known = new Set(hosts.flatMap((h) => (h.project_id ? [h.project_id] : [])));
  // Facts a probe cannot see (a sandbox run, a plugin load read from the database).
  const evidence = JSON.parse(readFileSync(opt("--evidence") ?? "ops/conversions/evidence.json", "utf8")) as Record<string, Partial<CoverageRow>>;
  const seen = new Map<string, Seen>(), todo = [...hosts];
  await Promise.all(Array.from({ length: 8 }, async () => { for (let h = todo.shift(); h; h = todo.shift()) seen.set(h.host, await look(h.host, known)); }));
  const now = new Date().toISOString();
  const rows = hosts.map((h): CoverageRow => {
    const s = seen.get(h.host)!, here = offers.filter((o) => o.hosts.includes(h.host)), version = pinned(opt("--repos"), h.repo), up = s.status === 200, on = mayEnrol(h);
    const disposition =
      h.canonical !== h.host ? "alias" : ["private", "sensitive", "opted_out"].includes(h.class) ? "excluded_private" : h.class === "non_web" ? "non_web"
      : s.error || (s.status !== undefined && s.status >= 500) ? "missing_access" : !s.tag && !up ? "unresolved" : !s.tag ? "missing_tag" : !h.project_id ? "unresolved" : "observe_only";
    const blocker =
      disposition === "alias" ? `same project as ${h.canonical}` : h.class === "private" ? "private surface" : h.class === "opted_out" ? "owner asked for no stats or ads here"
      : h.class === "sensitive" ? "sensitive subject: no promotions" : s.error ? `did not answer (${s.error})` : !up ? `answered ${s.status}` : !s.tag ? "no stats tag on the front page"
      : !h.project_id ? "no CrawlProof project found for this host" : h.class === "unreviewed" ? "not reviewed yet" : !here.length ? "no offer chosen for its pages"
      : here.some((o) => o.program_id) ? "referral program has no approved budget" : "needs baseline data, then an operator to start the pilot";
    const next =
      ["alias", "excluded_private"].includes(disposition) || ["sensitive", "opted_out"].includes(h.class) ? "none" : s.error || !up ? "check the host by hand" : !s.tag ? "add the tag in the shared template"
      : !h.project_id ? "create or find its project" : h.class === "unreviewed" ? "review the host and set its class" : !here.length ? "pick a success page and an offer" : "set a budget or move to pilot in /dashboard/admin/conversions";
    return {
      host: h.host, canonical_host: h.canonical, project_id: h.project_id ?? "", repo: h.repo ?? "", template: "", stats_present: s.tag ? "yes" : s.error ? "unknown" : "no", plugin_observed: "no",
      mode: on ? "observe" : "off", cohort: "", eligible_routes: h.routes.map((r) => `${r.key}=${r.pattern}`).join(" "), offer: here.map((o) => o.id).join(" "), checkout_adapter: "",
      gateway_runtime: version ? "node" : s.gate ? "unknown" : "", gateway_version: version, enforcement_layer: s.gate ? "gateway on the host" : "", bot_policy: s.gate ? "training crawlers pay, people and search free" : "",
      billing_unit: s.gate?.price ? `${s.gate.price} per ${s.gate.minutes} min pass` : "", x402_mode: s.gate?.selling ? "enforce" : s.gate ? "gate on, nothing for sale" : version ? "no offer found" : "", x402_sandbox_verified: "no", settlement_verified: "no", fulfillment_verified: "no", last_checked_utc: now, disposition, blocker, next_action: next, ...evidence[h.host],
    };
  });
  writeFileSync("ops/conversions/coverage.csv", toCsv(rows));
  const count: Record<string, number> = {};
  for (const r of rows) count[r.disposition] = (count[r.disposition] ?? 0) + 1;
  console.log(rows.length, "hosts", count, "selling over x402:", rows.filter((r) => r.x402_mode === "enforce").length);
  const wrong = hosts.filter((h) => { const id = seen.get(h.host)?.site; return id && h.project_id && id !== h.project_id; });
  if (wrong.length) console.log("tag names another project:", wrong.map((h) => h.host).join(" "));
}

if (cmd === "sql") sql();
else if (cmd === "audit") await audit();
else { console.error("usage: bun scripts/conversions-hosts.ts sql | audit [--repos DIR] [--evidence FILE]"); process.exit(2); }
