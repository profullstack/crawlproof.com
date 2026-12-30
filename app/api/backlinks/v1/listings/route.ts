// Your marketplace listings, in bulk.
//   GET    ?q=&state=live|unverified|unpriced|paused&page=   or ?format=csv for all of them
//   POST   { text | listings: [{url, link_cents, ...}], defaults?, update_existing? }
//   PATCH  { ids | all: true, q?, state?, set: {...}, percent? }
//   DELETE { ids | all: true, q?, state? }
import { type NextRequest } from "next/server";
import { readBody, withUser } from "@/lib/backlinks/http";
import { createListings, deleteListings, exportCsv, listListings, parseSelection, updateListings } from "@/lib/backlinks/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  return withUser(req, async (user) => {
    const p = req.nextUrl.searchParams;
    if (p.get("format") === "csv") {
      return new Response(await exportCsv(user.id), {
        headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="backlink-listings.csv"', "cache-control": "private, no-store" },
      });
    }
    return listListings(user.id, { q: p.get("q"), state: p.get("state"), page: p.get("page") });
  });
}
export async function POST(req: NextRequest) {
  return withUser(req, async (user) => Response.json(await createListings(user.id, await readBody(req)), { status: 201 }));
}
export async function PATCH(req: NextRequest) {
  return withUser(req, async (user) => {
    const body = await readBody(req);
    return updateListings(user.id, parseSelection(body), body.set, body.percent);
  });
}
export async function DELETE(req: NextRequest) {
  return withUser(req, async (user) => deleteListings(user.id, parseSelection(await readBody(req))));
}
