// Reporting for x402 gateways. Server only, no dependencies.
//
//   const report = createMachineReporter({ gatewayId, secret, outbox: fileOutbox(path) });
//   createGateway({ ..., onSale: report.onSale, onEvent: report.onEvent });
//
// Two rules. Reporting never stands between a buyer and what it paid for: nothing
// here throws into the gateway or waits for the network. And nothing private leaves:
// no proof, pass token, key, wallet, address, e-mail or full user agent.
import { MERCHANT_HEADER, SIGNATURE_HEADER, signRequest } from "./server";

export type ActorClass = "training" | "retrieval" | "search" | "agent" | "ambiguous" | "person";
export type MachineEvent = Record<string, unknown> & { type: string; at: string };

export interface Outbox {
  /** Must be durable before it resolves when the gateway promises not to lose a sale. */
  add(e: MachineEvent): Promise<void> | void;
  /** The oldest undelivered batch, with an id that stays the same on a retry. */
  next(max: number): Promise<{ id: string; events: MachineEvent[] } | null> | { id: string; events: MachineEvent[] } | null;
  done(id: string): Promise<void> | void;
}

const rid = () => globalThis.crypto.randomUUID();

/** Lost on restart. Fine for counts; use fileOutbox or a table where sales matter. */
export function memoryOutbox(limit = 10_000): Outbox {
  let q: MachineEvent[] = [], open: { id: string; events: MachineEvent[] } | null = null;
  return {
    add(e) {
      if (q.length >= limit) { const i = q.findIndex((x) => x.type === "count"); if (i >= 0) q.splice(i, 1); }
      q.push(e);
    },
    next(max) { if (!open && q.length) open = { id: rid(), events: q.splice(0, max) }; return open; },
    done(id) { if (open?.id === id) open = null; },
  };
}

/** One JSON line per event, kept until CrawlProof has it. Single process. */
export function fileOutbox(path: string): Outbox {
  type Line = { k: string; e: MachineEvent };
  const fs = () => import("node:fs/promises");
  let chain: Promise<unknown> = Promise.resolve();
  const inOrder = <T>(f: () => Promise<T>): Promise<T> => { const r = chain.then(f, f); chain = r.catch(() => {}); return r; };
  let open: { id: string; events: MachineEvent[]; keys: Set<string> } | null = null;
  const read = async (): Promise<Line[]> => {
    const text = await (await fs()).readFile(path, "utf8").catch(() => "");
    // A line cut short by a crash is dropped; every whole one is kept.
    return text.split("\n").flatMap((l) => { try { return l ? [JSON.parse(l) as Line] : []; } catch { return []; } });
  };
  return {
    add: (e) => inOrder(async () => {
      const f = await (await fs()).open(path, "a", 0o600);
      try { await f.write(JSON.stringify({ k: rid(), e }) + "\n"); await f.sync(); } finally { await f.close(); }
    }),
    next: (max) => inOrder(async () => {
      if (open) return open;
      const lines = (await read()).slice(0, max);
      // The id comes from the first line, so the same batch keeps its id after a restart.
      if (lines.length) open = { id: `${lines[0].k}:${lines.length}`, events: lines.map((l) => l.e), keys: new Set(lines.map((l) => l.k)) };
      return open;
    }),
    done: (id) => inOrder(async () => {
      if (open?.id !== id) return;
      const rest = (await read()).filter((l) => !open!.keys.has(l.k));
      const { writeFile, rename } = await fs();
      await writeFile(`${path}.tmp`, rest.map((l) => JSON.stringify(l) + "\n").join(""), { mode: 0o600 });
      await rename(`${path}.tmp`, path);
      open = null;
    }),
  };
}

