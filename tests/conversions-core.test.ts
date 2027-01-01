import { describe, expect, it } from "vitest";
import { actionUrl, armFor, cleanEntity, compareArms, contributionPer1000, isExcludedPath, matchPattern, parseOrderEvent, routeFor, selectOffer, shareCopy, type OfferRow } from "@/packages/conversions/src/core";
import { checkClaimProof, claimHash, createMerchantClient, customerKey, newClaimChallenge, normalizeInbox, signRequest, verifyRequest } from "@/packages/conversions/src/server";
import { decide, hostVerdict, originHost, type Snapshot } from "@/lib/conversions/config";
import { trackedUrl, type Partner } from "@/lib/conversions/cashback";

const fixture = {
  schema: 1, eventId: "fixture_001", source: "merchant_sandbox", merchantId: "pwamart_test", orderId: "order_19", customerKey: "buyer_test_2", product: "featured_week",
  status: "settled", currency: "USD", eligibleNetMinor: 1900, referralId: "ref_test_1", occurredAt: "2027-01-01T12:00:00Z",
};
const offer = (o: Partial<OfferRow> = {}): OfferRow => ({
  id: "a", kind: "upgrade", status: "active", title: "t", body: "b", cta: "c", terms: null, sponsored: false, action_url: "https://x.test/", price_cents: null,
  hosts: ["x.test"], routes: ["done"], slot: null, rank: 1, starts_at: null, ends_at: null, program_id: null, partner_id: null, ...o,
});

describe("order events", () => {
  it("takes the documented fixture and drops what it does not know", () => {
    const r = parseOrderEvent({ ...fixture, email: "someone@example.test", card: "4242" });
    expect(r.ok && r.event).toEqual(fixture);
  });
  it.each([
    ["money as text", { eligibleNetMinor: "1900" }], ["a fraction of a cent", { eligibleNetMinor: 19.5 }], ["negative money", { eligibleNetMinor: -1 }], ["no currency", { currency: undefined }],
    ["an unknown status", { status: "paid?" }], ["a refund with no id", { status: "refunded", refundMinor: 1 }], ["a refund of nothing", { status: "refunded", refundId: "r", refundMinor: 0 }],
    ["a later schema", { schema: 2 }], ["a bad date", { occurredAt: "soon" }],
  ])("refuses %s", (_n, x) => expect(parseOrderEvent({ ...fixture, ...x }).ok).toBe(false));
  it("keeps provider text out of failure reasons", () => {
    const r = parseOrderEvent({ ...fixture, status: "failed", reason: "card 4242 declined for Jo" });
    expect(r.ok && r.event.reason).toBe("unknown");
  });
});

describe("where an offer may appear", () => {
  it("matches whole segments", () => {
    expect(matchPattern("/console/apps/*", "/console/apps/my-app")).toBe(true);
    expect(matchPattern("/console/apps/*", "/console/apps")).toBe(false);
    expect(matchPattern("/console/apps/*", "/console/apps/a/b")).toBe(false);
    expect(matchPattern("/docs/**", "/docs/a/b")).toBe(true);
    expect(matchPattern("/", "/")).toBe(true);
    expect(matchPattern("/", "/x")).toBe(false);
  });
  it("never on private routes, even when a rule says so", () => {
    for (const p of ["/login", "/en/checkout/1", "/console/billing", "/wallet", "/admin", "/api/auth/x", "/account/", "/messages/4", "/support"]) {
      expect(isExcludedPath(p), p).toBe(true);
      expect(routeFor([{ key: "all", pattern: "/**" }], p), p).toBe(null);
    }
    for (const p of ["/console/apps/wallet-app", "/docs", "/authors", "/", "/payback-time"]) expect(isExcludedPath(p), p).toBe(false);
  });
  it("prefers the upgrade for what they just did, then something related, then a referral", () => {
    const all = [offer({ id: "r", kind: "referral" }), offer({ id: "c", kind: "complement" }), offer({ id: "u", kind: "upgrade", rank: 99 })];
    const at = { host: "x.test", route: "done", slot: null };
    expect(selectOffer(all, at).offer?.id).toBe("u");
    const r = selectOffer(all, at, (o) => (o.id === "u" ? "offer_paused" : null));
    expect(r.offer?.id).toBe("c");
    expect(r.skipped).toEqual([{ id: "u", reason: "offer_paused" }]);
    expect(selectOffer(all, { ...at, host: "other.test" }).offer).toBe(null);
  });
  it("treats a public id from the page as one URL segment and nothing more", () => {
    for (const bad of ["../admin", "a/b", "a?x=1", "", "javascript:1", "a..b", "x".repeat(101), 5]) expect(cleanEntity(bad)).toBe(null);
    expect(actionUrl("https://x.test/{entity}", "my-app")).toBe("https://x.test/my-app");
    expect(actionUrl("https://x.test/{entity}", null)).toBe(null);
  });
});

