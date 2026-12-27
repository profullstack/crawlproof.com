// Rendering a /api/tracker/v1/stats answer as plain text.
//
// Pure and string-returning rather than writing to stdout, because two CLIs
// print it now — the in-repo one and the published @profullstack/crawlproof —
// and a printer that owns the process is a printer that cannot be shared or
// tested.

export type StatsItem = { label: string; value: number };

export type StatsAnswerish = {
  project?: { name?: string; url?: string } | null;
  totals?: { visitors?: number | null; pageviews?: number | null; events?: number } | null;
  sources?: StatsItem[] | null;
  referrers?: StatsItem[] | null;
  pages?: StatsItem[] | null;
  countries?: StatsItem[] | null;
  cities?: StatsItem[] | null;
  /** The x402 paid-path funnel; see lib/tracker/apiStats.ts. */
  x402?: Record<string, number> | null;
  declared?: {
    totals?: Record<string, DeclaredLine | undefined>;
    actors?: (DeclaredLine & { name?: string; email?: string; kind?: string })[];
  } | null;
};

type DeclaredLine = { actors?: number; events?: number; pageviews?: number; contradictions?: number };

const list = (v: StatsItem[] | null | undefined): StatsItem[] => (Array.isArray(v) ? v : []);

export function renderStats(
  answer: StatsAnswerish,
  { range, who, rows = 10 }: { range: string; who: string; rows?: number },
): string {
  const totals = answer.totals ?? {};
  const out: string[] = [
    `${answer.project?.name ?? "project"}  ${range}  ${who}`,
    // People first. A null visitor count is the rollup being unreadable, not
    // an empty site, and is printed as such rather than as 0.
    totals.visitors === null || totals.visitors === undefined
      ? `visitors unavailable, ${totals.events ?? 0} events`
      : `${totals.visitors} visitors, ${totals.pageviews ?? 0} pageviews, ${totals.events ?? 0} events`,
  ];

  const section = (title: string, items: StatsItem[]) => {
    if (!items.length) return;
    out.push("", title);
    const width = Math.min(46, Math.max(...items.map((i) => i.label.length)));
    for (const item of items.slice(0, rows)) {
      out.push(`  ${item.label.slice(0, width).padEnd(width)}  ${item.value}`);
    }
  };
  section("Sources", list(answer.sources));
  section("Referrers", list(answer.referrers));
  section("Pages", list(answer.pages));
  // Last, but the two that settle an argument. A referrer is whatever the
  // client typed; the country is where the packets came from. Traffic that
  // reads as a broad audience in Sources and as a single city here is one
  // operator, not an audience.
  section("Countries", list(answer.countries));
  section("Cities", list(answer.cities));

  // The x402 paid path, only when the site's gateway reported any of it.
  const funnel = answer.x402 ?? null;
  if (funnel && Object.values(funnel).some((n) => Number(n) > 0)) {
    out.push("", "x402 paid path (UTC days)");
    out.push(
      "  (offers = crawlers shown the paywall; settled = the rare agents that autopay.",
      "   A large offer/settled gap is expected — most crawlers are blocked scrapers, not payers.)",
    );
    const steps: [string, string][] = [
      ["offer", "402 offers"],
      ["attempt", "payment attempts"],
      ["settled", "settled payments"],
      ["first_read", "first reads with a pass"],
      ["unpaid_delivery", "unpaid deliveries (target 0)"],
    ];
    for (const [key, label] of steps) out.push(`  ${label.padEnd(30)}  ${Number(funnel[key] ?? 0)}`);
  }

  // Declared actors (opt-in). Printed only when someone declared, and kept
  // apart from the numbers above: it is what visitors said, not what we saw.
  const human = answer.declared?.totals?.human;
  const agent = answer.declared?.totals?.agent;
  if ((human?.events ?? 0) + (agent?.events ?? 0) > 0) {
    out.push("", "Declared (self-reported)");
    const line = (label: string, t: DeclaredLine | undefined) => {
      if (!t?.events) return;
      const flags = t.contradictions ? `, ${t.contradictions} contradicted by detection` : "";
      const n = t.actors ?? 0;
      out.push(`  ${label.padEnd(7)} ${n} actor${n === 1 ? "" : "s"}, ${t.pageviews ?? 0} pageviews, ${t.events} events${flags}`);
    };
    line("humans", human);
    line("agents", agent);
    for (const a of answer.declared?.actors ?? []) {
      const who = a.name ? `${a.name} <${a.email}>` : (a.email ?? "");
      const flags = a.contradictions ? `  (${a.contradictions} contradicted)` : "";
      out.push(`    ${String(a.kind).padEnd(5)} ${who}  ${a.pageviews ?? 0} pv, ${a.events ?? 0} ev${flags}`);
    }
  }

  // Nothing at all is a real answer, and the likeliest cause is worth naming.
  if (!(totals.pageviews ?? 0) && !(totals.events ?? 0) && !list(answer.sources).length) {
    out.push("", "Nothing in this window. Check the tag is on the page, or widen --range.");
  }
  return `${out.join("\n")}\n`;
}
