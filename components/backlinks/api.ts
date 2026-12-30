"use client";

/** Call /api/backlinks/v1 as the signed-in user. Throws the API's own message. */
export async function api<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/backlinks/v1/${path}`, {
      method,
      ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
  } catch {
    throw new Error("Could not reach CrawlProof. Check your connection and try again.");
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof json.error === "string" ? json.error : `Something went wrong (${res.status}).`);
  return json as T;
}
export const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
