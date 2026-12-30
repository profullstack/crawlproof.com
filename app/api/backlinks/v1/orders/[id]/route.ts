// POST { action, placed_url?, article?, reason? }
//   seller: publish (article? title line then Markdown, on a connected or hosted blog), deliver (placed_url), decline   buyer: approve, dispute (reason), cancel (after the due date)
import { type NextRequest } from "next/server";
import { readBody, withUser } from "@/lib/backlinks/http";
import { orderAction } from "@/lib/backlinks/orders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return withUser(req, async (user) => orderAction(user.id, id, await readBody(req)));
}
