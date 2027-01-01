// A referral link: crawlproof.com/go/<code>. Sends the visitor to the destination we
// stored for it, with a one-time token the destination trades for the referral.
// (/r/ was taken: it is the public report link.)
import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/lib/env";
import { isBot, tooMany } from "@/lib/conversions/http";
import { resolveLink } from "@/lib/conversions/links";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const headers = { "cache-control": "no-store", "referrer-policy": "no-referrer", "x-robots-tag": "noindex, nofollow" };
  // A prefetch, a link preview or a crawler is not someone following the link.
  const prefetch = /prefetch|preview/i.test(req.headers.get("sec-purpose") ?? req.headers.get("purpose") ?? "");
  const to = await resolveLink((await params).code, !prefetch && !isBot(req) && !tooMany(req, "cv-go", 30)).catch(() => null);
  return NextResponse.redirect(to ?? env.siteUrl, { status: 302, headers });
}