describe("tests and figures", () => {
  it("keeps a visitor in one arm and splits close to the plan", () => {
    const n = 20_000, control = Array.from({ length: n }, (_, i) => armFor("e1", `v${i}`, 50)).filter((a) => a === "control").length;
    expect(Math.abs(control / n - 0.5)).toBeLessThan(0.02);
    expect(armFor("e1", "v7", 50)).toBe(armFor("e1", "v7", 50));
    expect(armFor("e1", "v7", 0)).toBe("treatment");
    expect(armFor("e1", "v7", 100)).toBe("control");
  });
  it("names no winner without the planned sample", () => {
    expect(compareArms({ n: 50, x: 20 }, { n: 50, x: 1 }, null).verdict).toBe("not enough data");
    expect(compareArms({ n: 50, x: 20 }, { n: 50, x: 1 }, 1000).verdict).toBe("not enough data");
    expect(compareArms({ n: 5000, x: 200 }, { n: 5000, x: 100 }, 5000).verdict).toBe("treatment ahead");
    expect(compareArms({ n: 5000, x: 101 }, { n: 5000, x: 100 }, 5000).verdict).toBe("no clear difference");
    expect(compareArms({ n: 0, x: 0 }, { n: 5, x: 1 }, 5).diff).toBe(null);
  });
  it("works out contribution per 1,000 sessions, and nothing from nothing", () => {
    const m = { sessions: 500, netSalesCents: 10_000, commissionsCents: 1000, paymentFeesCents: 300, fulfilmentCents: 200, cashbackCents: 100, promoCostCents: 400 };
    expect(contributionPer1000(m)).toBe(20_000);
    expect(contributionPer1000({ ...m, sessions: 0 })).toBe(null);
  });
  it("says in the share text that the sharer earns something", () => expect(shareCopy("PWAmart", "https://c.test/go/x", 500)).toContain("I get $5 in ad credit"));
});

describe("signed calls and identities", () => {
  const secret = "k".repeat(64);
  it("accepts only the signed body, merchant and minute", () => {
    const now = Date.now(), h = signRequest(secret, "shop", "{}", now);
    expect(verifyRequest(secret, "shop", "{}", h, now)).toBe(true);
    expect(verifyRequest(secret, "shop", "{ }", h, now)).toBe(false);
    expect(verifyRequest(secret, "other", "{}", h, now)).toBe(false);
    expect(verifyRequest("x".repeat(64), "shop", "{}", h, now)).toBe(false);
    expect(verifyRequest(secret, "shop", "{}", h, now + 301_000)).toBe(false);
    for (const junk of [null, "", "t=1", "t=,v1=", `t=${Math.floor(now / 1000)},v1=zz`]) expect(verifyRequest(secret, "shop", "{}", junk, now)).toBe(false);
  });
  it("sees through tags, case and Gmail dots, and never sends the address", async () => {
    expect(normalizeInbox(" A.b+x@GoogleMail.com ")).toBe("ab@gmail.com");
    expect(normalizeInbox("a.b+x@corp.test")).toBe("a.b@corp.test");
    expect(customerKey("A.B+1@gmail.com")).toBe(customerKey("ab@gmail.com"));
    let sent = "";
    const c = createMerchantClient({ merchantId: "shop", secret, fetch: (async (_u: unknown, i: RequestInit) => { sent = String(i.body); return Response.json({}); }) as typeof fetch });
    await c.bind({ referralId: "r", email: "jo@example.test", priorOrders: 0 });
    expect(sent).not.toContain("example.test");
  });
  it("claim proofs: right token, once, in time", () => {
    const c = newClaimChallenge(1000), state = { hash: c.hash, expiresAt: c.expiresAt, usedAt: null };
    expect(checkClaimProof(["v=spf1", `x ${c.publish} y`], state, 2000)).toBe("ok");
    expect(checkClaimProof([c.publish], { ...state, usedAt: "2027-01-01" }, 2000)).toBe("used");
    expect(checkClaimProof([c.publish], state, 1000 + 25 * 3600_000)).toBe("expired");
    expect(checkClaimProof([newClaimChallenge().publish, `${c.publish}x`], state, 2000)).toBe("missing");
    expect(claimHash(c.token)).toBe(c.hash);
  });
});

