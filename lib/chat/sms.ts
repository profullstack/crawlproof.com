// Human hand-off over SMS through smshub.dev.
//
// Out: smshub's alerts API for our own phone, or a text from the platform's
// line (SMSHUB_CHAT_FROM) for a customer's. Every text carries the chat's
// operator link (/chat/<token>), which is how the human reads all of it and replies.
//
// In: a text sent from the chat line can also be answered by text; smshub emits message.received to
// /api/chat/v1/sms (Standard Webhooks signature, SMSHUB_CHAT_WEBHOOK_SECRET)
// and the reply lands in the visitor's chat window.

const SMSHUB_URL = () => (process.env.SMSHUB_URL ?? "https://smshub.dev").replace(/\/$/, "");
const apiKey = () => process.env.SMSHUB_CHAT_API_KEY ?? process.env.SMSHUB_ALERT_API_KEY ?? process.env.SMSHUB_API_KEY ?? "";
const fromLine = () => process.env.SMSHUB_CHAT_FROM ?? process.env.SMSHUB_FROM_PHONE ?? process.env.SMSHUB_FROM ?? "";

export const E164 = /^\+[1-9]\d{7,14}$/;

/** Accepts "+1 (408) 555-0100", "408-555-0100" (US), returns E.164 or null. */
export function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const t = raw.trim();
  const digits = t.replace(/\D/g, "");
  let e = t.startsWith("+") ? `+${digits}` : digits.length === 10 ? `+1${digits}` : digits.length === 11 && digits.startsWith("1") ? `+${digits}` : `+${digits}`;
  if (!E164.test(e)) e = "";
  return e || null;
}

export function smsConfigured(): boolean {
  return Boolean(apiKey());
}

/** smshub alerts refuse anything longer than 600 characters. */
export const ALERT_MAX = 600;
const SMS_MAX = 1500;

/** One message worded for each route: only a text from the chat line can be answered by text. */
export type HumanText = { alert: string; sms: string };

const CUT = "... (rest at the link)";

/**
 * The visitor's own words, newest first in priority: as many whole messages as
 * fit in `room`, in order. Only a single message too long for the room is cut,
 * and it says so.
 */
function visitorWords(recent: { role: string; body: string }[], room: number): string {
  const said: string[] = [];
  for (const m of recent) {
    const text = m.role === "visitor" ? m.body.replace(/\s+/g, " ").trim() : "";
    if (text && !said.includes(text)) said.push(text);
  }
  const out: string[] = [];
  let used = 0;
  for (const text of said.reverse()) {
    if (used + text.length + 1 > room) {
      if (!out.length && room > CUT.length) out.push(text.slice(0, room - CUT.length) + CUT);
      break;
    }
    out.unshift(text);
    used += text.length + 1;
  }
  return out.join("\n");
}

export function handoffText(input: {
  code: string;
  site: string;
  link: string;
  pageUrl: string | null;
  visitorName: string | null;
  visitorContact: string | null;
  recent: { role: string; body: string }[];
}): HumanText {
  const who = [input.visitorName, input.visitorContact].filter(Boolean).join(", ");
  const build = (max: number, tail: string) => {
    const head = `Chat #${input.code} on ${input.site}${who ? ` from ${who}` : ""}:`;
    const foot = [input.pageUrl ? `Page: ${input.pageUrl.slice(0, 100)}` : "", `Reply here: ${input.link}`, tail]
      .filter(Boolean)
      .join("\n");
    const words = visitorWords(input.recent, max - head.length - foot.length - 2);
    return [head, words, foot].filter(Boolean).join("\n");
  };
  return { alert: build(ALERT_MAX, ""), sms: build(SMS_MAX, `Or answer this text (start with #${input.code} if several are open).`) };
}

/** A follow-up message from a visitor who is already with a human. */
export function relayText(code: string, body: string, link: string): HumanText {
  const build = (max: number) => {
    const head = `#${code}: `;
    const foot = `\nReply here: ${link}`;
    return head + visitorWords([{ role: "visitor", body }], max - head.length - foot.length - 1) + foot;
  };
  return { alert: build(ALERT_MAX), sms: build(SMS_MAX) };
}

type SendResult = { ok: true; via: "alert" | "sms" } | { ok: false; error: string };

/**
 * Text the human. smshub's alerts API comes first: it texts the account's own
 * phone from our SIM cards and rings it if the text cannot go. Telnyx numbers
 * must not carry those texts (unverified toll-free, and anything that mentions
 * crypto is refused). A phone that is not the account's own (a customer's
 * project) is refused there, and is texted from the chat line instead.
 */
export async function sendToHuman(to: string, text: HumanText, fetchImpl: typeof fetch = fetch): Promise<SendResult> {
  const key = apiKey();
  if (!key) return { ok: false, error: "SMS is not configured" };
  const post = (path: string, body: unknown, timeoutMs: number) =>
    fetchImpl(`${SMSHUB_URL()}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  try {
    // "warning" texts, and calls only when the text fails; "critical" always calls too.
    const res = await post("/api/v1/alerts", { to, message: text.alert, severity: "warning" }, 90_000);
    if (res.ok) return { ok: true, via: "alert" };
    const error = `alert ${res.status}: ${(await res.text()).slice(0, 300)}`;
    // Any other refusal stands: a 403 after STOP must not be worked around.
    if (!(res.status === 403 && error.includes("to must be your alert phone"))) return { ok: false, error };
  } catch (e) {
    return { ok: false, error: `alert: ${(e as Error).message}` };
  }
  try {
    const from = fromLine();
    const res = await post("/api/v1/messages/send", { to, message: text.sms, ...(from ? { from } : {}) }, 30_000);
    if (res.ok) return { ok: true, via: "sms" };
    return { ok: false, error: `send ${res.status}: ${(await res.text()).slice(0, 200)}` };
  } catch (e) {
    return { ok: false, error: `send: ${(e as Error).message}` };
  }
}
