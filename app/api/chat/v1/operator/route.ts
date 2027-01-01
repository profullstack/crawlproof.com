// The operator side of one chat, behind its private link (/chat/<token>).
// The token travels in the Authorization header, never in this URL.
//
// GET  ?after=<id>                        ->  { code, status, site, ..., messages }
// POST { message, after } | { close: true }  ->  the same, after the change

import { NextRequest, NextResponse } from "next/server";
import { allow, clientIpHash, readJson, s } from "@/lib/chat/http";
import { closeConversation, humanReply, siteDomain, siteName } from "@/lib/chat/service";
import { ChatError, listMessages, loadChatProject, openOperatorConversation } from "@/lib/chat/store";

export const runtime = "nodejs";

// No CORS headers on purpose: only our own page calls this.
const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "cache-control": "no-store" } });

const bearer = (req: NextRequest) => (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");

async function view(token: string, after: number) {
  const c = await openOperatorConversation(token);
  const p = await loadChatProject(c.project_id);
  return {
    code: c.code,
    status: c.status,
    site: p ? (siteDomain(p) ?? siteName(p)) : "",
    pageUrl: c.page_url,
    visitorName: c.visitor_name,
    visitorContact: c.visitor_contact,
    messages: await listMessages(c.id, after),
  };
}

function failed(e: unknown) {
  if (e instanceof ChatError) return reply({ error: e.message }, e.status);
  console.error("[chat] operator", e);
  return reply({ error: "something went wrong" }, 500);
}

export async function GET(request: NextRequest) {
  try {
    if (!allow(`chat:op:${clientIpHash(request)}`, 600, 10 * 60_000)) throw new ChatError(429, "slow down a little");
    return reply(await view(bearer(request), Number(request.nextUrl.searchParams.get("after")) || 0));
  } catch (e) {
    return failed(e);
  }
}

export async function POST(request: NextRequest) {
  try {
    if (!allow(`chat:op:${clientIpHash(request)}`, 600, 10 * 60_000)) throw new ChatError(429, "slow down a little");
    const body = await readJson(request);
    const c = await openOperatorConversation(bearer(request));
    if (body.close === true) await closeConversation(c);
    else await humanReply(c, s(body.message), "link");
    return reply(await view(c.operator_token, Number(body.after) || 0));
  } catch (e) {
    return failed(e);
  }
}
