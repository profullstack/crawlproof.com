// The chat widget's message endpoint.
//
// POST { site, conversation?, token?, message, page?, visitor? }
//   Starts a conversation when none is given (returns its id + token, which
//   the widget keeps in localStorage), stores the message, and answers with
//   the messages since `after`. The AI's reply is written after the response;
//   the widget polls GET until it shows up.
// GET ?site&conversation&token&after=<id>  ->  { status, messages }

import { after, NextRequest } from "next/server";
import { allow, clientIpHash, fail, json, preflight, readJson, s } from "@/lib/chat/http";
import { requireLiveProject, visitorMessage } from "@/lib/chat/service";
import { ChatError, MAX_BODY, createConversation, listMessages, openConversation } from "@/lib/chat/store";

export const runtime = "nodejs";

export function OPTIONS() {
  return preflight();
}

export async function POST(request: NextRequest) {
  try {
    const body = await readJson(request);
    const message = s(body.message).trim();
    if (!message) throw new ChatError(400, "message is required");
    if (message.length > MAX_BODY) throw new ChatError(413, `message is over ${MAX_BODY} characters`);
    const ipHash = clientIpHash(request);
    if (!allow(`chat:msg:${ipHash}`, 30, 10 * 60_000)) throw new ChatError(429, "slow down a little");

    const p = await requireLiveProject(s(body.site));
    let token = s(body.token);
    let conversation = s(body.conversation)
      ? await openConversation(p.id, s(body.conversation), token)
      : null;
    if (!conversation) {
      if (!allow(`chat:new:${ipHash}`, 10, 60 * 60_000)) throw new ChatError(429, "too many new chats");
      const made = await createConversation(p.id, {
        visitorId: s(body.visitor) || null,
        pageUrl: s(body.page) || null,
        ipHash,
      });
      conversation = made.conversation;
      token = made.token;
    }
    if (conversation.status === "closed") throw new ChatError(409, "this conversation is closed, start a new one");

    const { answer, notify } = await visitorMessage(p, conversation, message, body.ctx);
    if (answer) after(answer);
    if (notify) after(notify);
    const afterId = Number(body.after) || 0;
    return json({
      conversation: conversation.id,
      token,
      code: conversation.code,
      status: conversation.status,
      pending: Boolean(answer),
      messages: await listMessages(conversation.id, afterId),
    });
  } catch (e) {
    return fail(e);
  }
}

export async function GET(request: NextRequest) {
  try {
    const q = request.nextUrl.searchParams;
    if (!allow(`chat:poll:${clientIpHash(request)}`, 240, 10 * 60_000)) throw new ChatError(429, "slow down a little");
    const p = await requireLiveProject(q.get("site") ?? "");
    const c = await openConversation(p.id, q.get("conversation") ?? "", q.get("token") ?? "");
    return json({
      conversation: c.id,
      code: c.code,
      status: c.status,
      messages: await listMessages(c.id, Number(q.get("after")) || 0),
    });
  } catch (e) {
    return fail(e);
  }
}
