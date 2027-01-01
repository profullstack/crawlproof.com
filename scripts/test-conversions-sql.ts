// Money tests for supabase/migrations/20270101180000_conversions.sql, run against a
// DISPOSABLE Postgres (it writes and deletes rows):
//
//   docker run -d --name cvdb -e POSTGRES_HOST_AUTH_METHOD=trust -p 127.0.0.1:55432:5432 postgres:17-alpine
//   CONVERSIONS_TEST_DB=postgres://postgres@127.0.0.1:55432/postgres bun scripts/test-conversions-sql.ts --setup
//
// --setup creates the stub tables and applies the migration. Without it the
// database must already have the migration, e.g. a schema-only copy of production,
// which also runs the real ad_charge_click.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

// Typed loosely: the app is type-checked without Bun's own types.
const { SQL } = (await import("bun" as string)) as { SQL: any };
const url = process.env.CONVERSIONS_TEST_DB;
if (!url || !/@(127\.0\.0\.1|localhost|172\.)/.test(url)) throw new Error("CONVERSIONS_TEST_DB must point at a local throwaway database");
const sql = new SQL(url, { max: 12 });
if (process.argv.includes("--setup")) {
  await sql.unsafe(readFileSync("tests/sql/conversions-stub.sql", "utf8"));
  await sql.unsafe(readFileSync("supabase/migrations/20270101180000_conversions.sql", "utf8"));
}

const P = "t_prog", M = "t_shop", M2 = "t_shop2";
let n = 0;
const uid = () => crypto.randomUUID();
const one = async (q: any) => (await q)[0];
async function user(admin = false) {
  const id = uid();
  await sql`insert into auth.users (id, email) values (${id}, ${id + "@test.invalid"})`;
  await sql`insert into public.profiles (id, email) values (${id}, ${id + "@test.invalid"}) on conflict do nothing`;
  await sql`update public.profiles set is_admin = ${admin}, credits_balance = 0, ad_bonus_credits = 0 where id = ${id}`;
  return id;
}
const bonus = async (u: string) => (await one(sql`select ad_bonus_credits b from public.profiles where id = ${u}`)).b as number;
async function reset(over: Record<string, number> = {}) {
  const c = { budget: 100000, daily: 100000, monthly: 100000, per: 100000, ...over };
  await sql.unsafe(`delete from public.cv_controls; delete from public.cv_outbox; delete from public.cv_alerts; delete from public.cv_order_events; delete from public.cv_refunds;
    delete from public.cv_rewards; delete from public.cv_orders; delete from public.cv_buyers; delete from public.cv_debts; delete from public.cv_referrals; delete from public.cv_links; delete from public.cv_identities;
    delete from public.cv_destinations where merchant_id like 't_%'; delete from public.cv_merchants where id like 't_%'; delete from public.cv_programs where id like 't_%';`);
  await sql`insert into public.cv_programs (id, name, status, terms, reward_cents, min_order_cents, budget_cents, daily_cents, monthly_cents, per_referrer_cents)
            values (${P}, 'test', 'active', 'terms', 500, 1500, ${c.budget}, ${c.daily}, ${c.monthly}, ${c.per})`;
  for (const m of [M, M2]) {
    await sql`insert into public.cv_merchants (id, name, program_id, eligible_products) values (${m}, ${m}, ${P}, '{featured_week}')`;
    await sql`insert into public.cv_destinations (key, merchant_id, label, url) values (${m}, ${m}, 'x', 'https://example.test/')`;
  }
}
async function link(owner: string, m = M) {
  const code = ("T" + uid().replace(/-/g, "")).slice(0, 16);
  await sql`insert into public.cv_links (code, program_id, owner_id, destination_key, policy_version) values (${code}, ${P}, ${owner}, ${m}, 1)`;
  return code;
}
async function visit(code: string, m = M) {
  const h = uid();
  await sql`insert into public.cv_tokens (token_hash, code, merchant_id, expires_at) values (${h}, ${code}, ${m}, now() + interval '10 minutes')`;
  return h;
}
const exchange = (h: string, m = M) => one(sql`select * from public.cv_exchange(${h}, ${m})`);
const bind = (ref: string, buyer: string | null, o: { m?: string; prior?: number | null; internal?: boolean } = {}) =>
  one(sql`select * from public.cv_bind(${ref}::uuid, ${o.m ?? M}, ${buyer}, ${o.prior === undefined ? 0 : o.prior}::int, ${o.internal ?? false})`);
