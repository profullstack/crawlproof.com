// The offer module, at /stats/conversions/v1.<hash>.js. Loaded by /stats.js only on
// a page with an eligible route. The name carries the content hash, so the current
// one is cached for a year; an older page asking for an older name gets today's
// module, briefly cached.
import { ASSET_CODE, ASSET_HASH } from "@/lib/conversions/asset.generated";

export async function GET(_req: Request, { params }: { params: Promise<{ file: string }> }) {
  const m = /^v1\.([0-9a-f]{12})\.js$/.exec((await params).file);
  if (!m) return new Response("not found", { status: 404, headers: { "cache-control": "no-store" } });
  return new Response(ASSET_CODE, {
    headers: {
      "content-type": "application/javascript; charset=utf-8",
      "cache-control": m[1] === ASSET_HASH ? "public, max-age=31536000, immutable" : "public, max-age=300",
      "access-control-allow-origin": "*",
      "cross-origin-resource-policy": "cross-origin",
      "x-content-type-options": "nosniff",
    },
  });
}
