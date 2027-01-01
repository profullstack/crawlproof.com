// "I bought this and the cashback is missing": a reference and a date. No receipt is
// asked for or stored, and this alone never pays anything.
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { fail, NO_STORE, parseJson, readBody, signedIn, tooMany } from "@/lib/conversions/http";
import { serviceClient } from "@/lib/supabase/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const schema = z.object({ partner: z.string().max(60), reference: z.string().trim().min(1).max(120), date: z.iso.date() });
export async function POST(req: NextRequest) {
  const a = await signedIn(req);
  if (!a.ok) return a.res;
  if (tooMany(req, "cv-missing", 10)) return fail(429, "Slow down a little.");
  const p = schema.safeParse(parseJson(await readBody(req, 2048)));
  if (!p.success || Date.parse(p.data.date) > Date.now()) return fail(400, "partner, reference and a past date are required");
  const { error } = await serviceClient().from("cv_aff_disputes").insert({ user_id: a.userId, partner_id: p.data.partner, reference: p.data.reference, purchased_on: p.data.date });
  if (error?.code === "23505") return NextResponse.json({ ok: true, already: true }, { headers: NO_STORE });
  return error ? fail(error.code === "23503" ? 404 : 500, "Could not record that.") : NextResponse.json({ ok: true }, { status: 201, headers: NO_STORE });
}
