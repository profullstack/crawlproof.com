/**
 * crawlproof.com/studio: Myna Studio, the social media scheduler, served on
 * this hostname. Every request under /studio is relayed to the studio's own
 * server (mynaposter.com/studio, MYNA_STUDIO_UPSTREAM to change it) with
 * x-studio-origin set, so the studio builds its sign-in redirects, invite links
 * and page shell for crawlproof.com. One hostname for the visitor, one studio
 * behind it: accounts, plans and channels are the same on both sites.
 *
 * Only a fixed set of request headers goes upstream (no crawlproof cookies but
 * the studio's own), and the studio's answer comes back with its own security
 * headers and Set-Cookie (scoped to /studio).
 */
import { relayStudio } from "@/lib/studio-relay";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ path?: string[] }> };

async function handle(request: Request, ctx: Ctx): Promise<Response> {
  const { path } = await ctx.params;
  return relayStudio(request, path ?? []);
}

export const GET = handle;
export const HEAD = handle;
export const POST = handle;
export const PATCH = handle;
export const PUT = handle;
export const DELETE = handle;
