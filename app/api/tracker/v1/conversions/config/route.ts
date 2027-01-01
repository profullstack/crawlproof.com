// GET ?site=<project id> -> { v, enabled, mode, routes, asset } for the calling host.
// Small, public and cached five minutes in the browser, which is also how long a
// pause can take to reach an open page.
import { NextResponse, type NextRequest } from "next/server";
import { CONFIG_VERSION } from "@/packages/conversions/src/core";
import { ASSET_HASH } from "@/lib/conversions/asset.generated";
import { hostVerdict, originHost, snapshot } from "@/lib/conversions/config";
import { cors, fail, preflight, projectFlags, siteId } from "@/lib/conversions/http";
import { serviceClient } from "@/lib/supabase/service";
import { shouldRunEvery } from "@/lib/tracker/ingest-guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const OPTIONS = (req: NextRequest) => preflight(req);

export async function GET(req: NextRequest) {
  const site = req.nextUrl.searchParams.get("site") ?? "";
  if (!siteId.safeParse(site).success) return fail(400, "site is required", cors(req));
  const headers = { ...cors(req), "cache-control": "public, max-age=300" };
  const host = originHost(req.headers.get("origin"));
  const s = await snapshot();
  const v = hostVerdict(s, site, host, await projectFlags(site));
  if (!v.ok) return NextResponse.json({ v: CONFIG_VERSION, enabled: false, reason: v.reason }, { headers });
  if (shouldRunEvery(`cv-load:${host}`, 10 * 60_000)) {
    const at = new Date().toISOString(), db = serviceClient();
    void Promise.all([
      db.from("projects").update({ conversions_last_load_at: at }).eq("id", site),
      db.from("cv_hosts").update({ last_health_at: at }).eq("host", host!),
    ]).catch(() => {});
  }
  // Only routes some live offer uses: a host with rules but nothing to offer
  // loads no module at all.
  const live = new Set(s.offers.filter((o) => o.hosts.includes(v.host.host)).flatMap((o) => o.routes));
  const routes = v.host.routes.filter((r) => live.has(r.key));
  return NextResponse.json({ v: CONFIG_VERSION, enabled: routes.length > 0, mode: v.host.mode, routes, asset: `v1.${ASSET_HASH}.js` }, { headers });
}