export const TRAINING = /gptbot|claudebot|ccbot|meta-externalagent|bytespider|applebot-extended|google-extended|amazonbot|cohere|diffbot|ahrefs|semrush|mj12bot|dataforseo/i;
export const RETRIEVAL = /oai-searchbot|chatgpt-user|perplexity|claude-user|claude-searchbot|duckassist|mistralai-user|meta-externalfetcher/i;
export const SEARCH = /googlebot|bingbot|applebot|duckduckbot|yandexbot|baiduspider/i;
/** A label for a report. It decides nothing about access or price. */
export function actorClass(userAgent: string | null | undefined): ActorClass {
  const ua = userAgent ?? "";
  if (TRAINING.test(ua)) return "training";
  if (RETRIEVAL.test(ua)) return "retrieval";
  if (SEARCH.test(ua)) return "search";
  if (/^(curl|wget|python|node|bun|deno|go-http|axios|undici|okhttp|x402|coinpay)|mcp|agent\b|[a-z0-9-]+\/[\d.]+ \(\+https?:/i.test(ua)) return "agent";
  return /mozilla\/5\.0/i.test(ua) ? "person" : "ambiguous";
}

export type GatewaySale = {
  ref?: string | null; userAgent?: string; priceCents?: number; totalCents?: number; days?: number; currency?: string; source?: string;
  network?: string | null; asset?: string | null; atomicAmount?: string | null; decimals?: number | null; checkoutSessionId?: string;
  quoteId?: string | null; referralCode?: string | null; sku?: string; unit?: string; fulfillmentId?: string;
};
export type GatewayEvent = { type: string; userAgent?: string; network?: string | null; quoteId?: string | null; sku?: string; ref?: string | null; fulfillmentId?: string; usdCents?: number; sale?: GatewaySale };

export { createBuyer, memorySpendStore } from "./buyer";
export type { Authority, SpendStore } from "./buyer";

export function createMachineReporter(o: {
  gatewayId: string; secret: string; baseUrl?: string; outbox?: Outbox; gatewayVersion?: string; sku?: string;
  fetch?: typeof fetch; flushMs?: number; now?: () => number; onError?: (e: unknown) => void;
}) {
  const box = o.outbox ?? memoryOutbox();
  const base = (o.baseUrl ?? "https://crawlproof.com").replace(/\/+$/, "");
  const now = () => new Date(o.now?.() ?? Date.now()).toISOString();
  const counts = new Map<string, MachineEvent & { n: number }>();
  const warn = (e: unknown) => { try { o.onError?.(e); } catch { /* reporting only */ } };
  const clean = (e: MachineEvent) => Object.fromEntries(Object.entries({ ...e, gatewayVersion: o.gatewayVersion }).filter(([, v]) => v !== undefined && v !== null)) as MachineEvent;

  const COUNTED: Record<string, string> = { free_use: "free_use", pass_use: "pass_use", proof: "proof", verified: "verified", failed: "failed", unavailable: "unavailable", pending: "pending" };
  function count(metric: string, actor: string, sku = "", network = "") {
    const at = now(), key = [metric, actor, sku, network, at.slice(0, 10)].join("|");
    const c = counts.get(key);
    if (c) c.n++; else counts.set(key, { type: "count", metric, actor, sku, network, at, n: 1 });
  }

  /** The gateway awaits this. It waits for the local outbox, never for CrawlProof. */
  async function onSale(s: GatewaySale): Promise<void> {
    try {
      if (!s?.ref) return;
      await box.add(clean({
        type: "sale", at: now(), ref: String(s.ref).slice(0, 200), sessionId: s.checkoutSessionId, source: s.network === "nano" ? "nano" : s.source === "checkout" ? "checkout" : "x402",
        sku: s.sku ?? o.sku ?? "crawl_pass", actor: s.source === "checkout" ? "person" : actorClass(s.userAgent), network: s.network, asset: s.asset,
        atomicAmount: s.atomicAmount, decimals: s.decimals, units: s.days ?? 1, unit: s.unit ?? "day",
        // The whole sale, every day of it. Only a dollar price is reported as dollars.
        usdCents: (s.currency ?? "USD") === "USD" ? s.totalCents ?? (s.priceCents ?? 0) * (s.days ?? 1) : undefined,
        quoteId: s.quoteId, referralCode: s.referralCode, fulfillmentId: s.fulfillmentId,
      }));
    } catch (e) { warn(e); }
  }
  /** Everything else. Synchronous and cheap; counts are summed until the next flush. */
  function onEvent(e: GatewayEvent): void {
    try {
      const actor = actorClass(e.userAgent);
      // With a quote id CrawlProof counts the opportunity, once per quote.
      if (e.type === "challenge") { if (!e.quoteId) count("eligible", actor, e.sku ?? o.sku); else void Promise.resolve(box.add(clean({ type: "challenge", at: now(), quoteId: e.quoteId, actor, sku: e.sku ?? o.sku ?? "crawl_pass" }))).catch(warn); }
      // Its first settlement answer was lost, so onSale never ran. CrawlProof keeps one per ref.
      else if (e.type === "recovered" && e.sale) void onSale(e.sale);
      else if (e.type === "fulfilled" || e.type === "refund") void Promise.resolve(box.add(clean({ type: e.type, at: now(), ref: e.ref, fulfillmentId: e.fulfillmentId, usdCents: e.usdCents }))).catch(warn);
      else if (COUNTED[e.type]) { count(COUNTED[e.type], actor, e.sku ?? "", e.network ?? ""); if (e.type === "free_use" || e.type === "pass_use") count("eligible", actor, e.sku ?? o.sku); }
    } catch (x) { warn(x); }
  }

  let busy: Promise<number> | null = null;
  /** Sends what is waiting; resolves to how many events were accepted. Never throws. */
  function flush(): Promise<number> {
    return (busy ??= (async () => {
      let sent = 0;
      try {
        for (const c of counts.values()) await box.add(c);
        counts.clear();
        for (let i = 0; i < 20; i++) {
          const b = await box.next(200);
          if (!b) break;
          const body = JSON.stringify({ schema: 1, batchId: b.id, events: b.events });
          const r = await (o.fetch ?? fetch)(`${base}/api/conversions/machine`, {
            method: "POST", signal: AbortSignal.timeout(10_000), body,
            headers: { "content-type": "application/json", [MERCHANT_HEADER]: o.gatewayId, [SIGNATURE_HEADER]: signRequest(o.secret, o.gatewayId, body, o.now?.()) },
          });
          // 400 means this batch can never be taken: drop it rather than block every later sale.
          if (!r.ok && r.status !== 400) throw new Error(`conversions answered ${r.status}`);
          if (r.status === 400) warn(new Error(`batch refused: ${(await r.text()).slice(0, 200)}`));
          await box.done(b.id);
          if (r.ok) sent += b.events.length;
        }
      } catch (e) { warn(e); } finally { busy = null; }
      return sent;
    })());
  }
  const timer = o.flushMs === 0 ? null : setInterval(() => void flush(), o.flushMs ?? 30_000);
  (timer as unknown as { unref?: () => void } | null)?.unref?.();
  return { onSale, onEvent, flush, stop: () => { if (timer) clearInterval(timer); } };
}
