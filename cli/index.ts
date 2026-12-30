#!/usr/bin/env -S npx tsx
// CrawlProof CLI — stub.
//
// Available commands (more land as the API stabilizes):
//   crawlproof audit <url> [--engine=rule|claude] [--format=markdown|json]
//   crawlproof report <token>
//   crawlproof sweep
//   crawlproof track --project=<uuid> --event=<name>
//   crawlproof stats [site] [--range=1d] [--who=humans]
//   crawlproof help
//
// Currently `audit` runs the rule-based engine locally with no DB/credit
// involvement — handy for local debugging. `report` fetches a public report
// by share-token from the production API.

import { readFileSync } from "node:fs";
import { EMAIL_TRACKING_USAGE, runEmailTracking } from "../lib/emailTracking/cli";
import { ACTORS_USAGE, runActors } from "../lib/tracker/actorsCli";
import { runInvites, runRedeem } from "../lib/creditCodesCli";

import { isAllowedTargetUrl } from "../lib/rateLimit";

type Args = {
  command: string;
  positional: string[];
  flags: Record<string, string | boolean>;
};

export function parseArgs(argv: string[]): Args {
  const [command = "help", ...rest] = argv;
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq !== -1) flags[a.slice(2, eq)] = a.slice(eq + 1);
      else if (rest[i + 1] && !rest[i + 1].startsWith("--")) {
        flags[a.slice(2)] = rest[++i];
      } else {
        flags[a.slice(2)] = true;
      }
    } else {
      positional.push(a);
    }
  }
  return { command, positional, flags };
}

async function cmdAudit(args: Args): Promise<number> {
  const url = args.positional[0];
  if (!url) {
    console.error("usage: crawlproof audit <url> [--engine=rule|claude] [--format=markdown|json]");
    return 2;
  }
  const allowed = isAllowedTargetUrl(url);
  if (!allowed.ok) {
    console.error(`Refused: ${allowed.reason}`);
    return 2;
  }

  const engine = (args.flags.engine as string | undefined) ?? "rule";
  const format = (args.flags.format as string | undefined) ?? "markdown";

  console.error(`[cli] auditing ${allowed.url} with ${engine} engine…`);
  const t0 = Date.now();

  if (engine === "claude") {
    if (!process.env.ANTHROPIC_API_KEY) {
      console.error("ANTHROPIC_API_KEY is not set — set it in .env or env.");
      return 1;
    }
    const { claudeAudit } = await import("../lib/audit/claude-engine");
    const r = await claudeAudit(allowed.url);
    console.error(`[cli] complete in ${Date.now() - t0}ms · score=${r.score}`);
    if (format === "json") process.stdout.write(JSON.stringify(r, null, 2));
    else process.stdout.write(r.markdown);
    return 0;
  }

  const [{ runAudit }, { toMarkdown }] = await Promise.all([
    import("../lib/audit/engine"),
    import("../lib/audit/markdown"),
  ]);
  const r = await runAudit(allowed.url);
  console.error(`[cli] complete in ${Date.now() - t0}ms · score=${r.score}`);
  if (format === "json") {
    process.stdout.write(
      JSON.stringify({ score: r.score, summary: r.summary, findings: r.findings }, null, 2),
    );
  } else {
    process.stdout.write(toMarkdown({ targetUrl: allowed.url, score: r.score, result: r }));
  }
  return 0;
}

async function cmdReport(args: Args): Promise<number> {
  const token = args.positional[0];
  if (!token) {
    console.error("usage: crawlproof report <share-token>");
    return 2;
  }
  const base = process.env.CRAWLPROOF_SITE_URL ?? "https://crawlproof.com";
  const url = `${base.replace(/\/$/, "")}/r/${token}/report.md`;
  const res = await fetch(url);
  if (!res.ok) {
    console.error(`fetch ${url} failed: ${res.status} ${res.statusText}`);
    return 1;
  }
  process.stdout.write(await res.text());
  return 0;
}

async function cmdTrack(args: Args): Promise<number> {
  const project =
    (args.flags.project as string | undefined) ?? process.env.CRAWLPROOF_PROJECT;
  if (!project) {
    console.error(
      "usage: crawlproof track --project=<uuid> --event=<name> [--url=<href>] [--target=<label>]",
    );
    console.error("       (or set CRAWLPROOF_PROJECT to skip --project)");
    return 2;
  }
  const event = (args.flags.event as string | undefined) ?? "pageview";
  const pageUrl = args.flags.url as string | undefined;
  const target = args.flags.target as string | undefined;
  const referrer = args.flags.referrer as string | undefined;
  const base =
    (args.flags.base as string | undefined) ??
    process.env.CRAWLPROOF_SITE_URL ??
    "https://crawlproof.com";
  const endpoint = `${base.replace(/\/$/, "")}/api/track`;
  const body: Record<string, unknown> = { site: project, event };
  if (pageUrl) body.url = pageUrl;
  if (target) body.target = target;
  if (referrer) body.referrer = referrer;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok && res.status !== 204) {
    console.error(`track failed: ${res.status} ${res.statusText}`);
    return 1;
  }
  console.error(`[cli] tracked ${event} for project ${project}`);
  return 0;
}

async function cmdSweep(args: Args): Promise<number> {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    console.error("CRON_SECRET is not set — set it in .env or env.");
    return 2;
  }
  const target = (args.flags.target as string | undefined) ?? "scheduled-audits";
  const ALLOWED: Record<string, string> = {
    "scheduled-audits": "scheduled-audits",
    "autoblog": "lx-autoblog",
    "perf-reports": "perf-reports",
  };
  const path = ALLOWED[target];
  if (!path) {
    console.error(
      `unknown --target: ${target} (expected: scheduled-audits | autoblog | perf-reports)`,
    );
    return 2;
  }
  const base = process.env.CRAWLPROOF_SITE_URL ?? "https://crawlproof.com";
  const url = `${base.replace(/\/$/, "")}/api/cron/${path}`;
  console.error(`[cli] forcing ${path} sweep at ${url} …`);
  const res = await fetch(url, {
    method: "POST",
    headers: { "x-cron-secret": secret, "content-type": "application/json" },
    body: "{}",
  });
  const body = await res.text();
  if (!res.ok) {
    console.error(`sweep failed: ${res.status} ${res.statusText}\n${body}`);
    return 1;
  }
  process.stdout.write(body.endsWith("\n") ? body : body + "\n");
  return 0;
}

// ---------------------------------------------------------------- ads / slots
//
// Both talk to /api/ads/v1/* with a CrawlProof API token (Social → API
// tokens), the same token the MCP server and the myna plugin use.

/**
 * The API token, from the flag, the environment, or ~/.crawlproof.json.
 *
 * The config file is last and exists so that using the CLI is not conditional
 * on remembering to export a secret first. Same shape and same reasoning as
 * ~/.coinpay.json, which `coinpayAuth` below reads.
 */
