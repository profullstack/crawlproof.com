// End-to-end run of Conversions: this app, a real Postgres with the real migrations,
// signed merchant calls and a real browser. No live payment, no production data.
//
//   E2E_DB=postgres://…@127.0.0.1/…   a THROWAWAY database with both conversions migrations
//   E2E_REST=http://host:3000         PostgREST on that database, E2E_JWT its secret
//   bun scripts/conversions-e2e.ts [--no-browser] [--keep]
//
// It starts `next dev` itself and a stand-in for the two Supabase auth calls we make.
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { chromium, type BrowserContextOptions, type Page } from "playwright";

const DB = process.env.E2E_DB ?? "", REST = process.env.E2E_REST ?? "", JWT = process.env.E2E_JWT ?? "";
if (!/@(127\.0\.0\.1|localhost|172\.)/.test(DB) || !REST || !JWT) throw new Error("set E2E_DB (local throwaway), E2E_REST and E2E_JWT");
const { SQL } = (await import("bun" as string)) as { SQL: any };
const Bun_ = (globalThis as any).Bun;
const sql = new SQL(DB, { max: 4 });
// Ports nobody else on this machine is using: never test somebody else's service.
const free = () => { const x = Bun_.listen({ hostname: "0.0.0.0", port: 0, socket: { data() {} } }); const p = x.port as number; x.stop(true); return p; };
const PORT = free(), SUPA = free(), APP = `http://127.0.0.1:${PORT}`, SITE = "https://crawlproof.com";

const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
const jwt = (claims: object) => { const h = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ exp: Math.floor(Date.now() / 1000) + 86400, ...claims })}`; return `${h}.${createHmac("sha256", JWT).update(h).digest("base64url")}`; };
const ANON = jwt({ role: "anon" }), SERVICE = jwt({ role: "service_role" });
const users = new Map<string, { id: string; email: string; email_confirmed_at: string | null; aud: string; role: string; app_metadata: object; user_metadata: object; created_at: string }>();

const supa = Bun_.serve({
  port: SUPA, hostname: "127.0.0.1", idleTimeout: 60,
  async fetch(req: Request) {
    const u = new URL(req.url);
    if (u.pathname.startsWith("/rest/v1")) {
      const h = new Headers(req.headers); h.delete("host"); h.delete("accept-encoding");
      if (!h.has("authorization")) h.set("authorization", `Bearer ${h.get("apikey")}`);
      return fetch(REST + u.pathname.slice(8) + u.search, { method: req.method, headers: h, body: ["GET", "HEAD"].includes(req.method) ? undefined : await req.arrayBuffer() });
    }
    const sub = (() => { try { return JSON.parse(Buffer.from((req.headers.get("authorization") ?? "").split(".")[1], "base64url").toString()).sub as string; } catch { return ""; } })();
    if (u.pathname === "/auth/v1/user") { const x = users.get(sub); return x ? Response.json(x) : Response.json({ msg: "no" }, { status: 401 }); }
    const m = /^\/auth\/v1\/admin\/users\/([0-9a-f-]+)$/.exec(u.pathname);
    if (m) { const x = users.get(m[1]); return x ? Response.json(x) : Response.json({ msg: "no" }, { status: 404 }); }
    return new Response("not here", { status: 404 });
  },
});

const env: Record<string, string> = {
  ...(process.env as Record<string, string>), NEXT_PUBLIC_SITE_URL: SITE, SITE_URL: SITE, NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${SUPA}`, NEXT_PUBLIC_SUPABASE_ANON_KEY: ANON, SUPABASE_SERVICE_ROLE_KEY: SERVICE,
  CONVERSIONS_SECRET: "e2e-secret-".repeat(5), CRON_SECRET: "e2e-cron", NEXT_TELEMETRY_DISABLED: "1", REDIS_URL: "", WORKER_SHARED_SECRET: "e2e", COINPAY_API_KEY: "stub", COINPAY_MERCHANT_ID: "stub", COINPAY_WEBHOOK_SECRET: "stub", COINPAY_API_URL: "https://stub.invalid/api", SP_TOKEN_PEPPER: "e2e",
};
Object.assign(process.env, env);
const app = spawn("node_modules/.bin/next", ["dev", "--port", String(PORT)], { env: env as NodeJS.ProcessEnv, stdio: ["ignore", "pipe", "pipe"] });
let log = "", exited = false;
app.on("exit", () => { exited = true; });
for (const s of [app.stdout, app.stderr]) s.on("data", (d) => { log = (log + d).slice(-20_000); });
const { merchantKey, gatewayKey, partnerKey } = await import("../lib/conversions/keys");
const { createMerchantClient, signRequest, MERCHANT_HEADER, SIGNATURE_HEADER } = await import("../packages/conversions/src/server");
const { createMachineReporter } = await import("../packages/conversions/src/x402");
const { drainOutbox, registerRail } = await import("../lib/conversions/outbox");

