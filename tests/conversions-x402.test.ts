import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { actorClass, createBuyer, createMachineReporter, fileOutbox, memorySpendStore, type Authority, type MachineEvent } from "@/packages/conversions/src/x402";
import { verifyRequest } from "@/packages/conversions/src/server";

const secret = "s".repeat(64), BOT = "Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)";
function inbox() {
  const got: { batchId: string; events: MachineEvent[] }[] = [], mode = { status: 200 as number | "down" };
  const fetch = (async (_u: string, i: RequestInit) => {
    if (mode.status === "down") throw new TypeError("down");
    expect(verifyRequest(secret, "g1", String(i.body), new Headers(i.headers).get("x-conversions-signature"))).toBe(true);
    if (mode.status === 200) got.push(JSON.parse(String(i.body)));
    return Response.json({}, { status: mode.status });
  }) as unknown as typeof globalThis.fetch;
  return { got, mode, fetch, all: () => got.flatMap((b) => b.events) };
}
const sale = { ref: "n1", userAgent: BOT, priceCents: 100, totalCents: 300, days: 3, currency: "USD", source: "x402", network: "eip155:8453", payer: "0xPAYER", token: "cp_secret.pass", email: "jo@example.test", ipHash: "iphash", metadata: { user_agent: BOT } };

describe("gateway reports", () => {
  it("sends the whole sale and nothing private", async () => {
    const box = inbox(), r = createMachineReporter({ gatewayId: "g1", secret, fetch: box.fetch, flushMs: 0 });
    await r.onSale(sale);
    for (let i = 0; i < 100; i++) r.onEvent({ type: "pass_use", userAgent: BOT });
    await r.flush();
    expect(box.all().find((e) => e.type === "sale")).toMatchObject({ ref: "n1", usdCents: 300, units: 3, actor: "training" });
    expect(box.all().filter((e) => e.metric === "pass_use").map((e) => e.n)).toEqual([100]);
    const text = JSON.stringify(box.got);
    for (const x of ["0xPAYER", "cp_secret", "example.test", "iphash", "GPTBot"]) expect(text).not.toContain(x);
  });
  it("leaves a price in another currency without a dollar value", async () => {
    const box = inbox(), r = createMachineReporter({ gatewayId: "g1", secret, fetch: box.fetch, flushMs: 0 });
    await r.onSale({ ...sale, currency: "EUR" });
    await r.flush();
    expect(box.all()[0]).not.toHaveProperty("usdCents");
  });
  it("never throws into the gateway, and keeps what it could not send", async () => {
    const box = inbox(), errors: unknown[] = [], r = createMachineReporter({ gatewayId: "g1", secret, fetch: box.fetch, flushMs: 0, onError: (e) => { errors.push(e); throw new Error("x"); } });
    box.mode.status = "down";
    await r.onSale(sale);
    r.onEvent(null as never);
    expect(await r.flush()).toBe(0);
    box.mode.status = 503;
    expect(await r.flush()).toBe(0);
    box.mode.status = 200;
    expect(await r.flush()).toBeGreaterThan(0);
    expect(box.all().filter((e) => e.type === "sale")).toHaveLength(1);
    expect(errors.length).toBeGreaterThan(0);
  });
  it("a batch that can never be taken does not block later sales", async () => {
    const box = inbox(), r = createMachineReporter({ gatewayId: "g1", secret, fetch: box.fetch, flushMs: 0 });
    box.mode.status = 400;
    await r.onSale(sale); await r.flush();
    box.mode.status = 200;
    await r.onSale({ ...sale, ref: "n2" }); await r.flush();
    expect(box.all().map((e) => e.ref)).toEqual(["n2"]);
  });
  it("the file outbox survives a restart with the same batch id, and a torn last line", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "cv-")), "box.jsonl"), box = inbox();
    const one = createMachineReporter({ gatewayId: "g1", secret, fetch: box.fetch, flushMs: 0, outbox: fileOutbox(path) });
    await Promise.all([1, 2, 3].map((i) => one.onSale({ ...sale, ref: `r${i}` })));
    writeFileSync(path, readFileSync(path, "utf8") + '{"k":"x","e":{"ty');
    const a = await fileOutbox(path).next(200), b = await fileOutbox(path).next(200);
    expect(a!.id).toBe(b!.id);
    const two = createMachineReporter({ gatewayId: "g1", secret, fetch: box.fetch, flushMs: 0, outbox: fileOutbox(path) });
    await two.flush();
    expect(box.all().map((e) => e.ref).sort()).toEqual(["r1", "r2", "r3"]);
    expect(readFileSync(path, "utf8")).toBe("");
  });
  it("labels callers without deciding anything", () => {
    expect([BOT, "PerplexityBot/1", "Googlebot/2.1", "somebot", "python-requests/2", "Mozilla/5.0 Firefox/150", ""].map(actorClass)).toEqual(["training", "retrieval", "search", "ambiguous", "agent", "person", "ambiguous"]);
  });
});

