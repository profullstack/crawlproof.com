// Signed batches from x402 gateways (Node, or a native port): sales, distinct quotes
// and counts. Reporting only. Turning the project's Conversions switch off stops the
// numbers, never the gateway.
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { fail, NO_STORE, parseJson, projectFlags, readBody } from "@/lib/conversions/http";
import { conversionsSecret, gatewayKey } from "@/lib/conversions/keys";
import { MERCHANT_HEADER, SIGNATURE_HEADER, verifyRequest } from "@/packages/conversions/src/server";
import { serviceClient } from "@/lib/supabase/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ACTOR = z.enum(["training", "retrieval", "search", "agent", "ambiguous", "person"]);
const short = (n: number) => z.string().min(1).max(n).regex(/^[\w.:/ +-]+$/);
// A little clock drift is fine; a day in the future or a forgotten month is not.
const at = z.iso.datetime({ offset: true }).refine((v) => { const d = Date.now() - Date.parse(v); return d > -3600_000 && d < 30 * 86400_000; }, "at is out of range");
const common = { at, gatewayVersion: short(40).optional() };
// Unknown fields are dropped here, so something private sent by mistake is never stored.
const event = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("sale"), ...common, ref: short(200), sessionId: short(200).optional(), channel: short(40).optional(),
    source: z.enum(["x402", "checkout", "nano", "other"]), sku: short(80), route: short(60).optional(), actor: ACTOR, network: short(80).optional(), asset: short(80).optional(),
    atomicAmount: z.string().regex(/^\d{1,78}$/).optional(), decimals: z.number().int().min(0).max(36).optional(),
    usdCents: z.number().int().min(0).max(100_000_000).optional(), units: z.number().int().min(1).max(10_000).optional(), unit: short(20).optional(),
    quoteId: short(120).optional(), referralCode: z.string().regex(/^[A-Za-z0-9]{10,32}$/).optional(), fulfillmentId: short(200).optional(),
  }),
  z.object({ type: z.literal("challenge"), ...common, quoteId: short(120), actor: ACTOR, sku: short(80).optional() }),
  z.object({ type: z.literal("refund"), ...common, ref: short(200), usdCents: z.number().int().min(0).max(100_000_000).optional() }),
  z.object({ type: z.literal("fulfilled"), ...common, ref: short(200), fulfillmentId: short(200).optional() }),
  z.object({
    type: z.literal("count"), ...common, metric: z.enum(["free_use", "pass_use", "eligible", "proof", "verified", "failed", "unavailable", "pending"]),
    actor: ACTOR, sku: z.string().max(80).optional(), network: z.string().max(80).optional(), n: z.number().int().min(1).max(10_000_000),
  }),
]);
const schema = z.object({ schema: z.literal(1), batchId: short(120).min(8), events: z.array(event).min(1).max(500) });

export async function POST(req: NextRequest) {
  if (!conversionsSecret()) return fail(503, "conversions are not configured");
  const raw = await readBody(req, 512_000);
  if (raw === null) return fail(413, "body too large");
  const id = req.headers.get(MERCHANT_HEADER) ?? "";
  const db = serviceClient();
  const { data: g, error } = await db.from("cv_gateways").select("id, project_id, key_version").eq("id", id).maybeSingle();
  if (error) return fail(503, "try again");
  if (!g || !verifyRequest(gatewayKey(id, g.key_version as number), id, raw, req.headers.get(SIGNATURE_HEADER))) return fail(401, "bad signature");
  const p = schema.safeParse(parseJson(raw));
  if (!p.success) return fail(400, `invalid batch: ${p.error.issues[0]?.path.join(".")} ${p.error.issues[0]?.message}`);
  // Off means "do not count me". The gateway is told it was received and moves on.
  if (g.project_id && (await projectFlags(g.project_id as string))?.conversions_enabled === false)
    return NextResponse.json({ ok: true, result: "reporting_off" }, { headers: NO_STORE });
  // A browser string at a paywall is not proof of a person: most of these are crawlers
  // wearing one. Only the hosted checkout has somebody typing. The rest is "ambiguous".
  const events = p.data.events.map((ev) => ("actor" in ev && ev.actor === "person" && !(ev.type === "sale" && ev.source === "checkout") ? { ...ev, actor: "ambiguous" as const } : ev));
  const { data, error: e } = await db.rpc("cv_machine_ingest", { p_gateway: id, p_batch: p.data.batchId, p_events: events });
  return e ? fail(503, "not stored, send it again") : NextResponse.json({ ok: true, ...(data as object) }, { headers: NO_STORE });
}
