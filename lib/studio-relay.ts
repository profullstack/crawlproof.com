/**
 * The relay behind crawlproof.com/studio (app/studio/[[...path]]/route.ts):
 * Myna Studio runs on mynaposter.com and this site serves it under its own
 * name. Pure apart from `fetchImpl`, so it is unit tested.
 */

export const STUDIO_ORIGIN = "https://crawlproof.com";

const REQUEST_HEADERS = ["accept", "accept-language", "content-type", "user-agent", "x-studio", "if-none-match"];
const RESPONSE_HEADERS = [
  "content-type",
  "cache-control",
  "location",
  "etag",
  "content-security-policy",
  "x-content-type-options",
  "referrer-policy",
  "x-frame-options",
];

/** Only the studio's own cookies travel upstream; crawlproof's session never leaves this site. */
export function studioCookies(header: string | null): string {
  return (header ?? "")
    .split(";")
    .map((c) => c.trim())
    .filter((c) => c.startsWith("myna_studio=") || c.startsWith("myna_studio_oauth="))
    .join("; ");
}

/** The upstream URL for a /studio/<path> request. The shell is /studio/ on both sites. */
export function upstreamUrl(base: string, segments: string[], search: string): string {
  const clean = segments.filter((s) => s && s !== "." && s !== "..").map(encodeURIComponent).join("/");
  return `${base.replace(/\/+$/, "")}/studio/${clean}${search}`;
}

export async function relayStudio(request: Request, segments: string[], fetchImpl: typeof fetch = fetch): Promise<Response> {
  const incoming = new URL(request.url);
  const base = process.env.MYNA_STUDIO_UPSTREAM || "https://mynaposter.com";
  const headers = new Headers();
  for (const name of REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const cookies = studioCookies(request.headers.get("cookie"));
  if (cookies) headers.set("cookie", cookies);
  headers.set("x-studio-origin", STUDIO_ORIGIN);
  const ip = request.headers.get("x-forwarded-for") ?? request.headers.get("x-real-ip");
  if (ip) headers.set("x-forwarded-for", ip);

  const method = request.method.toUpperCase();
  const body = method === "GET" || method === "HEAD" ? undefined : await request.arrayBuffer();
  let answer: Response;
  try {
    answer = await fetchImpl(upstreamUrl(base, segments, incoming.search), { method, headers, body, redirect: "manual", signal: AbortSignal.timeout(200_000) });
  } catch {
    return Response.json({ ok: false, error: "The studio is not answering. Try again in a minute." }, { status: 502 });
  }
  const out = new Headers();
  for (const name of RESPONSE_HEADERS) {
    const value = answer.headers.get(name);
    if (value) out.set(name, value);
  }
  for (const cookie of answer.headers.getSetCookie?.() ?? []) out.append("set-cookie", cookie);
  return new Response(method === "HEAD" ? null : answer.body, { status: answer.status, headers: out });
}
