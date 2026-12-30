// Proving a seller controls a site. One token covers every site they list, so
// a bulk seller sets the same DNS value (or file) everywhere. Any one of:
//   DNS TXT   _crawlproof.<domain>  "crawlproof-verify=<token>"  (a parent domain counts)
//   file      https://<domain>/.well-known/crawlproof-verify.txt
//   meta      <meta name="crawlproof-verify" content="<token>"> on the homepage
//   tag       the CrawlProof stats tag of one of the seller's own projects
// The meta or tag on the listed page itself proves that page only.

import { Resolver } from "node:dns/promises";
import { fetchPage, provesOwnership, type Fetcher } from "./page";

export type Proof = { ok: true; scope: "domain" | "page" } | { ok: false; error: string };

async function txt(name: string): Promise<string[]> {
  try {
    // A new resolver each time: the shared one remembers "no such record" for up
    // to 30 minutes, so a seller who checked, added the record and checked again
    // was told it was still missing.
    return (await new Resolver({ timeout: 5000, tries: 2 }).resolveTxt(name)).map((parts) => parts.join("").trim());
  } catch {
    return [];
  }
}

/** blog.example.com -> _crawlproof.blog.example.com, _crawlproof.example.com */
export function txtNames(domain: string): string[] {
  const labels = domain.split(".");
  return labels
    .slice(0, -1)
    .map((_, i) => `_crawlproof.${labels.slice(i).join(".")}`)
    .slice(0, 4);
}

export async function proveOwnership(
  listing: { url: string; domain: string },
  token: string,
  projectIds: ReadonlySet<string>,
  deps: { txt?: (name: string) => Promise<string[]>; fetchPage?: Fetcher } = {},
): Promise<Proof> {
  const lookup = deps.txt ?? txt;
  const get = deps.fetchPage ?? fetchPage;
  const want = `crawlproof-verify=${token}`;
  const records = await Promise.all(txtNames(listing.domain).map(lookup));
  if (records.flat().includes(want)) return { ok: true, scope: "domain" };

  // A proof that redirected to another host proves that host, not this one.
  const load = async (url: string) => {
    try {
      const p = await get(url);
      const host = new URL(p.url).hostname.toLowerCase().replace(/^www\./, "");
      return p.status === 200 && host === listing.domain ? p : null;
    } catch {
      return null;
    }
  };
  const root = `https://${listing.domain}/`;
  const [file, home] = await Promise.all([load(`${root}.well-known/crawlproof-verify.txt`), load(root)]);
  if (file && file.html.trim() === token) return { ok: true, scope: "domain" };
  if (home && provesOwnership(home.html, token, projectIds)) return { ok: true, scope: "domain" };
  if (listing.url !== root) {
    const page = await load(listing.url);
    if (page && provesOwnership(page.html, token, projectIds)) return { ok: true, scope: "page" };
  }
  return {
    ok: false,
    error: home
      ? "No verification found yet. Add the DNS record, file or meta tag."
      : "Could not load the homepage, and no DNS record was found.",
  };
}