describe("the decision", () => {
  const host = { host: "x.test", project_id: "p1", mode: "pilot" as const, cohort: null, routes: [{ key: "done", pattern: "/done" }], sensitive: false };
  const snap = (x: Partial<Snapshot> = {}): Snapshot => ({ hosts: [host], offers: [{ ...offer(), daily_cap: null }], experiments: [], paused: [], open_programs: [], active_partners: [], views_today: {}, ...x });
  const on = { conversions_enabled: true, tracker_enabled: true };
  const at = { route: "done", slot: null, entity: null, visitor: "v1", dismissed: [] };
  it.each([
    ["paused", snap({ paused: ["global:*"] }), "x.test", on], ["turned_off", snap(), "x.test", { ...on, conversions_enabled: false }], ["tracker_off", snap(), "x.test", { ...on, tracker_enabled: false }],
    ["host_not_enrolled", snap(), "customer.test", on], ["no_origin", snap(), null, on], ["host_paused", snap({ paused: ["host:x.test"] }), "x.test", on],
    ["sensitive_host", snap({ hosts: [{ ...host, sensitive: true }] }), "x.test", on], ["host_off", snap({ hosts: [{ ...host, mode: "off" }] }), "x.test", on], ["tracker_off", snap(), "x.test", null],
  ] as const)("shows nothing: %s", (reason, s, h, p) => expect(hostVerdict(s, "p1", h, p)).toEqual({ ok: false, reason }));
  it("does not let one project speak for another's host", () => expect(hostVerdict(snap(), "p2", "x.test", on).ok).toBe(false));
  it("takes the host from an https Origin only", () => {
    expect(originHost("https://X.test")).toBe("x.test");
    for (const o of ["http://x.test", "null", null, "x.test"]) expect(originHost(o)).toBe(null);
  });
  it("observing counts the session, in no arm, and shows nothing", () => {
    const s = snap({ experiments: [{ id: "e", offer_id: "a", control_pct: 50 }] });
    expect(decide(s, { ...host, mode: "observe" }, at)).toMatchObject({ outcome: "eligible", reason: "observe", variant: "none", show: false });
  });
  it("the control group is eligible and sees nothing", () => {
    expect(decide(snap({ experiments: [{ id: "e", offer_id: "a", control_pct: 100 }] }), host, at)).toMatchObject({ outcome: "eligible", variant: "control", show: false });
    expect(decide(snap(), host, at)).toMatchObject({ variant: "treatment", show: true });
  });
  it.each([
    ["program_not_funded", { program_id: "pr", kind: "referral" as const }, {}], ["partner_not_approved", { kind: "cashback" as const }, {}], ["partner_not_approved", { kind: "cashback" as const, partner_id: "z" }, {}],
    ["entity_missing", { action_url: "https://x.test/{entity}" }, {}], ["slot_missing", { slot: "s" }, {}], ["offer_paused", {}, { paused: ["offer:a"] }], ["ended", { ends_at: "2020-01-01" }, {}],
  ])("leaves the offer out: %s", (reason, o, s) => expect(decide(snap({ offers: [{ ...offer(o), daily_cap: null }], ...s }), host, at)).toMatchObject({ outcome: "suppressed", reason, show: false }));
  it("respects the daily cap and a recent dismissal", () => {
    expect(decide(snap({ offers: [{ ...offer(), daily_cap: 5 }], views_today: { a: 5 } }), host, at).reason).toBe("daily_cap");
    expect(decide(snap(), host, { ...at, dismissed: ["a"] }).reason).toBe("dismissed");
  });
});

describe("cashback links", () => {
  const p: Partner = { id: "h", status: "active", sandbox: false, destination_hosts: ["host.test"], channels: ["web"], countries: ["US"], plans: [], sub_id_param: "sid", rebate_cents: 1000, disclosure: "d", starts_at: null, ends_at: null };
  const i = { url: "https://host.test/vps?plan=1", channel: "web", country: "US", plan: null };
  it("adds the click id to an approved destination only", () => {
    expect(trackedUrl(p, i, "cb1")).toEqual({ ok: true, url: "https://host.test/vps?plan=1&sid=cb1" });
    for (const url of ["https://evil.test/", "http://host.test/", "https://host.test.evil.test/", "https://host.test@evil.test/", "https://host.test:8443/", "//host.test", "javascript:alert(1)"]) expect(trackedUrl(p, { ...i, url }, "cb1").ok, url).toBe(false);
  });
  it.each([["partner_inactive", { status: "inactive" }, {}], ["channel_not_permitted", {}, { channel: "email" }], ["country_not_eligible", {}, { country: null }], ["plan_not_eligible", { plans: ["big"] }, {}], ["outside_dates", { ends_at: "2020-01-01" }, {}]])(
    "promises nothing: %s", (reason, a, b) => expect(trackedUrl({ ...p, ...a }, { ...i, ...b }, "c")).toEqual({ ok: false, reason }));
});
