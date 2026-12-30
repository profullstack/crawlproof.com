// `crawlproof backlinks ...` over an injected API caller, so tests need no network.
import { PRICE_KEYS, PRICE_LABEL, parsePrice, usd } from "./core";

type Json = Record<string, unknown>;
type Call = (method: "GET" | "POST" | "DELETE" | "PATCH", path: string, body?: Json) => Promise<{ status: number; json: Json }>;
type Out = { write: (line: string) => void; error: (line: string) => void };

export const BACKLINKS_USAGE = `usage:
  crawlproof backlinks search [text] [--offer link|post|written] [--max 100] [--min-rating 30] [--sort rating|price|new]
  crawlproof backlinks list [--q text] [--state live|unverified|unpriced|paused] [--page N]
  crawlproof backlinks add <file|-|domain ...> [prices] [--niche saas] [--rel sponsored] [--days 7] [--update]
  crawlproof backlinks set <id ...|--all [--q text] [--state S]> [prices] [--percent 10] [--status active|paused]
  crawlproof backlinks delete <id ...|--all [--q text] [--state S]> --yes
  crawlproof backlinks verify [id ...]             ownership record, and check up to 60 sites now
  crawlproof backlinks orders [--role seller|buyer]
  crawlproof backlinks deliver <order-id> <page-url>
  crawlproof backlinks balance
  prices in dollars: --link 50 --post 120 --written 200 --extra-link 20 --social 15 ("off" stops offering it)
  add --json to any command for the raw response`;

const FLAG = { link_cents: "link", post_cents: "post", written_cents: "written", extra_link_cents: "extra-link", social_cents: "social" } as const;

export async function runBacklinks(positional: string[], flags: Record<string, string | boolean>, call: Call, out: Out, readList: (path: string) => string): Promise<number> {
  const [sub = "list", ...rest] = positional;
  const str = (k: string) => (typeof flags[k] === "string" ? (flags[k] as string) : undefined);
  const usage = (why?: string) => {
    if (why) out.error(why);
    out.error(BACKLINKS_USAGE);
    return 2;
  };
  const query = (o: Record<string, string | undefined>) => {
    const p = new URLSearchParams(Object.entries(o).filter((e): e is [string, string] => !!e[1]));
    return p.size ? `?${p}` : "";
  };
  const send = async (method: Parameters<Call>[0], path: string, body: Json | undefined, show: (j: Json) => void) => {
    const { status, json } = await call(method, `/api/backlinks/v1/${path}`, body);
    if (flags.json) out.write(JSON.stringify(json, null, 2));
    else if (status >= 400) out.error(`error: ${String(json.error ?? status)}`);
    else show(json);
    return status >= 400 ? 1 : 0;
  };
  const prices = (row: Json) => PRICE_KEYS.filter((k) => typeof row[k] === "number").map((k) => `${PRICE_LABEL[k].toLowerCase()} ${usd(row[k] as number)}`).join(", ") || "no price";
  const patch = (): Json | string => {
    const set: Json = {};
    for (const k of PRICE_KEYS) {
      const v = str(FLAG[k]);
      if (v === undefined) continue;
      set[k] = v === "off" ? null : parsePrice(v);
      if (v !== "off" && set[k] === null) return `--${FLAG[k]}: "${v}" is not a price.`;
    }
    for (const k of ["niche", "rel", "status", "notes"]) if (str(k) !== undefined) set[k] = str(k);
    if (str("days")) set.turnaround_days = Number(str("days"));
    return set;
  };
  const selection = (): Json | null => (flags.all ? { all: true, q: str("q"), state: str("state") } : rest.length ? { ids: rest } : null);

  switch (sub) {
    case "search":
      return send("GET", `market${query({ q: rest.join(" "), offer: str("offer"), rel: str("rel"), max: str("max"), min_rating: str("min-rating"), sort: str("sort"), page: str("page") })}`, undefined, (j) => {
        for (const l of j.listings as Json[]) out.write(`${l.id}  ${String(l.url).padEnd(40)} rating ${l.rating ?? "n/a"}  ${prices(l)}  ${l.rel}`);
        out.write(`${j.total} sites`);
      });
    case "list":
      return send("GET", `listings${query({ q: str("q"), state: str("state"), page: str("page") })}`, undefined, (j) => {
        for (const l of j.listings as Json[]) out.write(`${l.id}  ${String(l.url).padEnd(40)} ${l.verified_at ? l.status : "unverified"}  ${prices(l)}`);
        out.write(`${j.total} listings`);
      });
    case "add": {
      if (!rest.length) return usage();
      const defaults = patch();
      if (typeof defaults === "string") return usage(defaults);
      let text: string;
      try {
        text = rest.length === 1 ? readList(rest[0]!) : rest.join("\n");
      } catch (e) {
        out.error(`error: ${e instanceof Error ? e.message : e}`);
        return 1;
      }
      return send("POST", "listings", { text, defaults, update_existing: flags.update === true }, (j) => {
        out.write(`${j.inserted} added, ${j.updated} updated, ${j.skipped} already listed, ${j.error_count} lines skipped`);
        for (const e of j.errors as Json[]) out.error(`line ${e.line}: ${e.text} (${e.reason})`);
      });
    }
    case "set": {
      const sel = selection();
      const set = patch();
      if (!sel) return usage();
      if (typeof set === "string") return usage(set);
      return send("PATCH", "listings", { ...sel, set, ...(str("percent") ? { percent: Number(str("percent")) } : {}) }, (j) => out.write(`${j.updated} updated`));
    }
    case "delete": {
      const sel = selection();
      if (!sel) return usage();
      if (!flags.yes) return usage("Add --yes to delete.");
      return send("DELETE", "listings", sel, (j) => out.write(`${j.deleted} deleted`));
    }
    case "verify": {
      if (!flags.json) await send("GET", "listings/verify", undefined, (j) => { const d = j.dns as Json; out.write(`${d.type} ${d.name}  ${d.value}`); });
      return send("POST", "listings/verify", rest.length ? { ids: rest } : { all: true }, (j) => out.write(`checked ${j.checked}, verified ${j.verified}, still unverified ${j.still_unverified}`));
    }
    case "orders":
      return send("GET", `orders${query({ role: str("role") ?? "seller", page: str("page") })}`, undefined, (j) => {
        for (const o of j.orders as Json[]) out.write(`${o.id}  ${String(o.status).padEnd(16)} ${o.listing_url}  "${o.anchor}" -> ${o.target_url}  ${usd((o.role === "seller" ? o.seller_gets_cents : o.price_cents) as number)}`);
        out.write(`${j.total} orders`);
      });
    case "deliver":
      if (rest.length !== 2) return usage();
      return send("POST", `orders/${encodeURIComponent(rest[0]!)}`, { action: "deliver", placed_url: rest[1] }, () => out.write("delivered: the link is live and the hold has started"));
    case "balance":
      return send("GET", "wallet", undefined, (j) => out.write(usd(j.balance_cents as number)));
    default:
      return usage();
  }
}
