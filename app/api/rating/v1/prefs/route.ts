// GET   /api/rating/v1/prefs    { weekly_recap }
// PATCH /api/rating/v1/prefs    { weekly_recap: boolean }

import type { NextRequest } from "next/server";
import { getPrefs, setPrefs } from "@/lib/rating/store";
import { readJson, withOwner } from "@/lib/rating/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return withOwner(req, (owner) => getPrefs(owner));
}

export async function PATCH(req: NextRequest) {
  return withOwner(req, async (owner) => setPrefs(owner, (await readJson(req)).weekly_recap));
}