async function store(m: string, p: Record<string, unknown>, eventId = "e" + ++n) {
  const r = await one(sql`insert into public.cv_order_events (merchant_id, event_id, payload) values (${m}, ${eventId}, ${p}::jsonb) on conflict do nothing returning id`);
  return r?.id as string | undefined;
}
const run = async (id: string | undefined) => (id === undefined ? "replay" : (await one(sql`select public.cv_process_order_event(${id}::bigint) r`)).r as string);
const send = async (p: Record<string, unknown>, m = M, e?: string) => run(await store(m, p, e));
const order = (orderId: string, buyerKey: string | null, cents: number, referralId?: string, x: object = {}) => ({
  orderId, buyerKey, priorOrders: 0, product: "featured_week", currency: "USD", eligibleNetMinor: cents, referralId, status: "settled", occurredAt: new Date().toISOString(), ...x,
});
async function referred(cents: number, o: { m?: string; owner?: string } = {}) {
  const owner = o.owner ?? (await user()), buyer = "b" + uid(), m = o.m ?? M;
  const ref = (await exchange(await visit(await link(owner, m), m), m)).referral_id as string;
  const b = await bind(ref, buyer, { m });
  const id = "o" + ++n;
  const out = await send(order(id, buyer, cents, ref), m);
  return { owner, buyer, ref, id, out, bound: b };
}
const reward = (id: string, m = M) => one(sql`select * from public.cv_rewards where merchant_id = ${m} and order_id = ${id}`);
const mature = (id: string) => sql`update public.cv_rewards set release_at = now() - interval '1 second' where order_id = ${id}`;
const maintain = async () => (await one(sql`select public.cv_maintain() r`)).r;

const tests: [string, () => Promise<void>][] = [];
const t = (name: string, fn: () => Promise<void>) => tests.push([name, fn]);

