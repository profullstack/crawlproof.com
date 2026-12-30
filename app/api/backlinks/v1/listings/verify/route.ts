// GET  your verification token and the ways to use it
// POST { ids | all: true, q?, state? }  check up to 60 unverified sites now
import { type NextRequest } from "next/server";
import { readBody, withUser } from "@/lib/backlinks/http";
import { parseSelection, verifyNow, verifyToken } from "@/lib/backlinks/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(req: NextRequest) {
  return withUser(req, async (user) => {
    const token = await verifyToken(user.id);
    return {
      token,
      dns: { type: "TXT", name: "_crawlproof.<your-domain>", value: `crawlproof-verify=${token}` },
      file: { path: "/.well-known/crawlproof-verify.txt", content: token },
      meta: `<meta name="crawlproof-verify" content="${token}">`,
      note: "Any one is enough. Sites already running the CrawlProof stats tag of one of your projects verify on their own.",
    };
  });
}
export async function POST(req: NextRequest) {
  return withUser(req, async (user) => verifyNow(user.id, parseSelection(await readBody(req))));
}
