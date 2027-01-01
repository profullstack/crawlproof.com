// Spending limits for our own buying agents, on top of @profullstack/x402-client.
// The client bounds one payment and one process; this bounds a day and a month
// across processes, and refuses to pay at all without written authority.

export type Authority = {
  /** Who allowed this, e.g. a grant id. Recorded with every reservation. */
  grant: string;
  expiresAt: string;
  /** Origins that may be paid, and the addresses each may be paid at. */
  merchants: Record<string, string[]>;
  networks: string[];
  perOperationCents: number; dailyCents: number; monthlyCents: number;
};
export interface SpendStore {
  /** Atomic: adds only if both totals stay within the caps. Returns an id, or null. */
  reserve(i: { grant: string; origin: string; cents: number; day: string; month: string; dailyCents: number; monthlyCents: number }): Promise<string | null>;
  /** The payment was definitely not made. Anything less sure stays counted. */
  release(id: string): Promise<void>;
}
export function memorySpendStore(): SpendStore & { total(): number } {
  const rows = new Map<string, { grant: string; cents: number; day: string; month: string }>();
  const sum = (f: (r: { grant: string; day: string; month: string }) => boolean) => [...rows.values()].filter(f).reduce((n, r) => n + r.cents, 0);
  return {
    async reserve(i) {
      if (sum((r) => r.grant === i.grant && r.day === i.day) + i.cents > i.dailyCents || sum((r) => r.grant === i.grant && r.month === i.month) + i.cents > i.monthlyCents) return null;
      const id = globalThis.crypto.randomUUID();
      rows.set(id, { grant: i.grant, cents: i.cents, day: i.day, month: i.month });
      return id;
    },
    async release(id) { rows.delete(id); },
    total: () => sum(() => true),
  };
}

type Accept = { network: string; amount?: string; asset?: string; payTo?: string; extra?: unknown };
type Offer = { accepts: Accept[] };
/** The parts of an x402-client this needs. */
export type PayingClient = { pay(url: string, o: { offer: unknown; init?: RequestInit }): Promise<{ status: number; body: unknown }>; passFor?(url: string): { token: string; header: string } | null };

export type Bought =
  | { status: "paid"; body: unknown; cents: number }
  | { status: "free"; response: Response }
  | { status: "quote"; reason: string; cents: number | null; offer: Offer | null }
  | { status: "pending"; reason: string; cents: number };

/** USDC only, six decimals, rounded up: an unknown token has no dollar price and is not bought. */
const USDC = /^0x(833589fcd6edb6e08f4c7c32d4f71b54bda02913|3c499c542cef5e3811e1192ce70d8cc03d5c3359|a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48)$/i;
const centsOf = (a: Accept): number | null => (USDC.test(a.asset ?? "") && /^\d{1,15}$/.test(a.amount ?? "") ? Math.ceil(Number(a.amount) / 10_000) : null);

export function createBuyer(o: { client: PayingClient; authority: Authority | null; store: SpendStore; readOffer(r: Response): Promise<{ offer: unknown }>; fetch?: typeof fetch; now?: () => number }) {
  const f = o.fetch ?? fetch;
  /** One request, at most one payment. Never retried with a second signature, never renewed by itself. */
  async function buy(url: string, init?: RequestInit): Promise<Bought> {
    const origin = new URL(url).origin;
    const pass = o.client.passFor?.(url);
    const headers = new Headers(init?.headers);
    if (pass) headers.set(pass.header, pass.token);
    const first = await f(url, { ...init, headers });
    if (first.status !== 402) return { status: "free", response: first };
    const offer = (await o.readOffer(first)).offer as Offer | null;
    const a = o.authority, now = o.now?.() ?? Date.now();
    const quote = (reason: string, cents: number | null = null): Bought => ({ status: "quote", reason, cents, offer });
    if (!offer?.accepts?.length) return quote("no_offer");
    const cheapest = offer.accepts.map(centsOf).filter((c): c is number => c !== null).sort((x, y) => x - y)[0] ?? null;
    if (!a) return quote("no_authority", cheapest);
    if (Date.parse(a.expiresAt) <= now) return quote("authority_expired", cheapest);
    const payees = (Object.hasOwn(a.merchants, origin) ? a.merchants[origin] : []).map((x) => x.toLowerCase());
    if (!payees.length) return quote("merchant_not_allowed", cheapest);
    const entry = offer.accepts.find((x) => a.networks.includes(x.network) && payees.includes((x.payTo ?? "").toLowerCase()) && centsOf(x) !== null);
    if (!entry) return quote("network_or_payee_not_allowed", cheapest);
    const cents = centsOf(entry)!;
    if (cents > a.perOperationCents) return quote("over_operation_limit", cents);
    const day = new Date(now).toISOString().slice(0, 10);
    const id = await o.store.reserve({ grant: a.grant, origin, cents, day, month: day.slice(0, 7), dailyCents: a.dailyCents, monthlyCents: a.monthlyCents });
    if (!id) return quote("over_budget", cents);
    try {
      const r = await o.client.pay(url, { offer: { ...offer, accepts: [entry] }, init });
      return { status: "paid", body: r.body, cents };
    } catch (e) {
      const x = e as { code?: string; status?: number | null; message?: string };
      // Refused before signing, or refused outright by the seller: no money moved.
      if ((x.code && x.code !== "rejected") || x.status === 402) { await o.store.release(id); return quote(x.code ?? "refused", cents); }
      // Signed and unanswered: it may have been paid, so it stays counted.
      return { status: "pending", reason: x.message ?? "no answer", cents };
    }
  }
  return { buy };
}