t("$14.99 earns 0, $15.00 and $19.00 earn 500 pending cents", async () => {
  await reset();
  const got: number[] = [];
  for (const c of [1499, 1500, 1900]) {
    const r = await reward((await referred(c)).id);
    if (r) assert.equal(r.status, "pending");
    got.push(r?.amount_cents ?? 0);
  }
  assert.deepEqual(got, [0, 500, 500]);
});
t("a $10 first purchase earns nothing, and the later $19 one is a repeat", async () => {
  await reset();
  const a = await referred(1000);
  assert.equal(a.out, "below_threshold");
  const ref = (await exchange(await visit(await link(await user())))).referral_id;
  assert.equal((await bind(ref, a.buyer)).reason, "not_a_new_customer");
  await send(order("later", a.buyer, 1900, ref));
  assert.equal((await sql`select 1 from public.cv_rewards`).length, 0);
});
t("the reward is held for 14 days, then lands in the ad-only balance once", async () => {
  await reset();
  const a = await referred(1900);
  const r = await reward(a.id);
  assert.ok(new Date(r.release_at).getTime() - Date.now() > 13.9 * 864e5);
  await maintain();
  assert.equal(await bonus(a.owner), 0);
  await mature(a.id);
  await Promise.all([maintain(), maintain(), maintain()]);
  assert.equal(await bonus(a.owner), 100); // 100 credits at 5 cents = $5
  assert.equal((await one(sql`select credits_balance c from public.profiles where id = ${a.owner}`)).c, 0);
});
t("concurrent webhooks with different event ids for one order give one reward", async () => {
  await reset();
  const owner = await user(), buyer = "b" + uid();
  const ref = (await exchange(await visit(await link(owner)))).referral_id;
  await bind(ref, buyer);
  const ids = await Promise.all(Array.from({ length: 8 }, () => store(M, order("same", buyer, 1900, ref))));
  const outs = await Promise.all(ids.map(run));
  assert.equal(outs.filter((o) => o === "reward_pending").length, 1);
  assert.equal(outs.filter((o) => o === "already_settled").length, 7);
  const f = await Promise.all(Array.from({ length: 4 }, () => send({ orderId: "same", status: "fulfilled" })));
  assert.equal(f.filter((x) => x === "fulfilled").length, 1);
});
t("an exact replay of an event changes nothing", async () => {
  await reset();
  const a = await referred(1900);
  const id = await store(M, order("rep", "b" + uid(), 1900), "fixed");
  await run(id);
  assert.equal(await run(id), "duplicate");
  assert.equal(await store(M, order("rep", "x", 1900), "fixed"), undefined);
  assert.equal((await sql`select 1 from public.cv_rewards where order_id = ${a.id}`).length, 1);
});
t("the same buyer on two sites at the same moment earns at most one reward", async () => {
  await reset();
  const buyer = "b" + uid();
  const r1 = (await exchange(await visit(await link(await user())))).referral_id;
  const r2 = (await exchange(await visit(await link(await user(), M2), M2), M2)).referral_id;
  const b = await Promise.all([bind(r1, buyer), bind(r2, buyer, { m: M2 })]);
  assert.equal(b.filter((x) => x.status === "reserved").length, 1);
  await Promise.all([send(order("s1", buyer, 1900, r1)), send(order("s2", buyer, 1900, r2), M2)]);
  assert.ok((await sql`select 1 from public.cv_rewards`).length <= 1);
  assert.equal((await sql`select 1 from public.cv_buyers where buyer_key = ${buyer}`).length, 1);
});
t("$19 refunded by $4 still qualifies; one more cent reverses it once", async () => {
  await reset();
  const a = await referred(1900);
  const refund = (refundId: string, refundMinor: number) => send({ orderId: a.id, status: "refunded", refundId, refundMinor });
  assert.equal(await refund("r1", 400), "refund_recorded");
  assert.equal((await reward(a.id)).status, "pending");
  assert.equal(await refund("r1", 400), "refund_duplicate"); // same refund, new event id
  assert.equal((await reward(a.id)).status, "pending");
  assert.equal(await refund("r2", 1), "reward_reversed");
  assert.equal(await refund("r3", 100), "refund_recorded");
  assert.equal((await reward(a.id)).status, "reversed");
  assert.equal((await sql`select 1 from public.cv_ledger where transition = 'reversed'`).length, 1);
  await mature(a.id); await maintain();
  assert.equal(await bonus(a.owner), 0);
  const b = await referred(1900); // the same refund id on another order is another refund
  assert.equal(await send({ orderId: b.id, status: "refunded", refundId: "r1", refundMinor: 1900 }), "reward_reversed");
});
t("a refund that arrives before settlement is not forgotten, and nothing comes back", async () => {
  await reset();
  const owner = await user(), buyer = "b" + uid();
  const ref = (await exchange(await visit(await link(owner)))).referral_id;
  await bind(ref, buyer);
  await send({ orderId: "early", status: "refunded", refundId: "x", refundMinor: 1900 });
  assert.equal(await send(order("early", buyer, 1900, ref)), "below_threshold");
  assert.equal(await send(order("early", buyer, 1900, ref)), "already_settled");
  assert.equal(await send({ orderId: "early", status: "failed" }), "stale_ignored");
  assert.equal((await sql`select 1 from public.cv_rewards`).length, 0);
});
t("reversing spent credit takes the unused part first and offsets the rest from later rewards only", async () => {
  await reset();
  const a = await referred(1900);
  await mature(a.id); await maintain();
  await sql`update public.profiles set credits_balance = 50 where id = ${a.owner}`;
  await sql`update public.profiles set ad_bonus_credits = ad_bonus_credits - 30 where id = ${a.owner}`; // ads spent $1.50
  assert.equal((await reward(a.id)).used, 30);
  await send({ orderId: a.id, status: "refunded", refundId: "z", refundMinor: 1900 });
  assert.equal(await bonus(a.owner), 0);
  assert.equal((await one(sql`select credits_balance c from public.profiles where id = ${a.owner}`)).c, 50); // paid credit untouched
  assert.equal((await one(sql`select credits c from public.cv_debts where user_id = ${a.owner}`)).c, 30);
  const b = await referred(1900, { owner: a.owner });
  await mature(b.id); await maintain();
  assert.equal(await bonus(a.owner), 70);
  // Reversing the reward that paid the debt opens the debt again.
  await send({ orderId: b.id, status: "refunded", refundId: "z2", refundMinor: 1900 });
  assert.equal(await bonus(a.owner), 0);
  assert.equal((await one(sql`select credits c from public.cv_debts where user_id = ${a.owner}`)).c, 30);
});
t("unused credit expires 90 days after release; other bonus credit stays", async () => {
  await reset();
  const a = await referred(1900);
  await mature(a.id); await maintain();
  const r = await reward(a.id);
  assert.ok(Math.abs(new Date(r.expires_at).getTime() - Date.now() - 90 * 864e5) < 36e5 * 2);
  await sql`update public.profiles set ad_bonus_credits = ad_bonus_credits + 40 where id = ${a.owner}`;
  await sql`update public.profiles set ad_bonus_credits = ad_bonus_credits - 60 where id = ${a.owner}`;
  await sql`update public.cv_rewards set expires_at = now() - interval '1 second' where order_id = ${a.id}`;
  await maintain();
  assert.equal((await reward(a.id)).status, "expired");
  assert.equal(await bonus(a.owner), 40);
});
t("two requests for the last $5 of budget: one reservation, no overspend", async () => {
  for (const cap of ["budget", "daily", "monthly"]) {
    await reset({ [cap]: 500 });
    const refs = await Promise.all([0, 1].map(async () => (await exchange(await visit(await link(await user())))).referral_id));
    const out = await Promise.all(refs.map((r) => bind(r, "b" + uid())));
    assert.deepEqual(out.map((o) => o.status).sort(), ["rejected", "reserved"], cap);
    assert.equal(out.find((o) => o.status === "rejected")!.reason, "budget_exhausted");
    assert.equal((await one(sql`select sum(amount_cents)::int s from public.cv_reservations where status <> 'released'`)).s, 500);
  }
});
t("a released or expired reservation gives the budget back", async () => {
  await reset({ budget: 500 });
  const r1 = (await exchange(await visit(await link(await user())))).referral_id;
  await bind(r1, "b1" + uid());
  await sql`update public.cv_reservations set expires_at = now() - interval '3 days' where referral_id = ${r1}::uuid`;
  await maintain();
  const r2 = (await exchange(await visit(await link(await user())))).referral_id;
  assert.equal((await bind(r2, "b2" + uid())).status, "reserved");
});
t("the per-referrer cap holds", async () => {
  await reset({ per: 500 });
  const owner = await user();
  await referred(1900, { owner });
  assert.equal((await referred(1900, { owner })).bound.reason, "referrer_cap");
});
t("self-referral and internal accounts are refused", async () => {
  await reset();
  const owner = await user(), me = "b" + uid();
  await sql`insert into public.cv_identities values (${owner}, ${me})`;
  assert.equal((await bind((await exchange(await visit(await link(owner)))).referral_id, me)).reason, "self_referral");
  assert.equal((await bind((await exchange(await visit(await link(owner)))).referral_id, "b" + uid(), { internal: true })).reason, "internal_account");
});
t("a token works once, for its own merchant, before it expires", async () => {
  await reset();
  const code = await link(await user());
  const h = await visit(code);
  assert.equal((await exchange(h, M2)).reason, "unknown_token");
  const both = await Promise.all([exchange(h), exchange(h)]);
  assert.deepEqual(both.map((b) => b.reason).sort(), ["ok", "token_used"]);
  const old = await visit(code);
  await sql`update public.cv_tokens set expires_at = now() - interval '1 second' where token_hash = ${old}`;
  assert.equal((await exchange(old)).reason, "token_expired");
  const h2 = await visit(code);
  await sql`update public.cv_links set revoked_at = now() where code = ${code}`;
  assert.equal((await exchange(h2)).reason, "link_closed");
});
t("the first referral keeps the buyer, and another buyer cannot take a bound one", async () => {
  await reset();
  const buyer = "b" + uid();
  const a = (await exchange(await visit(await link(await user())))).referral_id, b = (await exchange(await visit(await link(await user())))).referral_id;
  await bind(a, buyer);
  assert.equal((await bind(b, buyer)).referral_id, a);
  assert.equal((await bind(a, "someone" + uid())).reason, "referral_taken");
});
t("a typed code works for its own merchant only", async () => {
  await reset();
  const code = await link(await user());
  assert.equal((await one(sql`select * from public.cv_referral_from_code(${code}, ${M2})`)).reason, "unknown_code");
  assert.equal((await one(sql`select * from public.cv_referral_from_code(${code}, ${M})`)).reason, "ok");
});
t("a shop that could not reach us before checkout still credits the referral, by the same rules", async () => {
  await reset();
  const owner = await user(), buyer = "b" + uid(), me = "b" + uid();
  await sql`insert into public.cv_identities values (${owner}, ${me})`;
  const visit1 = async () => (await exchange(await visit(await link(owner)))).referral_id as string;
  const a = await visit1();
  await send({ ...order("late", buyer, 1900, a), status: "created" });
  assert.equal((await one(sql`select status from public.cv_referrals where id = ${a}::uuid`)).status, "reserved");
  assert.equal(await send(order("late", buyer, 1900, a)), "reward_pending");
  assert.equal(await send(order("only-settled", "b" + uid(), 1900, await visit1())), "reward_pending");
  assert.equal(await send(order("self", me, 1900, await visit1())), "no_referral");
  assert.equal(await send(order("old", "b" + uid(), 1900, await visit1(), { priorOrders: 2 })), "no_referral");
  // Someone else's order cannot claim a referral that already has its buyer.
  assert.equal(await send(order("thief", "b" + uid(), 1900, a)), "no_referral");
  assert.equal((await sql`select 1 from public.cv_rewards`).length, 2);
});
t("unknown purchase history goes to a person, whose decision is audited", async () => {
  await reset();
  const admin = await user(true), owner = await user(), buyer = "b" + uid();
  const ref = (await exchange(await visit(await link(owner)))).referral_id;
  assert.equal((await bind(ref, buyer, { prior: null })).status, "review");
  assert.equal(await send(order("rv", buyer, 1900, ref)), "reward_in_review");
  await mature("rv"); await maintain();
  assert.equal(await bonus(owner), 0);
  const id = (await reward("rv")).id;
  await assert.rejects(async () => { await sql`select public.cv_review_reward(${id}::uuid, true, ${owner}::uuid, 'looks fine')`; });
  assert.equal((await one(sql`select public.cv_review_reward(${id}::uuid, true, ${admin}::uuid, 'checked by hand') r`)).r, true);
  await maintain();
  assert.equal(await bonus(owner), 100);
  assert.equal((await sql`select 1 from public.cv_audit where target = ${id}`).length, 1);
});
t("other currencies, deposits and internal orders earn nothing", async () => {
  await reset();
  const go = async (x: object) => {
    const buyer = "b" + uid(), ref = (await exchange(await visit(await link(await user())))).referral_id;
    await bind(ref, buyer);
    return send(order("x" + ++n, buyer, 1900, ref, x));
  };
  assert.equal(await go({ currency: "EUR" }), "currency_not_supported");
  assert.equal(await go({ product: "deposit" }), "product_not_eligible");
  assert.equal(await go({ internal: true }), "internal_account");
});
t("pausing stops new referrals and still honours what was promised", async () => {
  await reset();
  const buyer = "b" + uid(), owner = await user();
  const ref = (await exchange(await visit(await link(owner)))).referral_id;
  const later = (await exchange(await visit(await link(owner)))).referral_id;
  await bind(ref, buyer);
  await sql`insert into public.cv_controls (scope, key) values ('global', '*')`;
  assert.equal((await bind(later, "b" + uid())).reason, "program_closed");
  assert.equal(await send(order("kept", buyer, 1900, ref)), "reward_pending");
  await mature("kept"); await maintain();
  assert.equal(await bonus(owner), 100);
});
t("a worker that dies before processing leaves the event for the clock", async () => {
  await reset();
  const owner = await user(), buyer = "b" + uid();
  const ref = (await exchange(await visit(await link(owner)))).referral_id;
  await bind(ref, buyer);
  await store(M, order("crash", buyer, 1900, ref)); // stored, never run
  await store(M, { orderId: "bad", status: "settled", eligibleNetMinor: "not a number" });
  await maintain();
  assert.equal((await reward("crash")).status, "pending"); // the broken one did not stop it
  assert.equal((await sql`select 1 from public.cv_order_events where processed_at is null and attempts = 1 and error is not null`).length, 1);
});
t("spending and reversing at the same time never deadlocks or goes negative", async () => {
  await reset();
  for (let i = 0; i < 6; i++) {
    const a = await referred(1900);
    await mature(a.id); await maintain();
    await Promise.all([
      ...Array.from({ length: 5 }, () => sql`update public.profiles set ad_bonus_credits = ad_bonus_credits - 10 where id = ${a.owner} and ad_bonus_credits >= 10`),
      send({ orderId: a.id, status: "refunded", refundId: "q" + n, refundMinor: 1900 }),
    ]);
    assert.ok((await bonus(a.owner)) >= 0);
    const w = await reward(a.id), d = (await one(sql`select coalesce((select credits from public.cv_debts where user_id = ${a.owner}), 0) c`)).c;
    assert.equal(d, w.used); // exactly what was spent is owed
  }
});
t("sandbox merchants run the whole path and move no balance", async () => {
  await reset();
  await sql`update public.cv_merchants set sandbox = true where id = ${M}`;
  const a = await referred(1900);
  await mature(a.id); await maintain();
  assert.equal((await reward(a.id)).status, "available");
  assert.equal(await bonus(a.owner), 0);
});
t("reconciliation is quiet when right and loud when wrong", async () => {
  await reset();
  const a = await referred(1900);
  await mature(a.id);
  const ok = (await maintain()).alerts;
  assert.deepEqual(Object.keys(ok).filter((k) => /ledger|lots|over_budget|outcome/.test(k)), []);
  await sql`update public.cv_rewards set granted = granted - 1 where order_id = ${a.id}`;
  assert.equal((await one(sql`select public.cv_reconcile() r`)).r.ledger_mismatch, 1);
  await sql`update public.cv_rewards set granted = granted + 1 where order_id = ${a.id}`;
  await sql`select public.cv_reconcile()`;
  assert.ok((await one(sql`select resolved_at from public.cv_alerts where key = 'ledger_mismatch'`)).resolved_at);
});

