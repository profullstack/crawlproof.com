# Conversions

One next step, offered at the moment a visitor finishes something. It is a plugin of the stats tag a site already has, on by default and silent until a site is enrolled and an offer fits. It also reports what crawlers and agents buy through x402 gateways.

- People: offers, referrals that earn ad credit, cashback, tests with a control group.
- Machines: day passes and paid calls. Reported apart, never mixed into the human numbers.

## What was already here, and what we reused

| Found | Decision |
|---|---|
| `app/stats.js/route.ts` loads careers, feedback, WebMCP and chat; nothing in it asked for consent | Conversions is one more block (under 2 KB compressed). It adds its own consent gate and changes no other plugin |
| `projects.feedback_enabled` defaults to true, toggle on the Stats tabs | Same pattern: `projects.conversions_enabled`, a Conversions tab |
| `engaged` beacon and the bot rules in `lib/tracker/categorize.ts` | Used as they are. Nothing is asked for until the engaged signal fires, so an eligible session is an active one |
| `profiles.ad_bonus_credits`: ad-only, spent first, never turned into publisher cash by `ad_charge_click` | This **is** the reward balance. `cv_rewards` only tracks which part came from a referral, so it can expire or be taken back |
| `ab_*` experiments need an API token and count units, not money | Not used. Arms live with the decision, so an order can be tied to one |
| `affiliate_*` (OpenAffiliate): people promoting CrawlProof for cash | Left alone. It is a different program with different terms |
| `/r/[token]` is the public report link | Share links are `/go/<code>` |
| CoinPay sends `payment.refunded` almost nowhere: refunds are made by hand | A merchant records a refund and sends it. PWAmart has a staff endpoint for it |
| CoinPay's payout call takes no idempotency key | Cashback payouts are **not** connected to it. A timeout would risk paying twice |
| No sessions or contribution costs per arm are recorded anywhere | The dashboard shows net sales per 1,000 sessions and says it is not profit |

Inventory of the 242 hosts: `ops/conversions/hosts.json` (by hand) and `ops/conversions/coverage.csv` (measured).

## Where things are

| | |
|---|---|
| Rules, schemas | `packages/conversions/src/core.ts` |
| Signing, claim proofs, merchant client | `packages/conversions/src/server.ts` |
| Gateway reporter, buyer limits | `packages/conversions/src/x402.ts`, `buyer.ts` |
| Browser module | `packages/conversions/src/browser`, built into `lib/conversions/asset.generated.ts` |
| Money | `supabase/migrations/20270101180000_conversions.sql` |
| Machine sales | `supabase/migrations/20270101190000_conversions_machine.sql` |
| Operator page | `/dashboard/admin/conversions` |

After editing the browser module run `node packages/conversions/build.mjs --asset-only`. A test fails if you forget.

## Turning it on

1. Apply both migrations, one file at a time, with psql. Additive; the column has a constant default, so no table is rewritten.
   Then check that the clock started: `select * from cron.job_run_details where jobid in (select jobid from cron.job where jobname like 'crawlproof-conv%')` should have a row within five minutes. If it does not, pg_cron still holds its old job list: re-save each job with `select cron.alter_job(<id>, schedule := '<same schedule>')`. Production needed this on 2027-01-01.
2. Put `CONVERSIONS_SECRET` (32+ random characters) where the server reads its secrets. The team vault refuses CrawlProof's push because it holds a GitHub App key, so in production this one lives in `app.env` on the server. Without it the signed endpoints answer 503 and nothing else changes.
3. `bun scripts/conversions-hosts.ts sql | psql ...` loads hosts and offers. Enrolled hosts start in `observe`: eligible sessions are counted and nothing is shown.
4. Give each merchant or gateway its key: `bun scripts/conversions-keys.ts merchant pwamart`. For a gateway, add its row first:
   `insert into cv_gateways (id, project_id, host, runtime) values ('r4ck.dev', '<project id>', 'r4ck.dev', 'node');`
