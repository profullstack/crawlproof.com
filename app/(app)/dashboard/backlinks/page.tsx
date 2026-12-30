import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { serviceClient } from "@/lib/supabase/service";
import { FEE_RATE, HOLD_DAYS } from "@/lib/backlinks/core";
import { STATES, listListings, verifyToken } from "@/lib/backlinks/store";
import { BacklinkTabs } from "@/components/backlinks/tabs";
import { ListingsManager } from "@/components/backlinks/listings-manager";
import { Pager } from "@/components/backlinks/pager";

export const metadata = { title: "Sell backlinks" };
export const dynamic = "force-dynamic";

/** Hosts the account already runs on CrawlProof: its projects and link-exchange sites. */
async function mySites(ownerId: string): Promise<string[]> {
  const svc = serviceClient();
  const [projects, sites] = await Promise.all([
    svc.from("projects").select("url").eq("owner_id", ownerId).limit(1000),
    svc.from("lx_site").select("url").eq("user_id", ownerId).limit(1000),
  ]);
  const hosts = [...(projects.data ?? []), ...(sites.data ?? [])].flatMap((r) => {
    try {
      return [new URL((r as { url: string }).url).hostname.replace(/^www\./, "")];
    } catch {
      return [];
    }
  });
  return [...new Set(hosts)].sort();
}

export default async function BacklinkListingsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login?redirect=/dashboard/backlinks");

  const q = one("q");
  const state = (STATES as readonly string[]).includes(one("state")) ? one("state") : "";
  const [result, token, sites] = await Promise.all([
    listListings(user.id, { q, state, page: one("page") }),
    verifyToken(user.id),
    mySites(user.id),
  ]);

  return (
    <div>
      <h1 className="text-3xl font-extrabold">Backlink marketplace</h1>
      <p className="mt-1 max-w-2xl text-[var(--color-muted)]">
        List your sites and sell links, blog posts and add-ons. Buyers pay up front; you keep {Math.round((1 - FEE_RATE) * 100)}%, credited after the link has stayed live for {HOLD_DAYS} days.
      </p>
      <BacklinkTabs current="listings" />
      <ListingsManager listings={result.listings} total={result.total} q={q} state={state} token={token} mySites={sites} />
      <Pager page={result.page} total={result.total} size={result.page_size} path="/dashboard/backlinks" params={{ q, state }} />
    </div>
  );
}
