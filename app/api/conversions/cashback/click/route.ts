// POST { partner, url, channel, country, plan } -> a tracked merchant link for the
// signed-in person. Refused (with the reason) unless the partner has approved it, in
// which case the caller uses the ordinary link and promises nothing.
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { fail, NO_STORE, parseJson, readBody, signedIn, tooMany } from "@/lib/conversions/http";
import { startClick } from "@/lib/conversions/cashback";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const schema = z.object({
  partner: z.string().regex(/^[a-z0-9_-]{1,60}$/), url: z.string().max(2000), channel: z.string().max(60).default("web"),
  country: z.string().regex(/^[A-Z]{2}$/).nullish(), plan: z.string().max(80).nullish(),
});
export async function POST(req: NextRequest) {
  const a = await signedIn(req);
  if (!a.ok) return a.res;
  if (tooMany(req, "cv-click", 30)) return fail(429, "Slow down a little.");
  const p = schema.safeParse(parseJson(await readBody(req, 4096)));
  if (!p.success) return fail(400, "partner and url are required");
  const r = await startClick(a.userId, p.data.partner, { url: p.data.url, channel: p.data.channel, country: p.data.country ?? null, plan: p.data.plan ?? null });
  return r.ok ? NextResponse.json(r, { status: 201, headers: NO_STORE }) : fail(409, r.reason);
}