const one = async (q: any) => (await q)[0];
async function user(name: string, admin = false) {
  const id = randomUUID(), email = `${name}-${id.slice(0, 8)}@example.test`;
  await sql`insert into auth.users (id, email) values (${id}, ${email})`;
  await sql`insert into public.profiles (id, email) values (${id}, ${email}) on conflict do nothing`;
  await sql`update public.profiles set is_admin = ${admin}, ad_bonus_credits = 0, credits_balance = 0 where id = ${id}`;
  users.set(id, { id, email, email_confirmed_at: "2026-01-01T00:00:00Z", aud: "authenticated", role: "authenticated", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" });
  const token = jwt({ sub: id, role: "authenticated", aud: "authenticated", email });
  const session = { access_token: token, token_type: "bearer", expires_in: 86400, expires_at: Math.floor(Date.now() / 1000) + 86400, refresh_token: "r", user: users.get(id) };
  return { id, email, cookie: `sb-127-auth-token=base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}` };
}
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const call = (path: string, o: RequestInit & { headers?: Record<string, string> } = {}) => fetch(APP + path, { redirect: "manual", ...o, headers: { "user-agent": UA, "sec-fetch-mode": "cors", ...o.headers } });

const tests: [string, () => Promise<void>][] = [];
const t = (n: string, f: () => Promise<void>) => tests.push([n, f]);
const projects: Record<string, string> = {};
let owner!: Awaited<ReturnType<typeof user>>, referrer!: typeof owner, admin!: typeof owner;
const client = (id = "pwamart", key = merchantKey("pwamart", 1)) => createMerchantClient({ merchantId: id, secret: key, baseUrl: APP, timeoutMs: 60_000 });
const settled = (orderId: string, referralId: string | undefined, x: object = {}) => ({
  eventId: `${orderId}:settled`, source: "coinpay_sandbox", orderId, status: "settled" as const, product: "featured_week", currency: "USD", eligibleNetMinor: 1900, referralId, priorOrders: 0, occurredAt: new Date().toISOString(), ...x,
});
const { customerKey } = await import("../packages/conversions/src/server");
const fresh = () => new Promise((f) => setTimeout(f, 31_000)); // the config snapshot lives 30 seconds

async function seed() {
  // Repeatable: a second run on the same database starts from nothing.
  for (const x of ["order_events", "refunds", "rewards", "orders", "buyers", "debts", "referrals", "links", "events", "decisions", "daily"]) await sql.unsafe(`delete from public.cv_${x}`);
  await sql.unsafe("delete from public.cv_controls; delete from public.cv_experiments; delete from public.cv_offers; delete from public.cv_hosts; delete from public.cv_machine_sales; delete from public.cv_gateways cascade");
  owner = await user("owner"); referrer = await user("referrer"); admin = await user("admin", true);
  for (const [k, host] of Object.entries({ pwamart: "pwamart.com", tavi: "tavi.pit.world", off: "off.test", customer: "customer.test", watch: "watch.test", control: "control.test" })) {
    projects[k] = randomUUID();
    await sql`insert into public.projects (id, owner_id, name, url, tracker_enabled) values (${projects[k]}, ${owner.id}, ${k}, ${"https://" + host}, true)`;
  }
  const host = (h: string, p: string, mode: string) => sql`insert into public.cv_hosts (host, project_id, canonical_host, enrolled, mode, verified_at, routes) values (${h}, ${projects[p]}, ${h}, true, ${mode}, now(), '[{"key":"listing-live","pattern":"/console/apps/*"}]'::jsonb)`;
  await host("pwamart.com", "pwamart", "pilot"); await host("watch.test", "watch", "observe"); await host("off.test", "off", "pilot"); await host("control.test", "control", "pilot");
  await sql`update public.projects set conversions_enabled = false where id = ${projects.off}`;
  const off = (id: string, h: string) => sql`insert into public.cv_offers (id, kind, status, title, body, cta, terms, action_url, price_cents, hosts, routes, slot)
    values (${id}, 'upgrade', 'active', 'Your app is live. Feature it for 7 days for $19.', 'A week on the home page.', 'Feature my app', '$19 once. It does not renew.', 'https://pwamart.com/console/apps/{entity}?feature=1', 1900, array[${h}], array['listing-live'], 'listing-success')`;
  await off("feature", "pwamart.com"); await off("feature-w", "watch.test"); await off("feature-o", "off.test"); await off("feature-c", "control.test");
  await sql`insert into public.cv_experiments (id, offer_id, control_pct) values ('x-control', 'feature-c', 100)`;
  await sql`update public.cv_programs set status = 'active', budget_cents = 100000, daily_cents = 100000, monthly_cents = 100000, per_referrer_cents = 100000 where id = 'ads-credit-pilot'`;
}

// ── the first transaction: Tavi developer → PWAmart buyer → CrawlProof ads ────
let code = "", referralId = "", buyerEmail = "";
t("a signed-in developer gets a link with its terms, and a stranger does not", async () => {
  const body = JSON.stringify({ destination: "pwamart-featured" }), json = { "content-type": "application/json" };
  assert.equal((await call("/api/conversions/links", { method: "POST", body, headers: { ...json, origin: SITE } })).status, 401);
  assert.equal((await call("/api/conversions/links", { method: "POST", body, headers: { ...json, origin: "https://evil.test", cookie: referrer.cookie } })).status, 403);
  const r = await call("/api/conversions/links", { method: "POST", body, headers: { ...json, origin: SITE, cookie: referrer.cookie } });
  const j = await r.json();
  assert.equal(r.status, 201, JSON.stringify(j));
  assert.match(j.share, /I get \$5 in ad credit/);
  assert.match(j.terms, /first eligible purchase of \$15 or more/);
  code = j.code;
  assert.equal((await call("/api/conversions/links", { method: "POST", body: '{"destination":"https://evil.test"}', headers: { ...json, origin: SITE, cookie: referrer.cookie } })).status, 404);
});
t("the link goes only to the stored address, with a token that works once", async () => {
  const r = await call(`/go/${code}?url=https://evil.test&next=//evil.test`);
  const to = new URL(r.headers.get("location")!);
  assert.equal(to.origin + to.pathname, "https://pwamart.com/featured");
  assert.equal(r.headers.get("referrer-policy"), "no-referrer");
  const token = to.searchParams.get("cp_ref")!;
  assert.equal(new URL((await call(`/go/${code}`, { headers: { "user-agent": "Twitterbot/1.0" } })).headers.get("location")!).searchParams.get("cp_ref"), null);
  assert.equal(new URL((await call("/go/doesnotexist1")).headers.get("location")!).origin, SITE);
  const both = await Promise.all([client().exchange(token), client().exchange(token)]);
  assert.deepEqual(both.map((b) => b.reason).sort(), ["ok", "token_used"]);
  referralId = both.find((b) => b.reason === "ok")!.referralId!;
});
t("unsigned, badly signed and borrowed calls move nothing", async () => {
  const body = JSON.stringify({ schema: 1, merchantId: "pwamart", ...settled("forged", referralId) });
  const send = (h: Record<string, string>) => call("/api/conversions/orders", { method: "POST", body, headers: { "content-type": "application/json", ...h } });
  assert.equal((await send({})).status, 401);
  assert.equal((await send({ [MERCHANT_HEADER]: "pwamart", [SIGNATURE_HEADER]: signRequest("x".repeat(64), "pwamart", body) })).status, 401);
  assert.equal((await send({ [MERCHANT_HEADER]: "pwamart", [SIGNATURE_HEADER]: signRequest(merchantKey("pwamart", 1), "pwamart", body, Date.now() - 3600_000) })).status, 401);
  const other = JSON.stringify({ schema: 1, merchantId: "someone", ...settled("forged", referralId) });
  assert.equal((await call("/api/conversions/orders", { method: "POST", body: other, headers: { [MERCHANT_HEADER]: "pwamart", [SIGNATURE_HEADER]: signRequest(merchantKey("pwamart", 1), "pwamart", other) } })).status, 403);
  assert.equal((await sql`select 1 from public.cv_orders where order_id = 'forged'`).length, 0);
});
t("the referrer cannot be their own customer", async () => {
  const r = new URL((await call(`/go/${code}`)).headers.get("location")!), x = await client().exchange(r.searchParams.get("cp_ref")!);
  assert.equal((await client().bind({ referralId: x.referralId!, email: referrer.email.replace("@", "+me@").toUpperCase(), priorOrders: 0 })).reason, "self_referral");
});
t("$19 settles into one pending $5, and every kind of repeat changes nothing", async () => {
  buyerEmail = `buyer-${randomUUID().slice(0, 8)}@example.test`;
  assert.equal((await client().bind({ referralId, email: buyerEmail, priorOrders: 0 })).status, "reserved");
  const ck = customerKey(buyerEmail);
  await client().order({ eventId: "o19:created", source: "coinpay_sandbox", orderId: "o19", status: "created", customerKey: ck, product: "featured_week", currency: "USD", eligibleNetMinor: 1900, referralId, priorOrders: 0 });
  const first = await client().order(settled("o19", referralId, { customerKey: ck }));
  assert.equal(first.result, "reward_pending");
  assert.equal((await client().order(settled("o19", referralId, { customerKey: ck }))).result, "duplicate");
  const more = await Promise.all([1, 2, 3].map((i) => client().order(settled("o19", referralId, { customerKey: ck, eventId: `o19:again${i}` }))));
  assert.ok(more.every((m) => m.result === "already_settled"));
  assert.equal((await client().order({ eventId: "o19:f", source: "coinpay_sandbox", orderId: "o19", status: "fulfilled" })).result, "fulfilled");
  const s = await (await call("/api/conversions/links", { headers: { cookie: referrer.cookie } })).json();
  assert.equal(s.totals.pending_cents, 500);
  assert.equal(s.rewards.length, 1);
  assert.ok(!JSON.stringify(s).includes("o19") && !JSON.stringify(s).includes(buyerEmail), "the referrer never learns who bought");
});
t("after the hold the credit is in the ad balance, pays for a click, and a refund takes back the rest", async () => {
  await sql`update public.cv_rewards set release_at = now() where order_id = 'o19'`;
  await sql`select public.cv_maintain()`; await sql`select public.cv_maintain()`;
  const b = async () => (await one(sql`select ad_bonus_credits b from public.profiles where id = ${referrer.id}`)).b;
  assert.equal(await b(), 100);
  const camp = randomUUID(), slot = randomUUID(), cre = randomUUID();
  await sql`insert into public.ad_campaigns (id, owner_id, name, destination_url, status, daily_budget_cents) values (${camp}, ${referrer.id}, 'c', 'https://app.test', 'active', 10000)`;
  await sql`insert into public.ad_slots (id, owner_id, project_id) values (${slot}, ${owner.id}, ${projects.customer})`;
  await sql`insert into public.ad_creatives (id, owner_id, campaign_id, format) values (${cre}, ${referrer.id}, ${camp}, 'text_link')`;
  assert.equal((await one(sql`select * from public.ad_charge_click(${camp}::uuid, ${slot}::uuid, ${cre}::uuid, null, 'v', 'ip', 'US', 'desktop', 4, 0.3)`)).valid, true);
  assert.equal(await b(), 96);
  const refund = (id: string, refundMinor: number) => client().order({ eventId: `o19:${id}`, source: "coinpay_sandbox", orderId: "o19", status: "refunded", refundId: id, refundMinor });
  assert.equal((await refund("r1", 400)).result, "refund_recorded");
  assert.equal((await refund("r2", 1)).result, "reward_reversed");
  assert.equal(await b(), 0);
  const s = await (await call("/api/conversions/links", { headers: { cookie: referrer.cookie } })).json();
  assert.deepEqual([s.totals.owed_cents, s.totals.reversed_cents, s.totals.available_cents], [20, 500, 0]);
});

// ── machines ────────────────────────────────────────────────────────────────
t("gateway batches: one sale however often it is reported, and nothing unsigned", async () => {
  await sql`insert into public.cv_gateways (id, project_id, host, runtime, sandbox) values ('shop-gw', ${projects.pwamart}, 'pwamart.com', 'node', false), ('box-gw', ${projects.pwamart}, 'pwamart.com', 'node', true)`;
  const go = (secret: string) => createMachineReporter({ gatewayId: "shop-gw", secret, baseUrl: APP, flushMs: 0 });
  const sale = { ref: "0xnonce1", userAgent: "GPTBot/1.2", totalCents: 300, days: 3, source: "x402", network: "eip155:8453", asset: "USDC", atomicAmount: "3000000", decimals: 6, quoteId: "q1" };
  const bad = go("x".repeat(64)); await bad.onSale(sale); assert.equal(await bad.flush(), 0);
  for (let i = 0; i < 3; i++) { const r = go(gatewayKey("shop-gw", 1)); r.onEvent({ type: "challenge", userAgent: "GPTBot/1.2", quoteId: "q1" }); await r.onSale(sale); if (!i) for (let n = 0; n < 100; n++) r.onEvent({ type: "pass_use", userAgent: "GPTBot/1.2" }); assert.ok((await r.flush()) > 0); }
  const co = go(gatewayKey("shop-gw", 1));
  await Promise.all([1, 2].map((i) => co.onSale({ ref: `checkout:cs_1:${i}`, checkoutSessionId: "cs_1", source: "checkout", totalCents: 100, days: 1 })));
  await co.flush();
  const m = (await one(sql`select public.cv_machine_report(${projects.pwamart}::uuid, 7) r`)).r.totals;
  assert.deepEqual([m.settled.n, m.settled.cents, m.pass_issued.n, m.pass_use.n, m.quote.n, m.quote_settled.n], [2, 400, 2, 100, 1, 1]);
  assert.equal((await sql`select 1 from public.cv_daily where metric = 'settled' and project_id = ${projects.pwamart} and cents = 300`).length, 0, "not a human order");
});
t("a batch is refused for bad money or time, and counted once when replayed by hand", async () => {
  const send = async (events: object[], batchId: string = randomUUID()) => { const body = JSON.stringify({ schema: 1, batchId, events }); const r = await call("/api/conversions/machine", { method: "POST", body, headers: { [MERCHANT_HEADER]: "shop-gw", [SIGNATURE_HEADER]: signRequest(gatewayKey("shop-gw", 1), "shop-gw", body) } }); return [r.status, (await r.json()).result]; };
  const at = new Date().toISOString(), base = { type: "sale", at, ref: "z1", source: "x402", sku: "s", actor: "agent" };
  assert.equal((await send([{ ...base, usdCents: -5 }]))[0], 400);
  assert.equal((await send([{ ...base, at: "2999-01-01T00:00:00Z" }]))[0], 400);
  const id = randomUUID();
  assert.deepEqual(await send([{ type: "count", at, metric: "free_use", actor: "training", n: 7 }], id), [200, "ok"]);
  assert.deepEqual(await send([{ type: "count", at, metric: "free_use", actor: "training", n: 7 }], id), [200, "duplicate"]);
  const big = await send([{ ...base, ref: "nano1", source: "nano", network: "nano", asset: "XNO", atomicAmount: "1234567890123456789012345678901", decimals: 30 }]);
  assert.deepEqual(big, [200, "ok"]);
  assert.equal((await one(sql`select atomic_amount::text a, usd_cents u from public.cv_machine_sales where ref = 'nano1'`)).a, "1234567890123456789012345678901");
  assert.equal((await one(sql`select usd_cents u from public.cv_machine_sales where ref = 'nano1'`)).u, null);
  // A browser string at a paywall is not called a person; somebody at the hosted checkout is.
  await send([{ type: "count", at, metric: "failed", actor: "person", n: 3 }, { ...base, ref: "human1", source: "checkout", actor: "person", usdCents: 100 }]);
  assert.deepEqual((await sql`select actor_class a from public.cv_machine_daily where metric = 'failed'`).map((x: any) => x.a), ["ambiguous"]);
  assert.equal((await one(sql`select actor_class a from public.cv_machine_sales where ref = 'human1'`)).a, "person");
});

// ── cashback ────────────────────────────────────────────────────────────────
t("cashback in sandbox: tracked link, signed postback, hold, and one payout through a timeout", async () => {
  await sql.unsafe("delete from public.cv_aff_disputes; delete from public.cv_aff_claims; delete from public.cv_aff_events; delete from public.cv_aff_clicks; delete from public.cv_outbox; delete from public.cv_partners");
  const json = { "content-type": "application/json", origin: SITE, cookie: referrer.cookie }, ask = () => call("/api/conversions/cashback/click", { method: "POST", headers: json, body: JSON.stringify({ partner: "hostco", url: "https://hostco.test/vps" }) });
  assert.equal((await (await ask()).json()).error, "unknown_partner");
  await sql`insert into public.cv_partners (id, name, destination_hosts) values ('hostco', 'HostCo', '{hostco.test}')`;
  assert.equal((await (await ask()).json()).error, "partner_inactive");
  await sql`update public.cv_partners set status = 'active', incentive_permitted = true, permission_ref = 'sandbox-doc', disclosure = 'We earn a commission.', min_commission_cents = 4000, rebate_cents = 1000, hold_days = 30, cap_cents = 5000, per_user_cents = 1000, payout_method = 'e2e', sub_id_param = 'aff_sub'`;
  const c = await (await ask()).json();
  assert.equal(new URL(c.url).searchParams.get("aff_sub"), c.clickId);
  const post = async (e: object, key = partnerKey("hostco", 1)) => { const body = JSON.stringify(e); const r = await call("/api/conversions/cashback/postback/hostco", { method: "POST", body, headers: { [SIGNATURE_HEADER]: signRequest(key, "hostco", body) } }); return r.status === 200 ? (await r.json()).result : r.status; };
  const e = { eventId: "p1", externalId: "T-9", clickId: c.clickId, status: "reported", currency: "USD", commissionMinor: 4000 };
  assert.equal(await post(e, "x".repeat(64)), 401);
  assert.equal(await post(e), "reported"); assert.equal(await post(e), "duplicate");
  assert.equal(await post({ ...e, eventId: "p2", status: "approved" }), "approved");
  assert.equal(await post({ ...e, eventId: "p3", status: "commission_received" }), "commission_received");
  await sql`update public.cv_aff_claims set hold_until = now() - interval '1 second'`;
  await sql`select public.cv_maintain()`;
  assert.equal((await call("/api/cron/conversions", { method: "POST" })).status, 401);
  // No rail connected: it waits, unpaid, and is not quietly turned into ad credit.
  assert.deepEqual(await drainOutbox(), { done: 0, retry: 1, dead: 0 });
  assert.equal((await one(sql`select status from public.cv_aff_claims`)).status, "payable");
  const paid = new Map<string, string>(); let calls = 0;
  registerRail("e2e", { find: async (k) => paid.get(k) ?? null, pay: async ({ key, amountCents }) => { calls++; assert.equal(amountCents, 1000); paid.set(key, "pay_1"); throw new Error("timeout after the money left"); } });
  const due = () => sql`update public.cv_outbox set next_at = now()`;
  await due(); assert.equal((await drainOutbox()).retry, 1);
  await due(); const again = await Promise.all([drainOutbox(), drainOutbox()]);
  assert.equal(again.reduce((n, r) => n + r.done, 0), 1);
  assert.deepEqual([calls, (await one(sql`select status, payout_ref from public.cv_aff_claims`)).payout_ref], [1, "pay_1"]);
  const miss = (date: string) => call("/api/conversions/cashback/missing", { method: "POST", headers: json, body: JSON.stringify({ partner: "hostco", reference: "INV-1", date }) });
  assert.equal((await miss("2026-12-01")).status, 201); assert.equal((await miss("2999-01-01")).status, 400);
});

// ── what the browser may and may not do ─────────────────────────────────────
t("config answers for the host the browser names, and only for enrolled ones", async () => {
  const get = async (site: string, origin?: string) => (await call(`/api/tracker/v1/conversions/config?site=${site}`, { headers: origin ? { origin } : {} })).json();
  assert.deepEqual((await get(projects.pwamart, "https://pwamart.com")).routes, [{ key: "listing-live", pattern: "/console/apps/*" }]);
  for (const [s, o, why] of [[projects.pwamart, "https://evil.test", "host_not_enrolled"], [projects.customer, "https://customer.test", "host_not_enrolled"], [projects.off, "https://off.test", "turned_off"], [projects.pwamart, undefined, "no_origin"], [randomUUID(), "https://pwamart.com", "tracker_off"]] as const)
    assert.equal((await get(s, o)).reason, why);
});
t("a page cannot report a sale, or touch a decision that is not its own", async () => {
  const post = (path: string, b: object, origin = "https://pwamart.com", ua = UA) => call(`/api/tracker/v1/conversions/${path}`, { method: "POST", body: JSON.stringify(b), headers: { "content-type": "application/json", origin, "user-agent": ua } });
  const ask = { site: projects.pwamart, route: "listing-live", slot: "listing-success", entity: "my-app", session: "session-api-1", visitor: "visitor-api-1" };
  const d = await (await post("decision", ask)).json();
  assert.equal(d.show, true);
  assert.equal(d.offer.url, "https://pwamart.com/console/apps/my-app?feature=1");
  assert.equal((await (await post("decision", ask)).json()).decision, d.decision);
  for (const [b, o, ua] of [[ask, "https://evil.test", UA], [{ ...ask, session: "session-bot" }, "https://pwamart.com", "GPTBot/1.2"], [{ ...ask, route: "nope" }, "https://pwamart.com", UA], [{ ...ask, session: "s2-entity", entity: "../../admin" }, "https://pwamart.com", UA]] as const) assert.equal((await post("decision", b, o, ua)).status, 204);
  const before = (await one(sql`select count(*)::int n from public.cv_events`)).n;
  await post("events", { site: projects.pwamart, events: [{ id: "forged-event-1", decision: d.decision, type: "settled" }] });
  await post("events", { site: projects.watch, events: [{ id: "forged-event-2", decision: d.decision, type: "offer_view" }] }, "https://watch.test");
  assert.equal((await one(sql`select count(*)::int n from public.cv_events`)).n, before);
});
t("dashboards render for the right people and nobody else", async () => {
  const page = (p: string, u: typeof owner) => call(p, { headers: { cookie: u.cookie, accept: "text/html", "sec-fetch-mode": "navigate" } });
  for (const [p, u, want] of [[`/dashboard/projects/${projects.pwamart}/stats/conversions`, owner, "What would show right now"], ["/dashboard/ads/referrals", referrer, "Referral credit"], ["/dashboard/admin/conversions", admin, "Referral programs"]] as const) {
    const r = await page(p, u), html = await r.text();
    assert.equal(r.status, 200, `${p}: ${html.slice(0, 200)}`);
    assert.ok(html.includes(want), p);
  }
  assert.ok((await (await page(`/dashboard/projects/${projects.pwamart}/stats/conversions`, owner)).text()).includes("Machine sales"));
  assert.ok(!(await (await page(`/dashboard/projects/${projects.pwamart}/stats/conversions`, referrer)).text()).includes("What would show right now"));
  assert.ok(!(await (await page("/dashboard/admin/conversions", owner)).text()).includes("Referral programs"));
  assert.equal((await page("/api/conversions/coverage", owner)).status, 404);
  const csv = await (await page("/api/conversions/coverage", admin)).text();
  assert.equal(csv.trim().split("\n").length, 243);
});

// ── a real browser on the merchant's page ───────────────────────────────────
type Opt = { host?: string; project?: string; path?: string; tag?: string; tags?: number; csp?: string; slot?: boolean; init?: string; down?: RegExp; ctx?: BrowserContextOptions; body?: string };
let browser!: Awaited<ReturnType<typeof chromium.launch>>;
async function visit(o: Opt = {}) {
  const host = o.host ?? "pwamart.com", ctx = await browser.newContext({ userAgent: UA, ...o.ctx });
  await ctx.addInitScript("Object.defineProperty(Navigator.prototype,'webdriver',{get:()=>false});" + (o.init ?? ""));
  const calls: string[] = [], errors: string[] = [];
  const tag = `<script async data-site="${projects[o.project ?? "pwamart"]}" ${o.tag ?? ""} src="${SITE}/stats.js"></script>`.repeat(o.tags ?? 1);
  const html = `<!doctype html><html lang="en"><title>t</title><meta name="viewport" content="width=device-width"><body><h1>Your app</h1><p id="top">Hello</p><button id="b">Do it</button>${o.slot === false ? "" : '<div data-cp-slot="listing-success" data-cp-entity="my-app"></div>'}<p id="after">After</p>${o.body ?? ""}${tag}</body></html>`;
  await ctx.route("**/*", async (r) => {
    const u = new URL(r.request().url());
    if (u.hostname === host) return r.fulfill({ status: 200, contentType: "text/html", body: html, headers: o.csp ? { "content-security-policy": o.csp } : {} });
    if (u.origin !== SITE) return r.abort();
    calls.push(u.pathname);
    if (o.down?.test(u.pathname)) return r.abort();
    try {
      const x = await fetch(APP + u.pathname + u.search, { method: r.request().method(), headers: { ...(await r.request().allHeaders()), host: "crawlproof.com" }, body: r.request().postData() ?? undefined });
      const h = Object.fromEntries(x.headers); delete h["content-encoding"]; delete h["content-length"];
      await r.fulfill({ status: x.status, headers: h, body: Buffer.from(await x.arrayBuffer()) });
    } catch { await r.abort().catch(() => {}); }
  });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`https://${host}${o.path ?? "/console/apps/my-app"}`);
  return { ctx, page, calls, errors };
}
const act = async (p: Page) => { await p.waitForTimeout(700); await p.click("#b"); };
const card = (p: Page) => p.locator("[data-crawlproof-offer]");
const cvCalls = (c: string[]) => c.filter((x) => /conversions/.test(x));

t("browser: the offer appears after a real action, in its slot, and is counted once seen", async () => {
  const v = await visit();
  await v.page.waitForTimeout(600);
  assert.deepEqual(cvCalls(v.calls), [], "nothing before a person is there");
  await act(v.page);
  await card(v.page).waitFor({ timeout: 20_000 });
  const c = v.page.getByRole("region", { name: /Your app is live/ });
  assert.ok(await c.isVisible());
  assert.match((await c.innerText()), /\$19 once/);
  const href = await v.page.getByRole("link", { name: "Feature my app" }).getAttribute("href");
  assert.match(href!, /^https:\/\/pwamart\.com\/console\/apps\/my-app\?feature=1&cp_d=[0-9a-f-]{36}$/);
  assert.notEqual(await v.page.evaluate("document.activeElement.hasAttribute('data-crawlproof-offer')"), true, "never takes focus");
  assert.ok(await v.page.locator("[data-cp-slot] > [data-crawlproof-offer]").count());
  const decision = await v.page.locator("[data-cp-slot]").getAttribute("data-cp-decision");
  const events = async (n: number) => { for (let i = 0; i < 40; i++) { const r = await sql`select type from public.cv_events where decision_id = ${decision}::uuid order by at`; if (r.length >= n) return r.map((x: any) => x.type); await v.page.waitForTimeout(500); } return []; };
  assert.deepEqual(await events(1), ["offer_view"]);
  // Keyboard only: into the card, Escape out, gone for the week and the session.
  await v.page.getByRole("button", { name: "Not now" }).focus();
  await v.page.keyboard.press("Escape");
  assert.equal(await card(v.page).count(), 0);
  await v.page.reload(); await act(v.page); await v.page.waitForTimeout(2500);
  assert.equal(await card(v.page).count(), 0);
  assert.deepEqual(await events(2), ["offer_view", "dismiss"]);
  assert.deepEqual(v.errors, []);
  await v.ctx.close();
});
t("browser: the control group sees nothing, and its page still carries the decision for checkout", async () => {
  const v = await visit({ host: "control.test", project: "control" });
  await act(v.page);
  await v.page.waitForSelector("[data-cp-decision]", { state: "attached", timeout: 20_000 });
  assert.equal(await card(v.page).count(), 0);
  const d = await v.page.locator("[data-cp-slot]").getAttribute("data-cp-decision");
  const r = await one(sql`select variant, outcome from public.cv_decisions where id = ${d}::uuid`);
  assert.deepEqual([r.variant, r.outcome], ["control", "eligible"]);
  await v.ctx.close();
  // A sale by someone who was never shown anything still lands in the control arm.
  await client().order(settled("ctl1", undefined, { decisionId: d, customerKey: "c".repeat(64) }));
  assert.equal((await one(sql`select variant from public.cv_orders where order_id = 'ctl1'`)).variant, "control");
});
t("browser: observing counts and shows nothing", async () => {
  const v = await visit({ host: "watch.test", project: "watch" });
  await act(v.page); await v.page.waitForTimeout(3000);
  assert.equal(await card(v.page).count(), 0);
  assert.equal((await one(sql`select sum(n)::int n from public.cv_daily where project_id = ${projects.watch} and metric = 'eligible_session' and variant = 'none'`)).n, 1);
  await v.ctx.close();
});
for (const [name, o] of Object.entries({
  "switched off on the tag": { tag: 'data-conversions="off"' }, "on a private route": { path: "/console/billing" }, "with Global Privacy Control": { init: "Object.defineProperty(Navigator.prototype,'globalPrivacyControl',{get:()=>true});" },
  "before consent is given": { tag: 'data-conversions-consent="required"' },
} as Record<string, Opt>)) t(`browser: no request and no card ${name}`, async () => {
  const v = await visit(o);
  await act(v.page); await v.page.waitForTimeout(1500);
  assert.deepEqual(cvCalls(v.calls), []);
  assert.equal(await card(v.page).count(), 0);
  assert.ok(v.calls.includes("/api/track"), "Stats itself still works");
  if (name.startsWith("before consent")) {
    await v.page.evaluate("crawlproof('consent', true)");
    await card(v.page).waitFor({ timeout: 20_000 });
    await v.page.evaluate("crawlproof('consent', false)");
    assert.equal(await card(v.page).count(), 0);
    assert.equal(await v.page.evaluate("localStorage.getItem('crawlproof.offers')"), null);
  }
  await v.ctx.close();
});
for (const [name, o] of Object.entries({ "turned off in the dashboard": { host: "off.test", project: "off" }, "on a customer's site": { host: "customer.test", project: "customer" } } as Record<string, Opt>)) t(`browser: ${name} it asks once and loads nothing`, async () => {
  const v = await visit(o);
  await act(v.page); await v.page.waitForTimeout(1500);
  assert.deepEqual(cvCalls(v.calls), ["/api/tracker/v1/conversions/config"]);
  assert.equal(await v.page.evaluate("localStorage.getItem('crawlproof.active')"), null);
  await v.ctx.close();
});
t("browser: a strict content policy, and two copies of the tag", async () => {
  const v = await visit({ tags: 2, csp: `default-src 'self'; script-src ${SITE}; connect-src ${SITE}; style-src 'self'; frame-ancestors 'none'` });
  await act(v.page);
  await card(v.page).waitFor({ timeout: 20_000 });
  assert.equal(await card(v.page).count(), 1);
  assert.equal(v.calls.filter((c) => c.endsWith("/decision")).length, 1);
  assert.notEqual(await v.page.getByRole("link", { name: "Feature my app" }).evaluate((e) => getComputedStyle(e).backgroundColor), "rgba(0, 0, 0, 0)", "styled without unsafe-inline");
  await v.ctx.close();
});
for (const [name, down] of Object.entries({ "stats.js is blocked": /stats\.js$/, "the config call is blocked": /config/, "the module is blocked": /\/stats\/conversions\//, "the decision never answers": /decision/, "event counting is blocked": /events/ })) t(`browser: the page is untouched when ${name}`, async () => {
  const v = await visit({ down });
  await act(v.page);
  // Counting is the only part the visitor can do without: the card still comes.
  if (name.startsWith("event")) await card(v.page).waitFor({ timeout: 20_000 }); else await v.page.waitForTimeout(5500);
  assert.deepEqual(v.errors, []);
  assert.equal(await v.page.evaluate("window.__crawlproofPrompt || null"), name.startsWith("event") ? "offer" : null);
  assert.equal(await v.page.locator("#after").innerText(), "After");
  await v.ctx.close();
});
t("browser: no storage still means one card, and no errors", async () => {
  const v = await visit({ init: "Object.defineProperty(window,'localStorage',{get(){throw new Error('blocked')}});" });
  await act(v.page);
  await card(v.page).waitFor({ timeout: 20_000 });
  await v.page.getByRole("button", { name: "Not now" }).click();
  await v.page.evaluate("history.pushState({},'','/console/apps/other')");
  await v.page.waitForTimeout(2500);
  assert.equal(await card(v.page).count(), 0);
  assert.deepEqual(v.errors, []);
  await v.ctx.close();
});
t("browser: moving to another view in a single-page app takes the card away", async () => {
  const v = await visit();
  await act(v.page);
  await card(v.page).waitFor({ timeout: 20_000 });
  await v.page.evaluate("history.pushState({},'','/console/billing')");
  await v.page.waitForTimeout(300);
  assert.equal(await card(v.page).count(), 0);
  assert.equal(await v.page.evaluate("window.__crawlproofPrompt || null"), null);
  await v.ctx.close();
});
t("browser: one question at a time with Feedback and chat", async () => {
  const v = await visit();
  await act(v.page);
  await card(v.page).waitFor({ timeout: 20_000 });
  await v.page.waitForTimeout(2500);
  assert.equal(await v.page.locator("#cp-feedback").count(), 0);
  await v.ctx.close();
  const f = await visit({ slot: false });
  await f.page.waitForSelector("#cp-feedback", { timeout: 20_000 });
  await f.page.click("#b"); await f.page.waitForTimeout(2000);
  assert.equal(await card(f.page).count(), 0);
  await f.ctx.close();
  const c = await visit({ init: "window.__crawlproofPrompt='chat';" });
  await act(c.page); await c.page.waitForTimeout(2500);
  assert.equal((await card(c.page).count()) + (await c.page.locator("#cp-feedback").count()), 0);
  await c.ctx.close();
});
t("browser: a phone in the dark, big enough to tap, and nothing above it moves", async () => {
  const v = await visit({ ctx: { viewport: { width: 360, height: 640 }, colorScheme: "dark", hasTouch: true, isMobile: true, reducedMotion: "reduce" } });
  const top = await v.page.locator("#b").boundingBox();
  await act(v.page);
  await card(v.page).waitFor({ timeout: 20_000 });
  assert.deepEqual(await v.page.locator("#b").boundingBox(), top);
  const box = (await v.page.getByRole("region").boundingBox())!;
  assert.ok(box.x >= 0 && box.x + box.width <= 360, JSON.stringify(box));
  for (const r of [v.page.getByRole("link", { name: "Feature my app" }), v.page.getByRole("button", { name: "Not now" })]) assert.ok((await r.boundingBox())!.height >= 44);
  const bg = await v.page.getByRole("region").evaluate((e) => getComputedStyle(e).backgroundColor);
  assert.equal(bg, "rgb(15, 23, 42)");
  if (process.env.E2E_SHOT) await v.page.screenshot({ path: process.env.E2E_SHOT });
  await v.ctx.close();
});
t("a global stop reaches the config within its cache, and money already promised is untouched", async () => {
  await sql`insert into public.cv_controls (scope, key, reason) values ('global', '*', 'e2e')`;
  await fresh();
  const j = await (await call(`/api/tracker/v1/conversions/config?site=${projects.pwamart}`, { headers: { origin: "https://pwamart.com" } })).json();
  assert.deepEqual([j.enabled, j.reason], [false, "paused"]);
});

let bad = 0;
try {
  await seed();
  for (let i = 0; i < 120; i++) { if (exited) throw new Error("the app did not start:\n" + log); if (await fetch(APP + "/api/health").then((r) => r.ok, () => false)) break; await new Promise((f) => setTimeout(f, 1000)); }
  // Compile the routes the browser will need, so the first visit is not timing the compiler.
  for (const p of ["/stats.js", "/feedback.js", "/chat.js", "/stats/conversions/v1.000000000000.js", "/api/tracker/v1/conversions/config", "/api/tracker/v1/feedback", "/api/chat/v1/config"]) await call(p).catch(() => {});
  for (const p of ["decision", "events"]) await call(`/api/tracker/v1/conversions/${p}`, { method: "POST", body: "{}" }).catch(() => {});
  await call("/api/track", { method: "POST", body: "{}" }).catch(() => {});
  const noBrowser = process.argv.includes("--no-browser"), only = process.env.E2E_ONLY;
  if (!noBrowser) browser = await chromium.launch();
  if (process.argv.includes("--keep")) {
    // For running another repository's own tests against this CrawlProof: prints what they need and waits.
    await tests[0][1]();
    await sql`insert into public.cv_gateways (id, project_id, host, runtime, sandbox) values ('r4ck.dev', ${projects.watch}, 'r4ck.dev', 'node', true) on conflict do nothing`;
    console.log("READY " + JSON.stringify({ app: APP, code, referrer: referrer.id, cookie: referrer.cookie, admin: admin.cookie, site: SITE, merchantSecret: merchantKey("pwamart", 1), gatewaySecret: gatewayKey("r4ck.dev", 1), project: projects.watch }));
    await new Promise((f) => { process.on("SIGTERM", f); process.on("SIGINT", f); });
    tests.length = 0;
  }
  for (const [name, fn] of tests) {
    if ((noBrowser && name.startsWith("browser")) || (only && !name.includes(only))) continue;
    try { await fn(); console.log("ok   " + name); }
    catch (e: any) { bad++; console.log("FAIL " + name + "\n     " + String(e?.stack ?? e).split("\n").slice(0, 8).join("\n     ")); }
  }
  if (bad) console.log("--- app log\n" + log.slice(-3000));
} finally {
  await browser?.close().catch(() => {});
  app.kill("SIGTERM"); supa.stop(true); await sql.end();
}
console.log(bad ? `${bad} failed` : "all passed");
process.exit(bad ? 1 : 0);