t("browser events: analytics only, own decision only, never for the control arm", async () => {
  await reset();
  const owner = await user(), pid = uid(), other = uid();
  for (const p of [pid, other]) await sql`insert into public.projects (id, owner_id, name, url) values (${p}, ${owner}, 'p', 'https://p.test')`;
  const dec = (s: string, v: string) => one(sql`select * from public.cv_decide(${pid}, 'p.test', ${s}, 'r', 'off', 'x', ${v}, 'pilot', 'eligible', null, 'desktop')`);
  const a = await dec("s1", "treatment"), again = await dec("s1", "control"), c = await dec("s2", "control");
  assert.equal(again.decision_id, a.decision_id);
  assert.equal(again.decision_variant, "treatment");
  const ev = async (p: string, id: string, d: string, type: string) => (await one(sql`select public.cv_record_event(${p}, ${id}, ${d}::uuid, ${type}, null) r`)).r;
  assert.equal(await ev(pid, "event-0001", a.decision_id, "offer_view"), true);
  assert.equal(await ev(pid, "event-0001", a.decision_id, "offer_view"), false);
  assert.equal(await ev(pid, "event-0002", a.decision_id, "settled"), false);
  assert.equal(await ev(other, "event-0003", a.decision_id, "offer_view"), false);
  assert.equal(await ev(pid, "event-0004", c.decision_id, "offer_view"), false);
  const d = await one(sql`select sum(n)::int n from public.cv_daily where project_id = ${pid} and metric = 'eligible_session'`);
  assert.equal(d.n, 2);
});