function apiToken(args: Args): string | null {
  const direct = (args.flags.token as string | undefined) ?? process.env.CRAWLPROOF_TOKEN;
  if (direct && direct.trim()) return direct.trim();

  try {
    const home = process.env.HOME ?? process.env.USERPROFILE ?? "";
    const file = process.env.CRAWLPROOF_CONFIG ?? `${home}/.crawlproof.json`;
    const token = (JSON.parse(readFileSync(file, "utf8")) as { token?: string }).token;
    return token && token.trim() ? token.trim() : null;
  } catch {
    return null;
  }
}

function apiBase(args: Args): string {
  const base =
    (args.flags.base as string | undefined) ??
    process.env.CRAWLPROOF_SITE_URL ??
    "https://crawlproof.com";
  return base.replace(/\/$/, "");
}

async function apiCall(
  args: Args,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  body?: Record<string, unknown>,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const token = apiToken(args);
  if (!token) {
    throw new Error("No API token. Set CRAWLPROOF_TOKEN or pass --token (Social → API tokens in the app).");
  }
  const res = await fetch(`${apiBase(args)}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/json",
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    json = { error: text.slice(0, 200) };
  }
  return { status: res.status, json };
}

/** The request body `crawlproof ads create` sends, from its flags. Pure, for tests. */
export function campaignBodyFromArgs(args: Args): Record<string, unknown> {
  const body: Record<string, unknown> = { url: args.positional[1] };
  if (typeof args.flags.name === "string") body.name = args.flags.name;
  if (typeof args.flags.budget === "string") body.daily_budget_cents = Number(args.flags.budget);
  if (typeof args.flags.bid === "string") body.bid_credits = Number(args.flags.bid);
  // --trending both turns the targeting on and is what earns the 90 days.
  if (args.flags.trending) body.trending_topics = true;
  if (typeof args.flags.topics === "string") body.topics = args.flags.topics.split(",").map((topic) => topic.trim());
  body.status = args.flags.draft ? "draft" : "active";
  return body;
}

/** One line about a campaign's promo, or nothing at all. Pure, for tests. */
export function promoLine(promo: unknown): string {
  const state = (promo ?? null) as { active?: boolean; daysRemaining?: number; endsAt?: string | null; cpcCents?: number } | null;
  if (!state) return "";
  if (state.active) {
    const days = Number(state.daysRemaining) || 0;
    const rate = Number(state.cpcCents) ? ` (then $${(Number(state.cpcCents) / 100).toFixed(2)}/click)` : "";
    return `  promo: ${days} day${days === 1 ? "" : "s"} left, clicks billed at $0.00${rate}\n`;
  }
  const ended = state.endsAt ? ` (ended ${String(state.endsAt).slice(0, 10)})` : "";
  return `  promo: over${ended}, clicks bill normally\n`;
}

/** The request body `crawlproof slots create` sends, from its flags. Pure, for tests. */
export function slotBodyFromArgs(args: Args): Record<string, unknown> {
  const body: Record<string, unknown> = { site: args.positional[1] };
  if (typeof args.flags.placement === "string") body.placement = args.flags.placement;
  if (typeof args.flags.format === "string") body.format = args.flags.format;
  if (typeof args.flags.formats === "string") body.formats = args.flags.formats.split(",").map((f) => f.trim());
  if (args.flags.inactive) body.status = "inactive";
  if (args.flags["no-tracking"]) body.enable_tracking = false;
  return body;
}

async function cmdAds(args: Args): Promise<number> {
  const sub = args.positional[0];
  if (sub === "create") {
    if (!args.positional[1]) {
      console.error("usage: crawlproof ads create <url> [--name=N] [--budget=CENTS] [--bid=CREDITS] [--trending] [--topics=a,b] [--draft] [--json]");
      return 2;
    }
    const { status, json } = await apiCall(args, "POST", "/api/ads/v1/campaigns", campaignBodyFromArgs(args));
    if (status >= 400) {
      console.error(`ads create failed: ${status} ${json.error ?? ""}`);
      return 1;
    }
    if (args.flags.json) {
      process.stdout.write(`${JSON.stringify(json, null, 2)}\n`);
    } else {
      const existing = json.existing ? " (already existed)" : "";
      process.stdout.write(`${json.status} ${json.ref_slug} ${json.name}${existing}\n  ${json.destination_url}\n  ${json.dashboard_url ?? ""}\n`);
    }
    return 0;
  }
  if (sub === "trends") {
    const windowDays = (args.flags.window as string | undefined) ?? "7";
    const limit = (args.flags.limit as string | undefined) ?? "20";
    const stale = args.flags.stale ? "&stale=1" : "";
    const { status, json } = await apiCall(args, "GET", `/api/ads/v1/trends?window=${encodeURIComponent(windowDays)}&limit=${encodeURIComponent(limit)}${stale}`);
    if (status >= 400) {
      console.error(`ads trends failed: ${status} ${json.error ?? ""}`);
      return 1;
    }
    if (args.flags.json) {
      process.stdout.write(`${JSON.stringify(json, null, 2)}\n`);
      return 0;
    }
    const topics = (json.topics as Record<string, unknown>[]) ?? [];
    const promo = (json.promo ?? {}) as { days?: number; cpc_cents?: number };
    // A stale list steers nothing, and saying so is the difference between
    // "nothing is trending" and "the puller has been down since Tuesday".
    if (json.stale) {
      process.stdout.write(
        `The trend list is stale (last ingest ${json.ingested_at ?? "never"}); nothing is being boosted on it.\n`,
      );
    }
    if (!topics.length) process.stdout.write("No trending topics stored.\n");
    for (const topic of topics) {
      process.stdout.write(
        `${String(topic.score).padStart(8)}  ${String(topic.topic).padEnd(28)} ${topic.mentions} mention(s), was ${topic.prior_mentions}\n`,
      );
    }
    if (topics.length) {
      process.stdout.write(
        `\nTarget these with: crawlproof ads create <url> --trending  (${promo.days ?? 90} days free, then $${((promo.cpc_cents ?? 2) / 100).toFixed(2)}/click)\n`,
      );
    }
    return 0;
  }
  if (sub === "trending") {
    const ref = args.positional[1];
    const want = (args.positional[2] ?? "on").toLowerCase();
    if (!ref || !["on", "off"].includes(want)) {
      console.error("usage: crawlproof ads trending <ref-or-id> on|off [--topics=a,b]");
      return 2;
    }
    const body: Record<string, unknown> = { trending_topics: want === "on" };
    if (typeof args.flags.topics === "string") body.topics = args.flags.topics.split(",").map((topic) => topic.trim());
    const { status, json } = await apiCall(args, "PATCH", `/api/ads/v1/campaigns/${encodeURIComponent(ref)}`, body);
    if (status >= 400) {
      console.error(`ads trending failed: ${status} ${json.error ?? ""}`);
      return 1;
    }
    if (args.flags.json) {
      process.stdout.write(`${JSON.stringify(json, null, 2)}\n`);
      return 0;
    }
    const topics = (json.topics as string[]) ?? [];
    process.stdout.write(`${json.ref_slug} trending targeting ${json.trending_topics ? "on" : "off"}${topics.length ? ` — ${topics.join(", ")}` : ""}\n`);
    process.stdout.write(promoLine(json.promo));
    return 0;
  }
  if (sub === "show" || sub === "pause" || sub === "resume" || sub === "budget" || sub === "bid" || sub === "delete") {
    const ref = args.positional[1];
    if (!ref) {
      console.error(`usage: crawlproof ads ${sub} <ref-or-id>${sub === "budget" ? " <cents>" : sub === "bid" ? " auto|<credits>" : ""}`);
      return 2;
    }
    const path = `/api/ads/v1/campaigns/${encodeURIComponent(ref)}`;
    let method: "GET" | "PATCH" | "DELETE" = "GET";
    let body: Record<string, unknown> | undefined;
    if (sub === "pause") (method = "PATCH"), (body = { status: "paused" });
    if (sub === "resume") (method = "PATCH"), (body = { status: "active" });
    if (sub === "budget") {
      const cents = Number(args.positional[2]);
      if (!Number.isInteger(cents) || cents < 0) {
        console.error("usage: crawlproof ads budget <ref-or-id> <cents per day>");
        return 2;
      }
      (method = "PATCH"), (body = { daily_budget_cents: cents });
    }
    if (sub === "bid") {
      // `auto` hands the bid back to the controller; a number keeps that bid.
      const want = (args.positional[2] ?? "").toLowerCase();
      const credits = Number(want);
      if (want === "auto") (method = "PATCH"), (body = { autobid: true });
      else if (Number.isInteger(credits) && credits >= 1) (method = "PATCH"), (body = { bid_credits: credits, autobid: false });
      else {
        console.error("usage: crawlproof ads bid <ref-or-id> auto|<credits per click>");
        return 2;
      }
    }
    if (sub === "delete") {
      if (!args.flags.yes) {
        console.error("delete removes the campaign and its metering; pass --yes. Pause keeps the history.");
        return 2;
      }
      method = "DELETE";
    }
    const { status, json } = await apiCall(args, method, path, body);
    if (status >= 400) {
      console.error(`ads ${sub} failed: ${status} ${json.error ?? ""}`);
      return 1;
    }
    if (args.flags.json) {
      process.stdout.write(`${JSON.stringify(json, null, 2)}\n`);
      return 0;
    }
    if (sub === "delete") {
      process.stdout.write(`deleted ${json.deleted}\n`);
      return 0;
    }
    const stats = json.stats as Record<string, unknown> | undefined;
    const bidMode = json.autobid === false ? "set by hand" : "autobid";
    process.stdout.write(`${json.status} ${json.ref_slug} ${json.name}\n  ${json.destination_url}\n  ${json.daily_budget_cents}¢/day, bid ${json.bid_credits ?? "default"} credits (${bidMode})\n`);
    if (json.trending_topics) {
      const topics = (json.topics as string[]) ?? [];
      process.stdout.write(`  trending targeting on${topics.length ? ` — ${topics.join(", ")}` : ""}\n`);
    }
    process.stdout.write(promoLine(json.promo));
    if (stats) {
      const visits = stats.visits as { total: number } | undefined;
      process.stdout.write(
        `  impressions ${stats.impressions} (+${stats.free_impressions} free) · clicks ${stats.clicks} (+${stats.free_clicks} free) · spent ${stats.spent_cents}¢ · visits attributed ${visits?.total ?? 0}\n`,
      );
      // The paper ledger and the bid history: what the free-tier clicks would
      // have cost, and the last few bid decisions with why they were made.
      const bid = stats.bid as
        | {
            paper_spend_today_cents?: number;
            paper_total_cents?: number;
            events?: { ts: string; bidCredits: number; prevBidCredits: number | null; source: string; reason: string }[];
            history?: { date: string; bidCredits: number | null; impressions: number; clicks: number; visits: number }[];
          }
        | undefined;
      if (bid) {
        process.stdout.write(`  paper spend today ${bid.paper_spend_today_cents ?? 0}¢ · paper total ${bid.paper_total_cents ?? 0}¢ (no credits moved)\n`);
        const events = (bid.events ?? []).slice(0, 5);
        if (events.length) {
          process.stdout.write("  bid history (newest first):\n");
          for (const e of events) {
            const from = e.prevBidCredits == null ? "" : `${e.prevBidCredits} → `;
            process.stdout.write(`    ${String(e.ts).slice(0, 16).replace("T", " ")}  ${from}${e.bidCredits}  ${e.source}: ${e.reason}\n`);
          }
        }
        const days = (bid.history ?? []).slice(-7);
        if (days.some((d) => d.impressions || d.clicks || d.visits)) {
          process.stdout.write("  last 7 days (bid / impressions / clicks / visits):\n");
          for (const d of days) {
            process.stdout.write(`    ${d.date}  ${String(d.bidCredits ?? "-").padStart(3)}  ${String(d.impressions).padStart(6)}  ${String(d.clicks).padStart(5)}  ${String(d.visits).padStart(5)}\n`);
          }
        }
      }
    }
    return 0;
  }
  if (sub === "list" || sub === undefined) {
    const limit = (args.flags.limit as string | undefined) ?? "20";
    const { status, json } = await apiCall(args, "GET", `/api/ads/v1/campaigns?limit=${encodeURIComponent(limit)}`);
    if (status >= 400) {
      console.error(`ads list failed: ${status} ${json.error ?? ""}`);
      return 1;
    }
    const campaigns = (json.campaigns as Record<string, unknown>[]) ?? [];
    if (args.flags.json) {
      process.stdout.write(`${JSON.stringify(campaigns, null, 2)}\n`);
      return 0;
    }
    if (!campaigns.length) process.stdout.write("No campaigns yet.\n");
    for (const c of campaigns) {
      const promo = (c.promo ?? null) as { active?: boolean; daysRemaining?: number } | null;
      const mark = c.trending_topics ? (promo?.active ? ` [trending · ${promo.daysRemaining}d free]` : " [trending]") : "";
      process.stdout.write(`${String(c.status).padEnd(8)} ${String(c.ref_slug).padEnd(20)} ${c.name}  ${c.destination_url}${mark}\n`);
    }
    return 0;
  }
  if (sub === "video") {
    const days = (args.flags.days as string | undefined) ?? "7";
    const side = (args.flags.side as string | undefined) ?? "both";
    const { status, json } = await apiCall(
      args,
      "GET",
      `/api/ads/v1/video/stats?days=${encodeURIComponent(days)}&side=${encodeURIComponent(side)}`,
    );
    if (status >= 400) {
      console.error(`ads video failed: ${status} ${json.error ?? ""}`);
      return 1;
    }
    if (args.flags.json) {
      process.stdout.write(`${JSON.stringify(json, null, 2)}\n`);
      return 0;
    }
    const pct = (v: unknown) => `${Math.round(Number(v ?? 0) * 100)}%`;
    // A pre-roll and an in-banner loop are different products; the column is
    // there so nobody reads one row's completion rate as the other's.
    const label = (v: unknown) => {
      const p = String(v ?? "preroll");
      return p === "in_banner" ? "in-banner" : p === "preroll" ? "pre-roll" : p;
    };
    const campaigns = (json.campaigns as Record<string, unknown>[]) ?? [];
    const slots = (json.slots as Record<string, unknown>[]) ?? [];

    if (campaigns.length) {
      process.stdout.write(`Campaigns (${json.days}d)\n`);
      process.stdout.write(`  ${"fills".padStart(7)} ${"starts".padStart(7)} ${"done".padStart(7)} ${"start%".padStart(7)} ${"done%".padStart(7)}  ${"where".padEnd(10)} campaign\n`);
      for (const c of campaigns) {
        process.stdout.write(
          `  ${String(c.fills).padStart(7)} ${String(c.starts).padStart(7)} ${String(c.completes).padStart(7)}` +
            ` ${pct(c.startRate).padStart(7)} ${pct(c.completionRate).padStart(7)}` +
            `  ${label(c.placement).padEnd(10)} ${c.campaignName}\n`,
        );
      }
    }
    if (slots.length) {
      if (campaigns.length) process.stdout.write("\n");
      process.stdout.write(`Slots (${json.days}d)\n`);
      process.stdout.write(`  ${"fills".padStart(7)} ${"house".padStart(7)} ${"empty".padStart(7)} ${"starts".padStart(7)} ${"done".padStart(7)}  ${"where".padEnd(10)} site\n`);
      for (const s of slots) {
        process.stdout.write(
          `  ${String(s.fills).padStart(7)} ${String(s.houseFills).padStart(7)} ${String(s.unfilled).padStart(7)}` +
            ` ${String(s.starts).padStart(7)} ${String(s.completes).padStart(7)}` +
            `  ${label(s.placement).padEnd(10)} ${s.projectName || s.slotId}\n`,
        );
      }
    }
    if (!campaigns.length && !slots.length) {
      process.stdout.write("No video breaks in this window.\n");
      return 0;
    }
    // A fill that never starts is the one failure this report exists to catch,
    // and it is invisible in a column of zeroes unless something says so.
    const silent = [...campaigns, ...slots].filter(
      (r) => Number(r.fills ?? 0) > 0 && Number(r.starts ?? 0) === 0,
    );
    if (silent.length) {
      process.stdout.write(
        `\n${silent.length} row(s) filled a break and reported no start — the player is not sending playback events (see crawlproof.com/preroll.js).\n`,
      );
    }
    return 0;
  }
  console.error(`unknown: crawlproof ads ${sub} (expected: create | list | show | pause | resume | budget | bid | delete | trending | trends | video)`);
  return 2;
}

/**
 * `crawlproof stats [site]` — who arrived, and from where.
 *
 * The question this exists for is "did that post do anything", so the default
 * window is short and the default audience is humans: over a month, with bots
 * counted, a launch is invisible inside the crawler traffic.
 */
async function cmdStats(args: Args): Promise<number> {
  const site = args.positional[0] ?? (args.flags.site as string | undefined) ?? process.env.CRAWLPROOF_PROJECT;
  const range = (args.flags.range as string | undefined) ?? "1d";
  const who = (args.flags.who as string | undefined) ?? "humans";

  const query = new URLSearchParams({ range, who });
  if (site) query.set("site", site);

  const { status, json } = await apiCall(args, "GET", `/api/tracker/v1/stats?${query.toString()}`);
  if (status >= 400) {
    console.error(`error: ${String(json.error ?? status)}`);
    return 1;
  }
  if (args.flags.json) {
    console.log(JSON.stringify(json, null, 2));
    return 0;
  }

  const { renderStats } = await import("../lib/dashboard/stats-text");
  process.stdout.write(renderStats(json as Parameters<typeof renderStats>[0], { range, who }));
  return 0;
}

async function cmdSlots(args: Args): Promise<number> {
  const sub = args.positional[0];
  if (sub === "wallets") {
    const sync = args.positional[1] === "sync";
    const coinpay = sync ? coinpayAuth(args) : null;
    if (sync && !coinpay) { console.error("Run coinpay auth login first; no wallet addresses are needed."); return 2; }
    const { status, json } = await apiCall(args, sync ? "POST" : "GET", "/api/ads/v1/wallets", sync ? { coinpay_token: coinpay!.token } : undefined);
    if (status >= 400) { console.error(String(json.error ?? "Wallet sync failed.")); return 1; }
    if (args.flags.json) console.log(JSON.stringify(json, null, 2));
    else console.log(sync ? "CoinPay global wallets synced for all sites." : JSON.stringify(json, null, 2));
    return 0;
  }
  if (sub === "create") {
    if (!args.positional[1]) {
      console.error("usage: crawlproof slots create <site> [--placement=inline] [--format=text_link] [--formats=a,b] [--inactive] [--no-tracking] [--json]");
      return 2;
    }
    const { status, json } = await apiCall(args, "POST", "/api/ads/v1/slots", slotBodyFromArgs(args));
    if (status >= 400) {
      console.error(`slots create failed: ${status} ${json.error ?? ""}`);
      return 1;
    }
    if (args.flags.json) {
      process.stdout.write(`${JSON.stringify(json, null, 2)}\n`);
    } else {
      const existing = json.existing ? " (already existed)" : "";
      process.stdout.write(`${json.status} slot ${json.id} on ${json.site}${existing}\n\nPaste before </body>:\n\n${json.embed}\n`);
    }
    return 0;
  }
  if (sub === "list" || sub === undefined) {
    const { status, json } = await apiCall(args, "GET", "/api/ads/v1/slots");
    if (status >= 400) {
      console.error(`slots list failed: ${status} ${json.error ?? ""}`);
      return 1;
    }
    const slots = (json.slots as Record<string, unknown>[]) ?? [];
    if (args.flags.json) {
      process.stdout.write(`${JSON.stringify(slots, null, 2)}\n`);
      return 0;
    }
    if (!slots.length) process.stdout.write("No slots yet.\n");
    for (const s of slots) {
      process.stdout.write(`${String(s.status).padEnd(9)} ${s.id}  ${s.site}  ${s.placement}\n`);
    }
    return 0;
  }
  console.error(`unknown: crawlproof slots ${sub} (expected: create | list | wallets)`);
  return 2;
}

/**
 * The CoinPay merchant session the finance half of the dashboard needs.
 *
 * Same file `coinpay auth login` writes, because asking someone to paste a JWT
 * they already have on disk is not a login flow. Absent is fine: the dashboard
 * runs without it and says which panels are missing.
 */
function coinpayAuth(args: Args): { token: string; baseUrl: string } | null {
  // CoinPay's SDK wants a base that includes /api, but COINPAY_API_URL is the
  // site origin everywhere else in this repo (it is set that way in the
  // production environment). Accept either and normalise, because the failure
  // otherwise is an HTML page parsed as JSON, which names neither cause.
  const configured = (
    (args.flags["coinpay-url"] as string | undefined) ??
    process.env.COINPAY_API_URL ??
    "https://coinpayportal.com/api"
  ).replace(/\/$/, "");
  const baseUrl = /\/api$/.test(configured) ? configured : `${configured}/api`;

  const fromEnv = process.env.COINPAY_SESSION_TOKEN?.trim();
  if (fromEnv) return { token: fromEnv, baseUrl };

  try {
    const home = process.env.HOME ?? process.env.USERPROFILE ?? "";
    const file = process.env.COINPAY_CONFIG ?? `${home}/.coinpay.json`;
    const config = JSON.parse(readFileSync(file, "utf8")) as { jwtToken?: string; oauth?: { accessToken?: string } };
    const token = config.oauth?.accessToken ?? config.jwtToken;
    return token ? { token: token.trim(), baseUrl } : null;
  } catch {
    return null;
  }
}

async function cmdDashboard(args: Args): Promise<number> {
  const token = apiToken(args);
  if (!token) {
    console.error("Set CRAWLPROOF_TOKEN (or --token) to a crp_… API token from Social → API tokens.");
    return 2;
  }

  const range = (args.flags.range as string | undefined) ?? "1d";
  const who = (args.flags.who as string | undefined) ?? "humans";
  const only = typeof args.flags.sites === "string" ? args.flags.sites.split(",").map((s) => s.trim()).filter(Boolean) : null;
  const coinpay = args.flags["no-coinpay"] ? null : coinpayAuth(args);

  // --json is the same snapshot the screens render, for a script or a check
  // that cannot open a terminal.
  if (args.flags.json) {
    const { collectDashboard } = await import("../lib/dashboard/collect");
    const { FINANCE_DAYS } = await import("./dashboard");
    const snapshot = await collectDashboard({
      baseUrl: apiBase(args),
      token,
      range,
      who,
      financeDays: FINANCE_DAYS[range] ?? 30,
      concurrency: Number(args.flags.concurrency) || 8,
      coinpay,
      only,
    });
    process.stdout.write(`${JSON.stringify(snapshot, null, 2)}\n`);
    return 0;
  }

  if (!process.stdout.isTTY) {
    console.error("The dashboard needs a terminal. Use --json for a snapshot, or `crawlproof stats` for one site.");
    return 2;
  }

  const { runDashboard } = await import("./dashboard");
  await runDashboard({
    baseUrl: apiBase(args),
    token,
    range,
    who,
    interval: Number(args.flags.interval) || 60,
    concurrency: Number(args.flags.concurrency) || 8,
    coinpay,
    only,
    sort: args.flags.sort as string | undefined,
    theme: args.flags.theme as string | undefined,
  });
  return 0;
}

/** The request body `crawlproof affiliate join` sends, from its flags and positionals. Pure, for tests. */
export function affiliateJoinBodyFromArgs(args: Args): Record<string, unknown> {
  const target = args.positional[1] ?? "";
  const body: Record<string, unknown> = { origin: target };
  if (typeof args.flags.program === "string" && args.flags.program) body.program = args.flags.program;
  if (typeof args.flags.code === "string" && args.flags.code) body.code = args.flags.code;
  return body;
}

/** One line per conversion for the ledger table. Pure, for tests. */
export function conversionLine(c: { at: string; event: string; amount: number; commission: number; status: string; held_until?: string; reason?: string }): string {
  const when = String(c.at).slice(0, 10);
  const hold = c.status === "pending" && c.held_until ? ` until ${String(c.held_until).slice(0, 10)}` : "";
  const why = c.reason ? ` (${c.reason})` : "";
  return `${when}  ${c.event.padEnd(12)} $${c.amount.toFixed(2).padStart(8)}  → $${c.commission.toFixed(2).padStart(7)}  ${c.status}${hold}${why}`;
}

async function cmdAffiliate(args: Args): Promise<number> {
  const sub = args.positional[0] ?? "link";
  const json = !!args.flags.json;

  if (sub === "link" || sub === "me") {
    const { status, json: me } = await apiCall(args, "GET", "/api/affiliate/v1/me");
    if (status !== 200) throw new Error(String(me.error ?? `HTTP ${status}`));
    if (json) {
      process.stdout.write(`${JSON.stringify(me, null, 2)}\n`);
      return 0;
    }
    const m = me.membership as Record<string, unknown>;
    const terms = me.terms as Record<string, unknown>;
    const ledger = me.ledger as Record<string, unknown>;
    const balance = ledger.balance as Record<string, number>;
    const clicks = ledger.clicks as Record<string, number>;
    console.log(`link     ${m.link}`);
    console.log(`code     ${m.code}`);
    console.log(`profile  ${m.profile}`);
    console.log(`pays     ${terms.line}`);
    console.log(`clicks   ${clicks.total} all time, ${clicks.window} in the window`);
    console.log(`balance  pending $${balance.pending.toFixed(2)}  approved $${balance.approved.toFixed(2)}  paid $${balance.paid.toFixed(2)}`);
    console.log(`payout   ${m.pay_address ?? "(no address set: crawlproof affiliate pay --address 0x…)"}`);
    return 0;
  }

  if (sub === "ledger") {
    const since = typeof args.flags.since === "string" ? `?since=${encodeURIComponent(args.flags.since)}` : "";
    const { status, json: ledger } = await apiCall(args, "GET", `/api/affiliate/v1/ledger${since}`);
    if (status !== 200) throw new Error(String(ledger.error ?? `HTTP ${status}`));
    if (json) {
      process.stdout.write(`${JSON.stringify(ledger, null, 2)}\n`);
      return 0;
    }
    const balance = ledger.balance as Record<string, number>;
    console.log(`pending $${balance.pending.toFixed(2)}  approved $${balance.approved.toFixed(2)}  paid $${balance.paid.toFixed(2)}`);
    const rows = (ledger.conversions as Array<Parameters<typeof conversionLine>[0]>) ?? [];
    if (!rows.length) console.log("no conversions yet");
    for (const c of rows) console.log(conversionLine(c));
    const payouts = (ledger.payouts as Array<{ at: string; amount: number; status: string; tx: string | null }>) ?? [];
    for (const p of payouts) console.log(`payout ${String(p.at).slice(0, 10)}  $${p.amount.toFixed(2)}  ${p.status}${p.tx ? `  ${p.tx}` : ""}`);
    return 0;
  }

  if (sub === "pay") {
    const address = typeof args.flags.address === "string" ? args.flags.address : args.positional[1];
    if (!address) throw new Error("Usage: crawlproof affiliate pay --address 0x…");
    const { status, json: me } = await apiCall(args, "POST", "/api/affiliate/v1/me", { pay: address });
    if (status !== 200) throw new Error(String(me.error ?? `HTTP ${status}`));
    console.log(`payout address set: ${(me.membership as Record<string, unknown>).pay_address}`);
    return 0;
  }

  if (sub === "webhook") {
    const url = typeof args.flags.url === "string" ? args.flags.url : args.positional[1] ?? "";
    if (!url && !args.flags.clear) throw new Error("Usage: crawlproof affiliate webhook <https-url> | --clear");
    const { status, json: me } = await apiCall(args, "POST", "/api/affiliate/v1/me", { webhook: args.flags.clear ? null : url });
    if (status !== 200) throw new Error(String(me.error ?? `HTTP ${status}`));
    console.log(`webhook: ${(me.membership as Record<string, unknown>).webhook ?? "(none)"}`);
    return 0;
  }

  if (sub === "token") {
    if (!args.flags.yes) throw new Error("This replaces your affiliate token at once. Re-run with --yes.");
    const { status, json: out } = await apiCall(args, "POST", "/api/affiliate/v1/token");
    if (status !== 200) throw new Error(String(out.error ?? `HTTP ${status}`));
    console.log(json ? JSON.stringify(out, null, 2) : `new affiliate token (shown once): ${out.token}`);
    return 0;
  }

  if (sub === "payout") {
    const { status, json: out } = await apiCall(args, "POST", "/api/affiliate/v1/payout");
    if (status !== 200) throw new Error(String(out.error ?? `HTTP ${status}`));
    const p = out.payout as Record<string, unknown>;
    console.log(json ? JSON.stringify(out, null, 2) : `sent $${Number(p.amount).toFixed(2)} ${p.tx ? `tx ${p.tx}` : `(${p.status})`}`);
    return 0;
  }

  if (sub === "programs") {
    const action = args.positional[1];
    if (action === "add") {
      const url = args.positional[2];
      if (!url) throw new Error("Usage: crawlproof affiliate programs add <merchant-url>");
      const { status, json: out } = await apiCall(args, "POST", "/api/affiliate/v1/programs", { url });
      if (status !== 201) throw new Error(String(out.error ?? `HTTP ${status}`));
      if (json) process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
      else {
        console.log(`${out.merchant} at ${out.origin} (${out.verified ? "verified" : "claimed"})`);
        for (const p of out.programs as Array<Record<string, unknown>>) console.log(`  ${p.id}: ${p.title} [${p.approval}]`);
        for (const w of out.warnings as string[]) console.log(`  warning: ${w}`);
      }
      return 0;
    }
    const { status, json: out } = await apiCall(args, "GET", "/api/affiliate/v1/programs");
    if (status !== 200) throw new Error(String(out.error ?? `HTTP ${status}`));
    if (json) process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
    else {
      const rows = out.programs as Array<Record<string, unknown>>;
      if (!rows.length) console.log("no programs read yet: crawlproof affiliate programs add <merchant-url>");
      for (const p of rows) {
        const pays = (p.pays as Array<{ event: string; kind: string; value: number; months?: number }>)
          .map((x) => `${x.kind === "percent" ? `${x.value}%` : `$${x.value}`}/${x.event}${x.months ? `×${x.months}mo` : ""}`)
          .join(" ");
        console.log(`${String(p.origin).replace(/^https?:\/\//, "").padEnd(28)} ${String(p.id).padEnd(14)} ${pays.padEnd(24)} window ${p.window ?? "?"}d hold ${p.hold_days ?? "?"}d  ${p.approval}${p.verified ? "" : "  (claimed)"}`);
      }
    }
    return 0;
  }

  if (sub === "join") {
    if (!args.positional[1]) throw new Error("Usage: crawlproof affiliate join <merchant-url> [--program=id] [--code=yours]");
    const { status, json: out } = await apiCall(args, "POST", "/api/affiliate/v1/programs/join", affiliateJoinBodyFromArgs(args));
    if (status !== 200 && status !== 201) throw new Error(String(out.error ?? `HTTP ${status}`));
    const j = out.join as Record<string, unknown>;
    console.log(json ? JSON.stringify(out, null, 2) : `${out.existing ? "already joined" : "joined"} ${j.origin} ${j.program}: ${j.status}${j.link ? `\nlink ${j.link}` : ""}`);
    return 0;
  }

  if (sub === "joined") {
    if (args.flags.sync) {
      const { json: list } = await apiCall(args, "GET", "/api/affiliate/v1/joined");
      for (const j of (list.joined as Array<Record<string, unknown>>) ?? []) await apiCall(args, "POST", `/api/affiliate/v1/joined/${j.id}/sync`);
    }
    const { status, json: out } = await apiCall(args, "GET", "/api/affiliate/v1/joined");
    if (status !== 200) throw new Error(String(out.error ?? `HTTP ${status}`));
    if (json) process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
    else {
      const rows = out.joined as Array<Record<string, unknown>>;
      if (!rows.length) console.log("no programs joined yet: crawlproof affiliate join <merchant-url>");
      for (const j of rows) {
        const bal = (j.ledger as { balance?: Record<string, number> } | null)?.balance;
        console.log(`${String(j.origin).replace(/^https?:\/\//, "").padEnd(28)} ${String(j.program).padEnd(14)} ${String(j.status).padEnd(8)} ${bal ? `pending $${bal.pending.toFixed(2)} approved $${bal.approved.toFixed(2)} paid $${bal.paid.toFixed(2)}` : "no ledger yet"}${j.link ? `  ${j.link}` : ""}`);
      }
    }
    return 0;
  }

  throw new Error(`unknown affiliate command: ${sub}. One of link, ledger, pay, payout, webhook, token, programs, join, joined.`);
}

