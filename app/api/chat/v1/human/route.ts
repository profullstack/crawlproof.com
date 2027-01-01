// "Text a human": hands the conversation to the project's human over SMS.
// POST { site, conversation, token, name?, contact?, message? }  ->  { status, messages }

import { after, NextRequest } from "next/server";
import { allow, clientIpHash, fail, json, preflight, readJson, s } from "@/lib/chat/http";
import { requestHuman, requireLiveProject } from "@/lib/chat/service";
import { ChatError, listMessages, openConversation } from "@/lib/chat/store";

export const runtime = "nodejs";

export function OPTIONS() {
  return preflight();
}

export async function POST(request: NextRequest) {
  try {
    const body = await readJson(request);
    if (!allow(`chat:human:${clientIpHash(request)}`, 5, 60 * 60_000)) {
      throw new ChatError(429, "too many requests for a human, try again later");
    }
    const p = await requireLiveProject(s(body.site));
    const c = await openConversation(p.id, s(body.conversation), s(body.token));
    const { status, notify } = await requestHuman(p, c, {
      name: s(body.name),
      contact: s(body.contact),
      message: s(body.message),
    });
    if (notify) after(notify);
    return json({ conversation: c.id, status, messages: await listMessages(c.id, Number(body.after) || 0) });
  } catch (e) {
    return fail(e);
  }
}