// Cashback.
async function partner(over: Record<string, unknown> = {}) {
  await sql.unsafe("delete from public.cv_aff_claims; delete from public.cv_aff_events; delete from public.cv_aff_clicks; delete from public.cv_partners; delete from public.cv_controls;");
  const p = { status: "active", min: 4000, rebate: 1000, cap: 100000, per: 100000, ...over } as any;
  await sql`insert into public.cv_partners (id, name, status, destination_hosts, incentive_permitted, permission_ref, min_commission_cents, rebate_cents, hold_days, cap_cents, per_user_cents, payout_method, disclosure)
            values ('host', 'Host', ${p.status}, '{host.test}', true, 'doc-1', ${p.min}, ${p.rebate}, 30, ${p.cap}, ${p.per}, 'sandbox', 'We earn a commission.')`;
}
const click = async (u: string) => { const id = "k" + uid(); await sql`insert into public.cv_aff_clicks (id, partner_id, user_id, rebate_cents, expires_at) values (${id}, 'host', ${u}, 1000, now() + interval '30 days')`; return id; };
const post = async (p: object, e = "ae" + ++n) => (await one(sql`select public.cv_aff_event('host', ${e}, ${p}::jsonb) r`)).r as string;

t("cashback cannot be switched on without permission and margin", async () => {
  await partner();
  await assert.rejects(async () => { await sql`update public.cv_partners set permission_ref = null`; });
  await assert.rejects(async () => { await sql`update public.cv_partners set rebate_cents = 4000`; });
});
t("cashback: reported, approved, commission received, held, payable, paid once", async () => {
  await partner();
  const clickId = await click(await user()), b = { clickId, externalId: "tx1", currency: "USD", commissionMinor: 4000 };
  assert.equal(await post({ ...b, status: "reported" }), "reported");
  assert.equal(await post({ ...b, status: "approved" }, "dup"), "approved");
  assert.equal(await post({ ...b, status: "approved" }, "dup"), "duplicate");
  assert.equal(await post({ ...b, status: "commission_received" }), "commission_received");
  assert.equal(await post({ ...b, status: "approved" }), "stale_ignored");
  assert.equal((await maintain()).payable, 0);
  await sql`update public.cv_aff_claims set hold_until = now() - interval '1 second'`;
  const pays = await Promise.all([maintain(), maintain()]);
  assert.equal(pays.reduce((s, p) => s + p.payable, 0), 1);
  assert.equal((await sql`select 1 from public.cv_outbox where topic = 'cashback.payout'`).length >= 1, true);
  const id = (await one(sql`select id from public.cv_aff_claims`)).id;
  const paid = await Promise.all([1, 2].map(async () => (await one(sql`select public.cv_aff_paid(${id}::uuid, 'pay_1') r`)).r));
  assert.deepEqual(paid.sort(), [false, true]);
  assert.equal(await post({ ...b, status: "reversed" }), "review"); // already paid: a person, not a debit
});
t("cashback: rejected, underpaid, unknown click, reused click and a full cap never pay", async () => {
  await partner({ cap: 1000 });
  const u = await user(), c1 = await click(u);
  assert.equal(await post({ clickId: "nope", externalId: "a", currency: "USD", status: "reported" }), "unknown_click");
  assert.equal(await post({ clickId: c1, externalId: "a", currency: "USD", status: "reported" }), "reported");
  assert.equal(await post({ clickId: await click(u), externalId: "b", currency: "USD", status: "reported" }), "cap_reached");
  assert.equal(await post({ externalId: "a", status: "rejected" }), "rejected");
  assert.equal(await post({ externalId: "a", status: "commission_received", commissionMinor: 4000 }), "stale_ignored");
  assert.equal(await post({ clickId: c1, externalId: "c", currency: "USD", status: "reported" }), "click_already_used");
  const c2 = await click(u);
  await post({ clickId: c2, externalId: "d", currency: "USD", status: "reported" });
  assert.equal(await post({ externalId: "d", status: "commission_received", commissionMinor: 900 }), "review");
  await sql`update public.cv_aff_claims set hold_until = now() - interval '1 day'`;
  assert.equal((await maintain()).payable, 0);
  await partner({ status: "inactive" });
  assert.equal(await post({ clickId: await click(u), externalId: "e", currency: "USD", status: "reported" }), "partner_inactive");
});

