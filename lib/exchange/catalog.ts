// The Exchange: a plain-English front door to everything you can rent, buy or
// sell on the c0mpute network, plus traffic through CrawlProof Ads.
//
// c0mpute.com is written for people who already know what a node or a sealed
// bid is. This page is for everybody else, so every entry says what you get in
// one sentence and links to the real page that sells it. Nothing is sold here:
// the catalog only points, which keeps prices and availability owned by the
// site that actually bills for them.
//
// Traffic is sold as ad placements, never as raw visitors. The fleet's own
// visitor counts are mostly crawlers and swarm patterns, and reselling them as
// "traffic" would be ad fraud; CrawlProof Ads only bills clicks that pass its
// bot filter. Keep it that way.

import { CPC_CENTS, CPC_CREDITS, centsToDollars, creditsToPayoutCents } from "@/lib/ads/pricing";

export const C0MPUTE = "https://c0mpute.com";

export type ExchangeSide = "buy" | "sell";

export type ExchangeItem = {
  id: string;
  /** What a normal person would call it. */
  name: string;
  /** One sentence: what you get. */
  blurb: string;
  /** Price as the selling page states it, or null when it varies. */
  price: string | null;
  href: string;
  /** CLI command for people who would rather type. */
  cli?: string;
};

export type ExchangeSection = {
  id: string;
  title: string;
  intro: string;
  side: ExchangeSide;
  items: ExchangeItem[];
};

const c = (path: string) => `${C0MPUTE}${path}`;

export const EXCHANGE: ExchangeSection[] = [
  {
    id: "hardware",
    title: "Rent hardware",
    intro: "Real machines on the network, by the day or by the job. No contract and no sales call.",
    side: "buy",
    items: [
      {
        id: "rent-a-desktop",
        name: "Rent-a-desktop",
        blurb: "A full Linux desktop in your browser tab, for a day or up to a month.",
        price: "$5/day",
        href: c("/rent/desktop"),
        cli: "c0mpute rent desktop",
      },
      {
        id: "rent-a-shell",
        name: "Rent-a-shell",
        blurb: "A Linux machine you log into over SSH. Run scripts, builds or a bot.",
        price: "$5/day",
        href: c("/rent/shell"),
        cli: "c0mpute rent shell",
      },
      {
        id: "rent-a-gpu",
        name: "Rent-a-GPU / CPU time",
        blurb: "Pay for compute by the job. You name the most you will pay; nodes bid under it.",
        price: null,
        href: c("/market"),
      },
      {
        id: "train",
        name: "Train your own AI",
        blurb: "Fine-tune a model on your own writing, on rented nodes.",
        price: null,
        href: c("/solutions/fine-tune"),
      },
    ],
  },
  {
    id: "software",
    title: "Host software and sites",
    intro: "Put a site, an app or a backend on the network. Copies are kept on several machines so one going down does not take you with it.",
    side: "buy",
    items: [
      {
        id: "rent-a-host",
        name: "Website hosting",
        blurb: "Publish a site; it is served from self-healing copies across the network.",
        price: null,
        href: c("/solutions/hosting"),
        cli: "c0mpute hosting publish",
      },
      {
        id: "rent-a-vps",
        name: "Apps and backends",
        blurb: "Run a container or API without renting and babysitting a whole server.",
        price: null,
        href: c("/solutions/apps"),
        cli: "c0mpute apps deploy",
      },
      {
        id: "storage",
        name: "File storage",
        blurb: "Store files with three copies kept on different machines.",
        price: null,
        href: c("/apps"),
        cli: "c0mpute storage put",
      },
      {
        id: "scallion",
        name: "Private routing",
        blurb: "Scallion: three-hop private routing over the network. Experimental.",
        price: null,
        href: c("/scallion"),
      },
    ],
  },
  {
    id: "ai",
    title: "Rent AI help",
    intro: "Open models running on the network, as a chat, an API or a specialist you can ask.",
    side: "buy",
    items: [
      {
        id: "rent-a-marketer",
        name: "Rent-a-marketer",
        blurb: "The Sales Coach expert: positioning, outreach drafts and follow-ups for what you sell.",
        price: null,
        href: c("/experts/sales-coach"),
        cli: 'c0mpute ask sales-coach "..."',
      },
      {
        id: "experts",
        name: "AI experts",
        blurb: "A security analyst, an automation engineer, and general legal and tax information.",
        price: null,
        href: c("/experts"),
      },
      {
        id: "rent-an-ai",
        name: "AI chat and API",
        blurb: "Chat with open models, or call an OpenAI-compatible API from your own code.",
        price: null,
        href: c("/solutions/chat-api"),
      },
      {
        id: "finance-advisor",
        name: "Finance advisor",
        blurb: "Cash flow, runway and P&L read from your own accounts.",
        price: null,
        href: c("/advisor/finance"),
      },
    ],
  },
  {
    id: "create",
    title: "Make media",
    intro: "Generated on network machines, paid per job.",
    side: "buy",
    items: [
      { id: "images", name: "Images", blurb: "Pictures from a prompt.", price: null, href: c("/solutions/images") },
      { id: "video", name: "Video", blurb: "Short clips and promo videos.", price: null, href: c("/solutions/video") },
      { id: "music", name: "Music", blurb: "Songs and whole albums from a prompt.", price: null, href: c("/solutions/music") },
      { id: "speech", name: "Voiceover", blurb: "Text read aloud by network voices.", price: null, href: c("/solutions/speech") },
    ],
  },
  {
    id: "traffic",
    title: "Buy or sell traffic",
    intro: "Traffic here means real clicks on ads, counted conservatively: bot clicks are not billed and repeat clicks inside six hours count once.",
    side: "buy",
    items: [
      {
        id: "buy-traffic",
        name: "Buy traffic",
        blurb: "Paste your landing page, get ads designed for you, and pay only when someone clicks.",
        price: `${centsToDollars(CPC_CENTS)}/click`,
        href: "/ads",
      },
      {
        id: "sell-traffic",
        name: "Sell your traffic",
        blurb: "Put one ad tag on your site and get paid in crypto for every real click.",
        price: `${centsToDollars(creditsToPayoutCents(CPC_CREDITS))}/click`,
        href: "/ads",
      },
    ],
  },
  {
    id: "backlinks",
    title: "Buy or sell backlinks",
    intro: "Links and blog posts on sites whose owners have proved they run them. Payment is held until the link is live.",
    side: "buy",
    items: [
      {
        id: "buy-backlinks",
        name: "Buy links and posts",
        blurb: "Pick sites by rating, niche and price, and pay for all of them at once.",
        price: null,
        href: "/backlinks",
      },
      {
        id: "sell-backlinks",
        name: "Sell on your sites",
        blurb: "Paste your list of domains, price them in bulk, and take orders for links and blog posts.",
        price: null,
        href: "/dashboard/backlinks",
      },
    ],
  },
  {
    id: "earn",
    title: "Sell your spare hardware",
    intro: "The other side of the exchange: your idle machine rents itself out while you sleep.",
    side: "sell",
    items: [
      {
        id: "run-a-node",
        name: "Rent out your computer",
        blurb: "Install the node, and it takes jobs when your machine is idle.",
        price: null,
        href: c("/providers"),
      },
      {
        id: "estimates",
        name: "What would mine earn?",
        blurb: "Estimates for your hardware before you install anything.",
        price: null,
        href: c("/estimates"),
      },
      {
        id: "gallery",
        name: "Show what you built",
        blurb: "Get your c0mpute build listed in the public gallery.",
        price: null,
        href: c("/gallery/submit"),
      },
    ],
  },
];

