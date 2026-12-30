// Backlink marketplace tools for the CrawlProof MCP server. Scoped to the caller.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { serviceClient } from "@/lib/supabase/service";
import { FEE_RATE, MAX_PASTE_ROWS, RELS } from "@/lib/backlinks/core";
import { createListings, deleteListings, listListings, parseSelection, searchMarket, updateListings, verifyNow, verifyToken, STATES } from "@/lib/backlinks/store";
import { listOrders, orderAction, placeOrder } from "@/lib/backlinks/orders";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function getUserId(extra: any): string {
  const uid = extra?.authInfo?.extra?.userId ?? extra?.authInfo?.clientId;
  if (!uid || typeof uid !== "string") throw new Error("Unauthenticated.");
  return uid;
}
async function guard(fn: () => Promise<unknown>) {
  try {
    return { content: [{ type: "text" as const, text: JSON.stringify(await fn(), null, 2) }] };
  } catch (err) {
    return { content: [{ type: "text" as const, text: `Error: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
  }
}
const cents = z.number().int().nullable().optional();
const fields = {
  link_cents: cents.describe("Link in an existing page, in cents (500 or more). Null stops offering it."),
  post_cents: cents.describe("Publish the buyer's article."),
  written_cents: cents.describe("Write and publish an article."),
  extra_link_cents: cents.describe("Add-on: second link."),
  social_cents: cents.describe("Add-on: social share."),
  niche: z.string().optional(),
  rel: z.enum(RELS).optional(),
  turnaround_days: z.number().int().min(1).max(60).optional(),
};
const selection = {
  ids: z.array(z.string()).optional().describe("Listing ids. Or set all."),
  all: z.boolean().optional().describe("Every listing matching q and state."),
  q: z.string().optional(),
  state: z.enum(STATES).optional(),
};

export function registerBacklinkTools(server: McpServer): void {
  server.registerTool("search_backlink_market", {
    description: "Search sites selling backlinks and blog posts: rating, prices in cents, link type. Owners are verified.",
    inputSchema: { q: z.string().optional(), offer: z.enum(["link", "post", "written"]).optional(), rel: z.enum(RELS).optional(), max: z.number().optional().describe("Max price in dollars"), min_rating: z.number().optional(), sort: z.enum(["rating", "price", "new"]).optional(), page: z.number().optional() },
  }, async (a) => guard(() => searchMarket(a)));
  server.registerTool("list_backlink_listings", {
    description: "The caller's own marketplace listings, 50 a page.",
    inputSchema: { q: z.string().optional(), state: z.enum(STATES).optional(), page: z.number().optional() },
  }, async (a, extra) => guard(() => listListings(getUserId(extra), a)));
  server.registerTool("add_backlink_listings", {
    description: `List sites for sale in bulk from pasted text, up to ${MAX_PASTE_ROWS} lines of "domain[, link, post, written price in dollars][, niche]". defaults fill the rest, in cents. Listings go public once ownership is verified. CrawlProof keeps ${FEE_RATE * 100}% of each order.`,
    inputSchema: { text: z.string(), defaults: z.object(fields).optional(), update_existing: z.boolean().optional() },
  }, async (a, extra) => guard(() => createListings(getUserId(extra), a)));
  server.registerTool("update_backlink_listings", {
    description: "Mass-edit the caller's listings: set fields, change every price by a percentage, pause or resume.",
    inputSchema: { ...selection, set: z.object({ ...fields, status: z.enum(["active", "paused"]).optional() }).optional(), percent: z.number().optional() },
  }, async (a, extra) => guard(() => updateListings(getUserId(extra), parseSelection(a), a.set, a.percent)));
  server.registerTool("delete_backlink_listings", {
    description: "Delete the caller's listings by id, or all that match a filter. Open orders are kept.",
    inputSchema: selection,
  }, async (a, extra) => guard(() => deleteListings(getUserId(extra), parseSelection(a))));
  server.registerTool("verify_backlink_listings", {
    description: "The caller's ownership record (DNS TXT, file or meta tag) and a check of up to 60 unverified sites now.",
    inputSchema: selection,
  }, async (a, extra) => guard(async () => {
    const owner = getUserId(extra);
    const token = await verifyToken(owner);
    return { dns_txt: { name: "_crawlproof.<domain>", value: `crawlproof-verify=${token}` }, ...(await verifyNow(owner, parseSelection(a.ids ? a : { ...a, all: true }))) };
  }));
  server.registerTool("order_backlinks", {
    description: "Order placements on up to 100 sites. Returns a CoinPay checkout link for a person to pay; nothing is charged by this call unless pay_with is balance. Refused if the total is not expect_cents.",
    inputSchema: {
      items: z.array(z.object({ listing_id: z.string(), placement: z.enum(["link", "post", "written"]), addons: z.array(z.enum(["extra_link", "social"])).optional() })).min(1).max(100),
      target_url: z.string(), anchor: z.string(), extra_target_url: z.string().optional(), extra_anchor: z.string().optional(),
      brief: z.string().optional().describe("The article, or a link to it, for a blog post; notes otherwise."),
      expect_cents: z.number().int(), pay_with: z.enum(["coinpay", "balance"]).optional(),
    },
  }, async (a, extra) => guard(async () => {
    const id = getUserId(extra);
    const { data } = await serviceClient().from("profiles").select("email").eq("id", id).maybeSingle();
    return placeOrder({ id, email: data?.email ?? null }, a);
  }));
  server.registerTool("list_backlink_orders", {
    description: "The caller's marketplace orders as seller or buyer.",
    inputSchema: { role: z.enum(["seller", "buyer"]), page: z.number().optional() },
  }, async (a, extra) => guard(() => listOrders(getUserId(extra), a.role, a.page)));
  server.registerTool("update_backlink_order", {
    description: "Move an order on. Seller: publish (article: title line then Markdown; blog-post orders on a connected or hosted blog, defaults to the buyer's brief), deliver (placed_url, checked live) or decline (refunds). Buyer: approve (pays the seller now), dispute (reason), cancel (refunds, after the due date).",
    inputSchema: { order_id: z.string(), action: z.enum(["deliver", "publish", "decline", "approve", "dispute", "cancel"]), placed_url: z.string().optional(), article: z.string().optional(), reason: z.string().optional() },
  }, async (a, extra) => guard(() => orderAction(getUserId(extra), a.order_id, a)));
}
