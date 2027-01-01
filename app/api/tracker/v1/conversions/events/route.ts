// POST { site, events: [{ id, decision, type }] } from the browser module. Counting
// only: nothing here can create, settle or refund an order. Anything that is not
// exactly a view, click or dismissal of the caller's own decision is dropped.
import type { NextRequest } from "next/server";
import { z } from "zod";
import { isBot, nothing, parseJson, preflight, projectFlags, readBody, siteId, tooMany } from "@/lib/conversions/http";
import { hostVerdict, originHost, snapshot } from "@/lib/conversions/config";
import { serviceClient } from "@/lib/supabase/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const OPTIONS = (req: NextRequest) => preflight(req);

const schema = z.object({
  site: siteId,
  events: z.array(z.object({ id: z.string().min(8).max(80), decision: z.guid(), type: z.enum(["offer_view", "offer_click", "dismiss"]) })).min(1).max(10),
});

export async function POST(req: NextRequest) {
  if (isBot(req) || tooMany(req, "cv-events", 120)) return nothing(req);
  const p = schema.safeParse(parseJson(await readBody(req, 8192)));
  if (!p.success) return nothing(req);
  const v = hostVerdict(await snapshot(), p.data.site, originHost(req.headers.get("origin")), await projectFlags(p.data.site));
  // A card that was on screen when the host was paused still gets its click counted.
  if (!v.ok && !/paused/.test(v.reason)) return nothing(req);
  const db = serviceClient();
  for (const e of p.data.events)
    await db.rpc("cv_record_event", { p_project: p.data.site, p_event_id: e.id, p_decision: e.decision, p_type: e.type, p_reason: null });
  return nothing(req);
}
