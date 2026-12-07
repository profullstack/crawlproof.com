// Domain Rating tracker tools for the CrawlProof MCP server. Scoped to the caller.

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { RATING_ADVANCED_CREDITS, RATING_FREE_DOMAINS, RATING_PERIOD_DAYS } from "@/lib/rating/core";
import { RatingError, addTrack, checkDomain, getTrack, leaderboard, listTracks, removeTrack, updateTrack } from "@/lib/rating/store";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function getUserId(extra: any): string {
  const info = extra?.authInfo;
  const uid = info?.extra?.userId ?? info?.clientId;
  if (!uid || typeof uid !== "string") throw new Error("Unauthenticated.");
  return uid;
}
function text(s: unknown) {
  return { content: [{ type: "text" as const, text: typeof s === "string" ? s : JSON.stringify(s, null, 2) }] };
}
async function guard(fn: () => Promise<unknown>) {
  try {
    return text(await fn());
  } catch (err) {
    return text(`Error: ${err instanceof RatingError || err instanceof Error ? err.message : String(err)}`);
  }
}

const PRICE = `${RATING_FREE_DOMAINS} domains free; more domains and advanced tracking cost ${RATING_ADVANCED_CREDITS} credit per domain per ${RATING_PERIOD_DAYS} days`;

export function registerRatingTools(server: McpServer): void {
  server.registerTool(
    "check_domain_rating",
    {
      description:
        "The rating of any domain right now: Domain Rating by Ahrefs when available (show the returned attribution next to it), CrawlProof's open rating out of 100, the Tranco traffic rank, and how many Wikipedia articles, Hacker News stories and GitHub repositories link to it. Free.",
      inputSchema: { domain: z.string().describe("A domain or URL, e.g. example.com") },
    },
    async (args, extra) => guard(() => checkDomain(args.domain, { ownerId: getUserId(extra) })),
  );

  server.registerTool(
    "list_rating_domains",
    {
      description: "The domains the caller tracks, each with its rating, 7-day and 30-day change, Tranco rank, goal and daily history.",
      inputSchema: {},
    },
    async (_a, extra) => guard(() => listTracks(getUserId(extra))),
  );

  server.registerTool(
    "track_rating_domain",
    {
      description: `Start tracking a domain's rating daily, with an email when it changes (${PRICE}, spent from the caller's credit balance, trial credits first).`,
      inputSchema: {
        domain: z.string(),
        advanced: z.boolean().optional().describe("Charge one period now for link evidence, milestones and the public listing."),
      },
    },
    async (args, extra) => guard(() => addTrack(getUserId(extra), args.domain, { advanced: args.advanced })),
  );

  server.registerTool(
    "get_rating_domain",
    {
      description: "One tracked domain: a year of daily history and, for advanced domains, the Wikipedia, Hacker News and GitHub pages that link to it.",
      inputSchema: { domain: z.string() },
    },
    async (args, extra) => guard(() => getTrack(getUserId(extra), args.domain)),
  );

  server.registerTool(
    "update_rating_domain",
    {
      description: `Change a tracked domain: its goal, change alerts, public leaderboard listing, or tier. Moving to advanced spends ${RATING_ADVANCED_CREDITS} credit for ${RATING_PERIOD_DAYS} days unless a period is already paid; listing needs advanced. remove=true stops tracking.`,
      inputSchema: {
        domain: z.string(),
        tier: z.enum(["basic", "advanced"]).optional(),
        goal: z.number().int().min(1).max(100).nullable().optional(),
        notify: z.boolean().optional(),
        listed: z.boolean().optional(),
        remove: z.boolean().optional(),
      },
    },
    async (args, extra) =>
      guard(async () => {
        const owner = getUserId(extra);
        if (args.remove) {
          await removeTrack(owner, args.domain);
          return { ok: true, removed: args.domain };
        }
        const { domain, remove: _remove, ...patch } = args;
        return updateTrack(owner, domain, patch);
      }),
  );

  server.registerTool(
    "rating_leaderboard",
    {
      description: "Public leaderboard: listed domains ranked by how much their rating grew in the last 30 days.",
      inputSchema: { limit: z.number().int().min(1).max(100).optional() },
    },
    async (args) => guard(() => leaderboard(args.limit ?? 20)),
  );
}
