// POST { site, route, slot, entity, session, visitor, dismissed } -> the one offer for
// this session, or nothing. Called once a person is known to be there.
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { CONFIG_VERSION } from "@/packages/conversions/src/core";
import { decide, hostVerdict, originHost, snapshot } from "@/lib/conversions/config";
import { cors, isBot, NO_STORE, nothing, parseJson, preflight, projectFlags, readBody, siteId, tooMany } from "@/lib/conversions/http";
import { sessionHash } from "@/lib/conversions/keys";
import { serviceClient } from "@/lib/supabase/service";
import { parseDevice } from "@/lib/tracker/device";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const OPTIONS = (req: NextRequest) => preflight(req);

const schema = z.object({
  site: siteId,
  route: z.string().regex(/^[a-z0-9_-]{1,60}$/),
  slot: z.string().max(60).nullish(),
  entity: z.string().max(100).nullish(),
  session: z.string().min(8).max(128),
  visitor: z.string().min(8).max(128),
  dismissed: z.array(z.string().max(80)).max(20).default([]),
});

export async function POST(req: NextRequest) {
  if (isBot(req) || tooMany(req, "cv-decision", 60)) return nothing(req);
  const p = schema.safeParse(parseJson(await readBody(req, 4096)));
  if (!p.success) return nothing(req);
  const b = p.data, s = await snapshot();
  const v = hostVerdict(s, b.site, originHost(req.headers.get("origin")), await projectFlags(b.site));
  if (!v.ok || !v.host.routes.some((r) => r.key === b.route)) return nothing(req);
  const d = decide(s, v.host, { route: b.route, slot: b.slot ?? null, entity: b.entity ?? null, visitor: b.visitor, dismissed: b.dismissed });
  const { data, error } = await serviceClient().rpc("cv_decide", {
    p_project: b.site, p_host: v.host.host, p_session: sessionHash(b.site, b.session), p_route: b.route, p_offer: d.offer?.id ?? null,
    p_experiment: d.experiment, p_variant: d.variant, p_mode: v.host.mode, p_outcome: d.outcome, p_reason: d.reason,
    p_device: parseDevice(req.headers.get("user-agent")).deviceType,
  });
  const row = (data as { decision_id: string; decision_variant: string }[] | null)?.[0];
  // Eligibility is written down before anyone is shown anything. If it could not
  // be, show nothing: an impression nobody can count is worse than none.
  if (error || !row || d.outcome !== "eligible" || !d.offer || !d.url) return nothing(req);
  const show = d.show && row.decision_variant === "treatment";
  const o = d.offer;
  return NextResponse.json({
    v: CONFIG_VERSION, decision: row.decision_id, variant: row.decision_variant, show,
    offer: show ? { id: o.id, title: o.title, body: o.body, cta: o.cta, terms: o.terms, url: d.url, sponsored: o.sponsored } : null,
  }, { headers: { ...cors(req), ...NO_STORE } });
}