5. In the operator page: set budgets and make the referral program active, then move a host to `pilot`.

Step 5 is a business decision. Until someone makes it, no offer is visible and no reward can be earned.

## Running it

- **Stop something.** Operator page, Stop or start. One offer, site, program, partner, payout method, or everything. Money rules see it at once; an open page within about five minutes (30 seconds here, five minutes of browser cache). Rewards already promised, refunds and checks carry on.
- **Take one site off.** Its project's Conversions tab, or `data-conversions="off"` on the tag.
- **Rewards waiting for a person** are ones where the shop could not say whether the buyer was new. Approving or refusing needs a reason and is kept in `cv_audit`.
- **Needs attention** comes from `cv_reconcile()`, every five minutes:

| Alert | Meaning | Do |
|---|---|---|
| ledger_mismatch, credit_lots_exceed_balance | Books disagree with balances | Pause `program`, compare `cv_ledger` with `profiles.ad_bonus_credits` |
| order_events_stuck | A stored merchant event fails every time | Read `error` in `cv_order_events` |
| outbox_dead | A payout failed 8 times | Check with the payout service before setting it back to `pending` |
| settled_not_fulfilled | Paid a day ago, never delivered | Ask the merchant; refund if it cannot be delivered |
| budget_exhausted | No room for another reward | Raise the budget or let it stop |
| cashback_in_review | The partner paid less than promised, or reversed after a payout | Decide on the operator page |

- **Undo.** Pause everything first. To remove it, export `cv_orders`, `cv_rewards`, `cv_ledger` and `cv_machine_sales`, then run the files in `supabase/rollback`, newest first. Credit already released stays with its owner.

## For a site

Offers go where the page says, with the public id of the thing just made:

```html
<div data-cp-slot="listing-success" data-cp-entity="my-app"></div>
```

Put it after the content it follows. The id only fills one part of a link; the site still checks who owns what.

If visitors must agree first: `data-conversions-consent="required"` on the tag, then `crawlproof('consent', true)`, or `false` to take it back. Global Privacy Control counts as no.

It never runs on sign-in, checkout, billing, wallet, messages, admin, settings, account or support pages.

## For a shop

Send orders from the server, after your payment provider's webhook has been verified. `createMerchantClient` in `packages/conversions/src/server.ts` does the signing.

1. `?cp_ref=` arrives on a page: `exchange(token)`, keep the referral id on your side, redirect to the clean address before any script runs. Or take a typed code with `fromCode(code)`.
2. Buyer signed in, before payment: `bind({ referralId, email, priorOrders })`. This reserves the reward. `priorOrders: null` means you cannot tell, and a person will decide.
3. `order({ status: 'created' | 'failed' | 'settled' | 'refunded' | 'fulfilled', ... })`. Queue these and retry; the same `eventId` is counted once. Include the `data-cp-decision` value from the page if there is one, shown an offer or not.

Every call can fail. The sale must go on without it.

## For an x402 gateway

`@profullstack/x402-gateway` 0.24 or later: `createMachineReporter` gives you `onSale` and `onEvent`. The Python port has `x402_gateway.reporting`. Any other gateway can post the same JSON, signed the same way, to `/api/conversions/machine`; the schema is in that route. Turning reporting off never changes what the gateway charges or which passes work.

## Tests

| | |
|---|---|
| `bun run test` | Rules, signing, manifest, size budgets, reporter, buyer limits |
| `bun scripts/test-conversions-sql.ts` | Money: 30 cases on a real Postgres, many at once |
| `bun scripts/conversions-e2e.ts` | The app, signed calls and a real browser on a strict page |

The last two need a throwaway database; see the top of each file. Neither touches CoinPay or any live service.

## Not done

- A way to appeal a refused reward inside the dashboard. The page gives an address to write to.
- Payment fees, delivery cost and reward cost per test group.
- Cashback has no partner with written permission and no payout service that is safe to retry.
- Only PWAmart sends orders. See `coverage.csv` for every other host.