function help() {
  console.log(`crawlproof — AEO audit CLI (stub)

USAGE
  crawlproof <command> [args]

COMMANDS
  audit <url> [--engine=rule|claude] [--format=markdown|json]
      Run an AEO audit on a URL and print the report to stdout.
      --engine=rule    (default) local rule-based engine, no API calls
      --engine=claude  Claude Sonnet 4.6 with web_search + web_fetch
      --format         markdown (default) or json

  batch <domains.csv> [--source outreach|ranking] [--out results.csv] [--timeout 30]
      Admin: audit every domain in the CSV's first column and write
      domain,score,top_issue,report_url. Report links carry ?src=<source>.
  batch status <batch_id> [--out results.csv]
      Admin: re-read a batch's results.
  ranking publish --slug <slug> --title "..." --list "..." --method "..." --batch <id>
      Admin: publish a batch as a public ranking at /rankings/<slug>.

  report <share-token>
      Fetch a public report by share-token from production.
      Override with CRAWLPROOF_SITE_URL.

  sweep [--target=scheduled-audits|autoblog|perf-reports]
      Force a cron sweep to run now. --target=scheduled-audits (default)
      fires /api/cron/scheduled-audits; --target=autoblog fires
      /api/cron/lx-autoblog; --target=perf-reports fires
      /api/cron/perf-reports. Useful for testing without waiting for the
      hourly pg_cron tick. Requires CRON_SECRET. Override host with
      CRAWLPROOF_SITE_URL.

  track --project=<uuid> [--event=<name>] [--url=<href>] [--target=<label>] [--referrer=<href>]
      Send a stats event to /api/track without the browser script.
      Defaults --event to "pageview". Project id can also come from
      CRAWLPROOF_PROJECT. Override host with CRAWLPROOF_SITE_URL.

  ads create <url> [--name=N] [--budget=CENTS] [--bid=CREDITS] [--trending]
            [--topics=a,b] [--draft] [--json]
      Run an ad campaign for a URL: CrawlProof reads the page, writes the
      creatives and starts serving (active unless --draft). A URL that
      already has a live campaign gets that campaign back. Needs an API
      token (CRAWLPROOF_TOKEN, from Social → API tokens).
      --trending prefers this campaign on pages whose subject is what
      people are asking about right now, and earns 90 days during which
      every click is billed at $0.00 (the rate after that is $0.02/click).

${EMAIL_TRACKING_USAGE}
  ads trends [--window=7] [--limit=20] [--stale] [--json]
      What is trending, highest score first, with how many separate
      parties used each subject this window and last. --stale shows a
      list too old to steer delivery instead of hiding it.

  ads trending <ref-or-id> on|off [--topics=a,b] [--json]
      Turn trending targeting on or off for a campaign. Turning it on is
      what grants the 90 days, once; turning it off later does not take
      the remaining days away.

  ads list [--limit=20] [--json]
      Your campaigns, newest first.

  ads show <ref-or-id> [--json]
      One campaign with its delivery: impressions, clicks, spend, the
      visits the tracker attributed to it on your own sites, and the days
      left on its promo.

  ads video [--days=7] [--side=campaigns|slots|both] [--json]
      The pre-roll funnel: breaks filled, breaks that actually started
      playing, quartiles, completions. A fill is not a view — the gap
      between fills and starts is ads that were chosen and never seen.
      Reporting needs the player to send playback events; the drop-in
      helper at crawlproof.com/preroll.js does it for you.

  ads pause <ref-or-id> | ads resume <ref-or-id> | ads budget <ref-or-id> <cents>
      Change a campaign in place. A ref looks like crawlproof-ad-144.

  ads bid <ref-or-id> auto|<credits>
      Bids are automatic by default: a pacing controller sets each campaign's
      bid from its daily budget and its delivery, hourly. "auto" hands a
      campaign back to it; a number keeps that bid until you say otherwise.
      "ads show" prints the bid, who set it, and its recent history.

  ads delete <ref-or-id> --yes
      Remove it, metering included. Pause keeps the history.

  affiliate [link] [--json]
      Your affiliate link, code, profile URL, terms and balances in the
      program CrawlProof runs (30% of a purchase within 30 days of a click,
      paid in USDC on Polygon after a 30-day hold). Needs an API token.

  affiliate ledger [--since=ISO] [--json]
      Every conversion with its status, hold and reason, and every payout
      with its tx. The same rows a third party reads with an oa_ token.

  affiliate pay --address 0x… | affiliate payout
      Set where the money goes; send the approved balance now.

  affiliate webhook <https-url> | affiliate webhook --clear
      Where conversion, reversal and payout events are POSTed (signed).

  affiliate token --yes
      A new oa_ ledger token, shown once; the old one stops at once.

  affiliate programs [add <merchant-url>] [--json]
      The directory of other merchants' OpenAffiliate programs, read from
      each merchant's own /.well-known/openaffiliate.json; add one by URL.

  affiliate join <merchant-url> [--program=id] [--code=yours] [--json]
      Join a merchant's program with your CrawlProof profile and pay address.

  affiliate joined [--sync] [--json]
      The programs you have joined elsewhere, with their last ledger read.

  slots create <site> [--placement=inline] [--format=text_link] [--formats=a,b] [--inactive] [--no-tracking] [--json]
      A publisher slot on a site you own, named by hostname or URL. The
      site's project is found or created with the stats tracker on, and
      the output is the two tags to paste before </body>.

  slots wallets [sync] [--json]
      Read or sync global wallets using your existing CoinPay CLI session.
  slots list [--json]
      Your slots.

  stats [site] [--range=1h|4h|1d|1w|1m] [--who=humans|bots|all] [--json]
      Who arrived and from where: sources, referrers and top pages. Defaults
      to the last day and humans only, because a launch is invisible inside a
      month of crawler traffic. The site is a hostname, a project id or a
      project name; with one project it can be left out. Needs an API token.
      Lists declared actors seen on the site when there are any.

${ACTORS_USAGE}
  dashboard [--range=1h|4h|1d|1w|1m] [--who=humans|bots|all] [--interval=60]
            [--sites=a.com,b.com] [--sort=score|visitors|pageviews]
            [--concurrency=8] [--no-coinpay] [--json]
      A live terminal dashboard of what the fleet costs and what it returns:
      traffic across every site you own, ad delivery, and — when a CoinPay
      merchant session is on the box — the bank feed behind it. Five screens:
      ROI, Traffic, Ads, Money, Spend. Needs an API token and a terminal;
      --json prints the same snapshot for a script. Aliases: roi, tui.

      On Traffic, ↑/↓ pick a property and Enter (or a click) opens it: that
      domain's traffic and money on their own, with its risk-to-viral score
      broken into the parts it was built from. Esc / ← / 2 comes back, s
      cycles the order. The score is
        100 × viral × (1 − risk/2), viral = momentum .40 + discovery .30 +
        humanity .20 + money .10, risk = volatility .40 + concentration .30 +
        bot dependence .20 + unmonetised .10.
      A component with no data is dropped, not counted as zero; ~ marks a
      sample under 25 human visits.

  rating [check|list|add|show|set|update|remove|leaderboard] [--json]
      Domain rating tracker: 'check <domain>' reads any domain now; 'add'
      tracks it daily with change alerts (6 domains free, then 1 credit per
      domain per 30 days). 'set <domain> --goal 40 --listed on' sets a goal
      and the public leaderboard listing. Needs an API token.

  backlinks [search|list|add|set|delete|verify|orders|deliver|balance] [--json]
      Backlink marketplace: 'add sites.txt --link 50 --post 120' lists a whole
      file, 'set --all --percent 10' reprices everything, 'delete --all
      --state paused --yes' clears out. Needs an API token.

  intent [watches|create|run|leads|reply|status] [--json]
      Buyer intent: people asking for what you sell on Reddit, HN, Stack
      Exchange, X, LinkedIn and review sites, ranked hot / worth engaging /
      monitor. 'leads --csv' exports; 'reply <lead>' drafts a reply you post
      yourself. Needs an API token.

  redeem <CR-XXXX-XXXX-XXXX-XXXX> [--json]
      Redeem a credit code someone gave you; the scan credits land on your
      balance. Needs an API token.

  invites [list|create [--note N]|accept <INV-…>|revoke <id>] [--json]
      Your scarce invites (3 per account). When a new account joins on one and
      confirms its email, you each get bonus scan credits. Needs an API token.

  webhooks [list|create <url>|get|update|delete|test|secret|rotate <id>|deliveries [<id>]|retry <delivery-id>]
           [--site <domain|id>] [--events a,b] [--description D] [--json]
      Webhook endpoints for an autoblog site (/api/v1/webhooks): every published
      post goes to each as a signed CloudEvent. Needs an API token.

  help
      Print this message.

ENV
  ANTHROPIC_API_KEY      Required for --engine=claude.
  CRAWLPROOF_SITE_URL    Override the API base URL for 'report', 'sweep', 'track', 'ads' and 'slots'.
  CRAWLPROOF_PROJECT     Default project UUID for 'track'.
  keys status|unlock|lock   Your sealed-key state; unlock (--ttl 8h, max 7d) so
                         scheduled posts run. Passphrase: prompt or CRAWLPROOF_KEY_PASSPHRASE.
  CRAWLPROOF_TOKEN       API token (crp_…) for 'ads', 'slots', 'affiliate', 'stats',
                         'redeem', 'invites', 'webhooks' and 'dashboard'; --token overrides. Falls back to the
                         'token' field of ~/.crawlproof.json.
  COINPAY_SESSION_TOKEN  CoinPay merchant JWT for the money half of
                         'dashboard'. Defaults to jwtToken in ~/.coinpay.json,
                         which 'coinpay auth login' writes.
  COINPAY_API_URL        CoinPay API base (default https://coinpayportal.com/api).
  CRON_SECRET            Required for 'sweep'.

EXAMPLES
  crawlproof audit https://crawlproof.com
  crawlproof audit https://example.com --engine=claude --format=json > report.json
  crawlproof report r-ceiZSv2VnqypqUfjLwtrV0
  CRAWLPROOF_SITE_URL=http://localhost:3000 crawlproof sweep
  CRAWLPROOF_SITE_URL=http://localhost:3000 crawlproof sweep --target=autoblog
  crawlproof track --project=ac4e0a7d-... --event=signup --target=hero_cta
  CRAWLPROOF_TOKEN=crp_... crawlproof ads create https://nichedb.dev --name "NicheDB"
  CRAWLPROOF_TOKEN=crp_... crawlproof slots create nichedb.dev
  CRAWLPROOF_TOKEN=crp_... crawlproof dashboard --range=1w
  CRAWLPROOF_TOKEN=crp_... crawlproof dashboard --json | jq .roi.derived
  CRAWLPROOF_TOKEN=crp_... crawlproof dashboard --json | jq '.sites[] | {site, score: .score.score}'
`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  try {
    switch (args.command) {
      case "audit":
        return await cmdAudit(args);
      case "report":
        return await cmdReport(args);
      case "sweep":
        return await cmdSweep(args);
      case "track":
        return await cmdTrack(args);
      case "ads":
        return await cmdAds(args);
      case "email-tracking":
        return await runEmailTracking(args.positional, args.flags as Record<string, string | boolean>, (method, path) => apiCall(args, method, path), {
      write: (line: string) => process.stdout.write(`${line}\n`),
      error: (line: string) => console.error(line),
      isTTY: Boolean(process.stdout.isTTY),
    });
      case "slots":
        return await cmdSlots(args);
      case "affiliate":
        return await cmdAffiliate(args);
      case "stats":
        return await cmdStats(args);
      case "actors":
        return await runActors(args.positional, args.flags as Record<string, string | boolean>, (method, path, body) => apiCall(args, method, path, body), {
          write: (line: string) => process.stdout.write(`${line}\n`),
          error: (line: string) => console.error(line),
        }, { base: apiBase(args) });
      case "redeem":
        return await runRedeem(args.positional, args.flags as Record<string, string | boolean>, (method, path, body) => apiCall(args, method, path, body), {
          write: (line: string) => process.stdout.write(`${line}\n`),
          error: (line: string) => console.error(line),
        });
      case "rating": {
        const { runRating } = await import("../lib/rating/cli");
        return await runRating(args.positional, args.flags as Record<string, string | boolean>, (method, path, body) => apiCall(args, method, path, body), {
          write: (line: string) => process.stdout.write(`${line}\n`),
          error: (line: string) => console.error(line),
        });
      }
      case "backlinks": {
        const { runBacklinks } = await import("../lib/backlinks/cli");
        const { existsSync } = await import("node:fs");
        return await runBacklinks(args.positional, args.flags as Record<string, string | boolean>, (method, path, body) => apiCall(args, method, path, body), {
          write: (line: string) => process.stdout.write(`${line}\n`),
          error: (line: string) => console.error(line),
        }, (source) => (source === "-" ? readFileSync(0, "utf8") : existsSync(source) ? readFileSync(source, "utf8") : source));
      }
      case "intent": {
        const { runIntent } = await import("../lib/intent/cli");
        return await runIntent(
          args.positional,
          args.flags as Record<string, string | boolean>,
          (method, path, body) => apiCall(args, method, path, body),
          {
            write: (line: string) => process.stdout.write(`${line}\n`),
            error: (line: string) => console.error(line),
          },
          async (path) => {
            const token = apiToken(args);
            if (!token) throw new Error("No API token. Set CRAWLPROOF_TOKEN or pass --token.");
            const res = await fetch(`${apiBase(args)}${path}`, { headers: { authorization: `Bearer ${token}` } });
            return { status: res.status, text: await res.text() };
          },
        );
      }
      case "invites":
        return await runInvites(args.positional, args.flags as Record<string, string | boolean>, (method, path, body) => apiCall(args, method, path, body), {
          write: (line: string) => process.stdout.write(`${line}\n`),
          error: (line: string) => console.error(line),
        });
      case "keys": {
        const { runKeys } = await import("../lib/sealed/cli");
        return await runKeys(args.positional, args.flags as Record<string, string | boolean>, (method, path, body) => apiCall(args, method, path, body), {
          write: (line: string) => process.stdout.write(`${line}\n`),
          error: (line: string) => console.error(line),
        });
      }
      case "webhooks":
      case "webhook": {
        const { runWebhooks } = await import("../lib/webhooks/cli");
        return await runWebhooks(args.positional, args.flags as Record<string, string | boolean>, (method, path, body) => apiCall(args, method, path, body), {
          write: (line: string) => process.stdout.write(`${line}\n`),
          error: (line: string) => console.error(line),
        });
      }
      case "batch":
      case "ranking": {
        const { runBatch, runRanking } = await import("../lib/batchCli");
        const { writeFileSync } = await import("node:fs");
        const api = (method: "GET" | "POST", path: string, body?: Record<string, unknown>) => apiCall(args, method, path, body);
        const out = { write: (line: string) => process.stdout.write(`${line}\n`), error: (line: string) => console.error(line) };
        const flags = args.flags as Record<string, string | boolean>;
        return args.command === "batch"
          ? await runBatch(args.positional, flags, api, out, {
              read: (p) => readFileSync(p, "utf8"),
              write: (p, s) => writeFileSync(p, s),
            })
          : await runRanking(args.positional, flags, api, out);
      }
      case "dashboard":
      case "roi":
      case "tui":
        return await cmdDashboard(args);
      case "help":
      case "--help":
      case "-h":
        help();
        return 0;
      default:
        console.error(`unknown command: ${args.command}`);
        help();
        return 2;
    }
  } catch (err) {
    console.error(`error: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

// Only auto-execute when invoked directly (not when imported by tests).
const invokedAs = process.argv[1] ?? "";
if (invokedAs.endsWith("/cli/index.ts") || invokedAs.endsWith("cli/index.js")) {
  main().then((code) => process.exit(code ?? 0));
}

export { main };