// --- live numbers -----------------------------------------------------------

export type ExchangeLive = {
  nodesOnline: number | null;
  gpuNodes: number | null;
  expertsCount: number | null;
  expertsBundleUsd: number | null;
  expertsTrialDays: number | null;
};

export const EMPTY_LIVE: ExchangeLive = {
  nodesOnline: null,
  gpuNodes: null,
  expertsCount: null,
  expertsBundleUsd: null,
  expertsTrialDays: null,
};

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Shape-tolerant readers, exported for tests. A field we cannot read is null, never a guess. */
export function readNodes(body: unknown): Pick<ExchangeLive, "nodesOnline" | "gpuNodes"> {
  const b = (body ?? {}) as { workers_online?: unknown; nodes?: unknown };
  const nodes = Array.isArray(b.nodes) ? (b.nodes as { class?: unknown }[]) : null;
  return {
    nodesOnline: num(b.workers_online) ?? (nodes ? nodes.length : null),
    gpuNodes: nodes ? nodes.filter((n) => typeof n?.class === "string" && n.class.startsWith("gpu")).length : null,
  };
}

export function readExperts(
  body: unknown,
): Pick<ExchangeLive, "expertsCount" | "expertsBundleUsd" | "expertsTrialDays"> {
  const b = (body ?? {}) as { count?: unknown; data?: unknown; pricing?: { all_experts_usd?: unknown; trial_days?: unknown } };
  return {
    expertsCount: num(b.count) ?? (Array.isArray(b.data) ? b.data.length : null),
    expertsBundleUsd: num(b.pricing?.all_experts_usd),
    expertsTrialDays: num(b.pricing?.trial_days),
  };
}

async function getJson(url: string, revalidate: number): Promise<unknown> {
  try {
    const r = await fetch(url, { next: { revalidate }, signal: AbortSignal.timeout(4000) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

/** Live counts from c0mpute. Any failure degrades to nulls; the page never waits on it for long. */
export async function loadExchangeLive(revalidate = 300): Promise<ExchangeLive> {
  const [nodes, experts] = await Promise.all([
    getJson(`${C0MPUTE}/api/nodes`, revalidate),
    getJson(`${C0MPUTE}/api/v1/experts`, revalidate),
  ]);
  return { ...EMPTY_LIVE, ...readNodes(nodes), ...readExperts(experts) };
}
