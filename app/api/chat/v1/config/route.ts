// Chat plugin config for /stats.js and /chat.js.
// GET /api/chat/v1/config?site=<project_id>  ->  { enabled, title, greeting, ... }
//
// stats.js asks once per browser per hour (cache headers), so a site with the
// module off costs one cached request. Unknown or disabled projects answer
// { enabled: false }, never a 404, so the failure mode is "no bubble".

import { NextRequest } from "next/server";
import { chatLive, loadChatProject } from "@/lib/chat/store";
import { publicChatConfig } from "@/lib/chat/service";
import { json, preflight } from "@/lib/chat/http";

export const runtime = "nodejs";

export function OPTIONS() {
  return preflight();
}

export async function GET(request: NextRequest) {
  const site = request.nextUrl.searchParams.get("site") ?? "";
  const p = await loadChatProject(site).catch(() => null);
  if (!chatLive(p)) {
    return json({ enabled: false }, 200, { "cache-control": "public, max-age=3600, s-maxage=3600" });
  }
  return json(publicChatConfig(p), 200, { "cache-control": "public, max-age=300, s-maxage=300" });
}
