// POST /api/intent/v1/autofill   { url }
//
// Render a prospect's own site with the c0mpute browser and draft the fields a
// new watch needs: { name, sells, keywords[], competitors[], sourceUrl }. A
// suggestion to review and edit — it creates nothing. Same auth as the rest of
// /api/intent/v1 (session cookie or `Authorization: Bearer crp_…`).

import type { NextRequest } from "next/server";
import { autofillFromUrl } from "@/lib/intent/autofill";
import { readJson, withOwner } from "@/lib/intent/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  return withOwner(req, async () => {
    const url = String((await readJson(req)).url ?? "");
    const fields = await autofillFromUrl(url);
    return { ok: true, fields };
  });
}
