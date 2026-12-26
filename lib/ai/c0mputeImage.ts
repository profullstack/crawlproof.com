// Pictures drawn on c0mpute: a job on the network's CPU image workers (about
// two to five minutes each), polled until the bytes arrive. For background work
// only; nobody should wait on a page for it.

const POLL_MS = 10_000;
const TIMEOUT_MS = 15 * 60_000;
const MAX_PROMPT = 2_000;

type Options = {
  fetchImpl?: typeof fetch;
  pollMs?: number;
  timeoutMs?: number;
};

// The workers draw a few pictures at a time for the whole network, so this
// process asks for one at a time and the clock starts when its turn comes.
let queue: Promise<unknown> = Promise.resolve();

/** A landscape picture for the prompt. Throws with the network's reason when there is none. */
export function c0mputeImage(prompt: string, opts: Options = {}): Promise<Buffer> {
  const run = queue.then(() => draw(prompt, opts));
  queue = run.catch(() => undefined);
  return run;
}

async function draw(prompt: string, opts: Options): Promise<Buffer> {
  if (/^(1|true|yes|on)$/i.test(process.env.C0MPUTE_DISABLED ?? "")) throw new Error("c0mpute is disabled");
  const fetchImpl = opts.fetchImpl ?? fetch;
  const base = (process.env.C0MPUTE_URL || "https://infernetprotocol.com").replace(/\/+$/, "");
  const headers: Record<string, string> = process.env.C0MPUTE_API_KEY
    ? { authorization: `Bearer ${process.env.C0MPUTE_API_KEY}` }
    : {};
  const start = await fetchImpl(`${base}/api/chat/image`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ prompt: prompt.slice(0, MAX_PROMPT), size: "landscape" }),
    signal: AbortSignal.timeout(30_000),
  });
  const job = (await start.json().catch(() => ({}))) as { id?: string; error?: string };
  if (start.status !== 202 || !job.id) throw new Error(`c0mpute image: ${job.error ?? `HTTP ${start.status}`}`);

  const deadline = Date.now() + (opts.timeoutMs ?? TIMEOUT_MS);
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, opts.pollMs ?? POLL_MS));
    let res: Response;
    try {
      res = await fetchImpl(`${base}/api/chat/image/${job.id}`, { headers, signal: AbortSignal.timeout(30_000) });
    } catch {
      continue; // a dropped connection says nothing about the job
    }
    const type = res.headers.get("content-type") ?? "";
    if (res.status === 200 && type.startsWith("image/")) return Buffer.from(await res.arrayBuffer());
    const body = type.includes("json") ? ((await res.json().catch(() => ({}))) as { error?: string }) : null;
    // 202 = still drawing; an HTML 5xx = the network restarting.
    if (res.status === 202 || (res.status >= 500 && !body)) continue;
    throw new Error(`c0mpute image: ${body?.error ?? `HTTP ${res.status}`}`);
  }
  throw new Error("c0mpute image: not drawn in time");
}
