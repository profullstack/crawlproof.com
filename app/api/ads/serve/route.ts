// Public ad fill endpoint. The /ad.js tag calls this with a slot id + desired
// format and renders the returned HTML inside an isolated iframe. Metering
// (impression insert) happens server-side in serveAd. Best-effort: any failure
// returns an empty fill so the host page is never affected.

import { NextRequest, NextResponse } from "next/server";
import { serveAd, isAdFormat } from "@/lib/ads/serve";
import { serviceClient } from "@/lib/supabase/service";
import { recordDecision } from "@/lib/ads/video/decisions";
import { bannerBeaconScript, injectBannerBeacon } from "@/lib/ads/video/bannerBeacon";
import { env } from "@/lib/env";
import { clientIpFromHeaders, lookupGeo } from "@/lib/tracker/geo";
import { parseDevice } from "@/lib/tracker/device";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function cors(request: Request): Record<string, string> {
  const origin = request.headers.get("origin");
  return {
    "access-control-allow-origin": origin ?? "*",
    "access-control-allow-methods": "GET, OPTIONS",
    "access-control-allow-headers": "content-type",
    "cache-control": "no-store",
    vary: "Origin",
  };
}

export function OPTIONS(request: NextRequest) {
  return new NextResponse(null, { status: 204, headers: cors(request) });
}

export async function GET(request: NextRequest) {
  const headers = cors(request);
  try {
    const url = new URL(request.url);
    const slotId = url.searchParams.get("slot");
    const format = url.searchParams.get("format");
    const visitorId = url.searchParams.get("v");
    // What the tag measured on the publisher's page. Anything other than
    // light/dark (including absent) defers to the slot's stored default.
    const theme = url.searchParams.get("theme");
    // Width of the container the tag measured, so serving can decline to send a
    // unit that cannot fit it. Absent on older tags — serveAd then honours the
    // requested format unchanged.
    const width = Number(url.searchParams.get("w"));
    // Pin the presentation instead of rotating. Absent on every embed installed
    // to date, which is the default and the point: the medium is the server's
    // choice unless a publisher takes it back.
    const media = url.searchParams.get("media");
    if (!slotId || !isAdFormat(format)) {
      return NextResponse.json({ ok: false }, { status: 200, headers });
    }

    // Home or pricing page: no ad on a slot kept to inner pages.
    if (url.searchParams.get("entry") === "1") {
      const { data: slot } = await serviceClient()
        .from("ad_slots")
        .select("inner_pages_only")
        .eq("id", slotId)
        .maybeSingle();
      if (slot?.inner_pages_only) return NextResponse.json({ ok: false }, { status: 200, headers });
    }

    const ip = clientIpFromHeaders(request.headers);
    const geo = await lookupGeo(ip).catch(() => null);
    const device = parseDevice(request.headers.get("user-agent")).deviceType;

    const fill = await serveAd(slotId, format, {
      visitorId,
      ip,
      country: geo?.countryCode ?? null,
      device,
      theme,
      width: Number.isFinite(width) && width > 0 ? width : null,
      media,
    });

    if (!fill) return NextResponse.json({ ok: false }, { status: 200, headers });

    // Playback measurement, on the two media that have any. The tag grants this
    // frame allow-scripts for exactly these, so the beacon has somewhere to run;
    // every other medium gets the markup untouched and a script-free sandbox.
    let html = fill.html;
    if (fill.media === "video" || fill.media === "audio") {
      const decisionId = await recordDecision(serviceClient(), {
        slotId,
        // A display unit is drawn once and a reload is a genuinely new
        // impression, so the fill is its own session.
        sessionId: crypto.randomUUID(),
        placement: "in_banner",
        kind: fill.media === "audio" ? "audio" : "video",
        surface: "web",
        fill,
        assetRevision: null,
      });
      // Unmeasurable is not unservable: no decision, no script, same ad.
      if (decisionId) {
        html = injectBannerBeacon(html, bannerBeaconScript(decisionId, env.siteUrl));
      }
    }

    return NextResponse.json(
      {
        ok: true,
        impressionId: fill.impressionId,
        html,
        clickUrl: fill.clickUrl,
        // What was actually served, which is not always what was asked for —
        // the tag sizes its iframe from this.
        format: fill.creative.format,
        // Which medium the rotation drew. The tag reads it to grant the frame
        // autoplay permission only when there is something to play, and it is
        // what makes the rotation visible in a browser's network tab instead of
        // only in the impressions table.
        media: fill.media,
      },
      { status: 200, headers },
    );
  } catch {
    return NextResponse.json({ ok: false }, { status: 200, headers });
  }
}