describe("our own buying agents", () => {
  const PAYEE = "0x1111111111111111111111111111111111111111", USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", url = "https://shop.test/p";
  const authority: Authority = { grant: "g", expiresAt: "2999-01-01", merchants: { "https://shop.test": [PAYEE] }, networks: ["eip155:8453"], perOperationCents: 100, dailyCents: 250, monthlyCents: 300 };
  const entry = { network: "eip155:8453", amount: "1000000", asset: USDC, payTo: PAYEE };
  function rig(a: Authority | null, o: { accepts?: object[]; pay?: () => Promise<{ status: number; body: unknown }>; now?: () => number; store?: ReturnType<typeof memorySpendStore> } = {}) {
    let paid = 0;
    const store = o.store ?? memorySpendStore();
    const b = createBuyer({
      authority: a, store, now: o.now, fetch: (async () => new Response("", { status: 402 })) as unknown as typeof fetch, readOffer: async () => ({ offer: { accepts: o.accepts ?? [entry] } }),
      client: { pay: async () => { paid++; return o.pay ? o.pay() : { status: 200, body: "ok" }; } },
    });
    return { b, store, paid: () => paid };
  }
  it.each([
    ["no_authority", null, {}], ["authority_expired", { ...authority, expiresAt: "2020-01-01" }, {}], ["merchant_not_allowed", { ...authority, merchants: {} }, {}],
    ["network_or_payee_not_allowed", authority, { accepts: [{ ...entry, payTo: "0x2222222222222222222222222222222222222222" }] }], ["network_or_payee_not_allowed", authority, { accepts: [{ ...entry, network: "eip155:1" }] }],
    ["network_or_payee_not_allowed", authority, { accepts: [{ ...entry, asset: "0xsomethingelse" }] }], ["over_operation_limit", authority, { accepts: [{ ...entry, amount: "1000001" }] }],
  ] as const)("gives a quote and stops: %s", async (reason, a, o) => {
    const r = rig(a as Authority | null, o as never);
    expect(await r.b.buy(url)).toMatchObject({ status: "quote", reason });
    expect(r.paid()).toBe(0);
  });
  it("holds the daily and monthly caps when many ask at once", async () => {
    const store = memorySpendStore(), day1 = rig(authority, { store, now: () => Date.parse("2027-01-10T00:00:00Z") });
    const out = await Promise.all(Array.from({ length: 6 }, () => day1.b.buy(url)));
    expect(out.filter((x) => x.status === "paid")).toHaveLength(2);
    const day2 = rig(authority, { store, now: () => Date.parse("2027-01-11T00:00:00Z") });
    expect((await day2.b.buy(url)).status).toBe("paid");
    expect(await day2.b.buy(url)).toMatchObject({ status: "quote", reason: "over_budget" });
  });
  it("gives the budget back only when nothing can have been paid", async () => {
    const refused = rig(authority, { pay: async () => { throw Object.assign(new Error("no"), { code: "rejected", status: 402 }); } });
    expect((await refused.b.buy(url)).status).toBe("quote");
    expect(refused.store.total()).toBe(0);
    for (const e of [new TypeError("timeout"), Object.assign(new Error("pending"), { code: "rejected", status: 503 })]) {
      const unsure = rig(authority, { pay: async () => { throw e; } });
      expect((await unsure.b.buy(url)).status).toBe("pending");
      expect(unsure.store.total()).toBe(100);
    }
  });
});