const hasCharge = (await sql`select 1 from pg_proc where proname = 'ad_charge_click'`).length > 0;
if (hasCharge) t("a real ad click through ad_charge_click spends the reward and pays the publisher nothing", async () => {
  await reset();
  const a = await referred(1900);
  await mature(a.id); await maintain();
  const pub = await user(), camp = uid(), slot = uid(), pid = uid();
  await sql`insert into public.projects (id, owner_id, name, url) values (${pid}, ${pub}, 'pub', 'https://pub.test')`;
  await sql`insert into public.ad_campaigns (id, owner_id, name, destination_url, status, daily_budget_cents) values (${camp}, ${a.owner}, 'c', 'https://app.test', 'active', 10000)`;
  await sql`insert into public.ad_slots (id, owner_id, project_id) values (${slot}, ${pub}, ${pid})`;
  const cre = uid();
  await sql.unsafe(`insert into public.ad_creatives (id, owner_id, campaign_id, format) values ('${cre}', '${a.owner}', '${camp}', 'text_link')`);
  const r = await one(sql`select * from public.ad_charge_click(${camp}::uuid, ${slot}::uuid, ${cre}::uuid, null, 'v', 'ip', 'US', 'desktop', 4, 0.3)`);
  assert.equal(r.valid, true);
  assert.equal(r.charged_cents, 20);
  assert.equal(r.publisher_earn_cents, 0);
  assert.equal(await bonus(a.owner), 96);
  assert.equal((await reward(a.id)).used, 4);
});

let bad = 0;
for (const [name, fn] of tests) {
  try { await fn(); console.log("ok   " + name); }
  catch (e: any) { bad++; console.log("FAIL " + name + "\n     " + String(e?.message ?? e).split("\n").slice(0, 6).join("\n     ")); }
}
console.log(`${tests.length - bad}/${tests.length} passed${hasCharge ? " (with the real ad_charge_click)" : ""}`);
await reset(); await sql.end();
process.exit(bad ? 1 : 0);
