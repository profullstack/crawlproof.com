// Human hand-off over SMS through smshub.dev.
//
// Out: POST smshub /api/v1/messages/send from the platform's line
// (SMSHUB_CHAT_FROM) to the project's human phone. If the text fails (toll-free
// lines get carrier spam blocks now and then) we fall back to smshub's alerts
// API, which rings the phone and reads the message out.
//
// In: the human replies to that same line; smshub emits message.received to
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

export function handoffText(input: {
  code: string;
  site: string;
  pageUrl: string | null;
  visitorName: string | null;
  visitorContact: string | null;
  recent: { role: string; body: string }[];
}): string {
  const who = [input.visitorName, input.visitorContact].filter(Boolean).join(", ");
  const lines = input.recent
    .filter((m) => m.role === "visitor" || m.role === "ai")
    .slice(-4)
    .map((m) => `${m.role === "visitor" ? "V" : "AI"}: ${m.body.replace(/\s+/g, " ").slice(0, 160)}`);
  return [
    `Chat #${input.code} on ${input.site}${who ? ` from ${who}` : ""} wants a human.`,
    ...lines,
    input.pageUrl ? `Page: ${input.pageUrl.slice(0, 200)}` : "",
    `Reply to this text to answer in their chat (start with #${input.code} if several are open).`,
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, 1500);
}

export function relayText(code: string, body: string): string {
  return `#${code}: ${body.replace(/\s+/g, " ").slice(0, 600)}`;
}

type SendResult = { ok: true; via: "sms" | "call" } | { ok: false; error: string };

export async function sendToHuman(
  to: string,
  message: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SendResult> {
  const key = apiKey();
  if (!key) return { ok: false, error: "SMS is not configured" };
  const headers = { authorization: `Bearer ${key}`, "content-type": "application/json" };
  let error = "";
  try {
    const from = fromLine();
    const res = await fetchImpl(`${SMSHUB_URL()}/api/v1/messages/send`, {
      method: "POST",
      headers,
      body: JSON.stringify({ to, message, ...(from ? { from } : {}) }),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) return { ok: true, via: "sms" };
    error = `send ${res.status}: ${(await res.text()).slice(0, 200)}`;
  } catch (e) {
    error = `send: ${(e as Error).message}`;
  }
  console.warn("[chat] sms send failed, falling back to an alert call", error);
  try {
    const res = await fetchImpl(`${SMSHUB_URL()}/api/v1/alerts`, {
      method: "POST",
      headers,
      body: JSON.stringify({ to, message: message.slice(0, 500), severity: "critical" }),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) return { ok: true, via: "call" };
    error += `; alert ${res.status}: ${(await res.text()).slice(0, 200)}`;
  } catch (e) {
    error += `; alert: ${(e as Error).message}`;
  }
  return { ok: false, error };
}
