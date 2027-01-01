# @profullstack/conversions

Offers, referral attribution and machine-sales reporting for sites on [CrawlProof](https://crawlproof.com) Stats.

Visitors never load this package. The browser part is served by CrawlProof through the stats tag a site already has. This is for servers.

## Report an x402 gateway's sales

```js
import { createGateway } from '@profullstack/x402-gateway'; // 0.24 or later
import { createMachineReporter, fileOutbox } from '@profullstack/conversions/x402';

const report = createMachineReporter({ gatewayId: 'your-site.com', secret: process.env.CONVERSIONS_GATEWAY_SECRET, outbox: fileOutbox('/var/lib/app/x402.jsonl') });
const gateway = createGateway({ ..., onSale: report.onSale, onEvent: report.onEvent });
```

A sale is in the outbox before the buyer has its pass and is sent in the background. CrawlProof being down delays the report and nothing else. Proofs, pass tokens, wallets, addresses, e-mail and user agents are never sent. Bring your own `Outbox` (`add`, `next`, `done`) to keep it in a database.

## Spending limits for a buying agent

`createBuyer({ client, authority, store, readOffer })` wraps `@profullstack/x402-client`. Without written authority it returns the quote and stops. With it: merchants, payees and networks by list, and caps per operation, day and month, reserved before signing.

## Send orders from a shop

```js
import { createMerchantClient } from '@profullstack/conversions/server';
const cv = createMerchantClient({ merchantId: 'your-shop', secret: process.env.CONVERSIONS_MERCHANT_SECRET });
```

`exchange(token)`, `bind({ referralId, email, priorOrders })`, `order({ status: 'settled', ... })`. Every call can throw: let the sale go on without it. E-mail addresses are hashed before they leave.

Also in `/server`: single-use ownership proofs (`newClaimChallenge`, `checkClaimProof`).

MIT
