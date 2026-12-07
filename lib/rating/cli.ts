// `crawlproof rating [check|list|add|show|set|update|remove|leaderboard]`
// Pure over an injected API caller so tests need no network.

type Call = (
  method: "GET" | "POST" | "DELETE" | "PATCH",
  path: string,
  body?: Record<string, unknown>,
) => Promise<{ status: number; json: Record<string, unknown> }>;
type Out = { write: (line: string) => void; error: (line: string) => void };

export const RATING_USAGE = `usage:
  crawlproof rating check <domain>                 rating of any domain, right now
  crawlproof rating list                           the domains you track
  crawlproof rating add <domain> [--advanced]      track one (6 free, then 1 credit per domain per 30 days)
  crawlproof rating show <domain>                  history and, for advanced domains, the links we found
  crawlproof rating set <domain> [--goal <1-100|none>] [--tier basic|advanced] [--listed on|off] [--notify on|off]
  crawlproof rating update <domain>                re-measure now (free, hourly at most)
  crawlproof rating remove <domain>
  crawlproof rating leaderboard [--limit 20]       public: top domains by 30-day growth
  add --json to any command for the raw response`;

type Row = Record<string, unknown>;

function line(r: Row): string {
  const rating = r.rating === null || r.rating === undefined ? "n/a" : String(r.rating);
  const src = r.source === "ahrefs" ? "DR" : r.source === "open" ? "open" : "";
  const d7 = typeof r.change_7d === "number" ? ` 7d ${r.change_7d > 0 ? "+" : ""}${r.change_7d}` : "";
  const d30 = typeof r.change_30d === "number" ? ` 30d ${r.change_30d > 0 ? "+" : ""}${r.change_30d}` : "";
  const g = typeof r.growth_30d === "number" ? ` 30d ${r.growth_30d > 0 ? "+" : ""}${r.growth_30d}` : "";
  const rank = r.tranco_rank ? `  tranco #${r.tranco_rank}` : "";
  const tier = r.tier === "advanced" ? "  [advanced]" : "";
  const paused = r.active === false ? "  (paused)" : "";
  return `${String(r.domain).padEnd(32)} ${rating.padStart(5)} ${src}${d7}${d30}${g}${rank}${tier}${paused}`;
}

const onOff = (v: string | undefined) => (v === undefined ? undefined : ["on", "true", "1", "yes"].includes(v.toLowerCase()));

export async function runRating(
  positional: string[],
  flags: Record<string, string | boolean>,
  call: Call,
  out: Out,
): Promise<number> {
  const [sub = "list", arg] = positional;
  const str = (k: string) => (typeof flags[k] === "string" ? (flags[k] as string) : undefined);
  const done = (status: number, json: Record<string, unknown>, ok: () => void): number => {
    if (flags.json) out.write(JSON.stringify(json, null, 2));
    if (status >= 400) {
      if (!flags.json) out.error(`error: ${String(json.error ?? status)}`);
      return 1;
    }
    if (!flags.json) ok();
    return 0;
  };
  const need = (): string | null => {
    if (arg) return encodeURIComponent(arg);
    out.error(RATING_USAGE);
    return null;
  };
  const attribution = (r: Row) => {
    if (r.attribution) out.write(`${r.attribution} (${r.attribution_url})`);
  };

  switch (sub) {
    case "check": {
      const d = need();
      if (!d) return 2;
      const { status, json } = await call("GET", `/api/rating/v1/check?domain=${d}`);
      return done(status, json, () => {
        out.write(line(json));
        out.write(`wikipedia ${json.wikipedia_links ?? "n/a"} · hacker news ${json.hacker_news_stories ?? "n/a"} · github ${json.github_repos ?? "n/a"}`);
        attribution(json);
      });
    }
    case "list": {
      const { status, json } = await call("GET", "/api/rating/v1/domains");
      return done(status, json, () => {
        const rows = (json.domains ?? []) as Row[];
        if (!rows.length) out.write("No domains tracked. Add one: crawlproof rating add example.com");
        for (const r of rows) out.write(line(r));
        const withDr = rows.find((r) => r.attribution);
        if (withDr) attribution(withDr);
      });
    }
    case "add": {
      if (!arg) {
        out.error(RATING_USAGE);
        return 2;
      }
      const { status, json } = await call("POST", "/api/rating/v1/domains", { domain: arg, advanced: flags.advanced === true });
      return done(status, json, () => out.write(`tracking ${line((json.domain ?? {}) as Row)}`));
    }
    case "show": {
      const d = need();
      if (!d) return 2;
      const { status, json } = await call("GET", `/api/rating/v1/domains/${d}`);
      return done(status, json, () => {
        const r = (json.domain ?? {}) as Row;
        out.write(line(r));
        if (r.goal) out.write(`goal ${r.goal} (${r.goal_progress ?? 0}%)`);
        for (const s of ((r.history ?? []) as Row[]).slice(-14)) {
          const v = s.dr ?? s.open_score;
          out.write(`  ${s.day}  ${v ?? "-"}${s.tranco_rank ? `  tranco #${s.tranco_rank}` : ""}`);
        }
        const ev = r.evidence as Record<string, Array<{ title: string; url: string }>> | null | undefined;
        if (ev) for (const [k, items] of Object.entries(ev)) for (const e of items) out.write(`  ${k}: ${e.title}  ${e.url}`);
        attribution(r);
      });
    }
    case "set": {
      const d = need();
      if (!d) return 2;
      const body: Record<string, unknown> = {};
      const goal = str("goal");
      if (goal !== undefined) body.goal = goal === "none" ? null : Number(goal);
      if (str("tier")) body.tier = str("tier");
      const listed = onOff(str("listed"));
      if (listed !== undefined) body.listed = listed;
      const notify = onOff(str("notify"));
      if (notify !== undefined) body.notify = notify;
      if (!Object.keys(body).length) {
        out.error(RATING_USAGE);
        return 2;
      }
      const { status, json } = await call("PATCH", `/api/rating/v1/domains/${d}`, body);
      return done(status, json, () => out.write(`saved ${line((json.domain ?? {}) as Row)}`));
    }
    case "update": {
      const d = need();
      if (!d) return 2;
      const { status, json } = await call("POST", `/api/rating/v1/domains/${d}/refresh`);
      return done(status, json, () => out.write(`${json.measured ? "updated" : "already fresh"} ${line((json.domain ?? {}) as Row)}`));
    }
    case "remove": {
      const d = need();
      if (!d) return 2;
      const { status, json } = await call("DELETE", `/api/rating/v1/domains/${d}`);
      return done(status, json, () => out.write(`stopped tracking ${arg}`));
    }
    case "leaderboard": {
      const limit = Number(str("limit")) || 20;
      const { status, json } = await call("GET", `/api/rating/v1/leaderboard?limit=${limit}`);
      return done(status, json, () => {
        const rows = (json.domains ?? []) as Row[];
        if (!rows.length) out.write("Nobody is listed yet.");
        rows.forEach((r, i) => out.write(`${String(i + 1).padStart(3)}. ${line(r)}`));
      });
    }
    default:
      out.error(RATING_USAGE);
      return 2;
  }
}
