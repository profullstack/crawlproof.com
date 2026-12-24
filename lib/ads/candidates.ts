import type { SupabaseClient } from "@supabase/supabase-js";
import type { AdFormatId } from "./creative";

// A page size, never a cap on the auction. The old LIMIT 100 excluded newer
// campaigns entirely once a format had more than 100 ready creatives.
const PAGE_SIZE = 500;
const COLUMNS = "id, campaign_id, experiment_id, variant_id, format, headline, body, cta_text, image_url, logo_url, bg_color, fg_color, accent_color, light_bg_color, light_fg_color, light_accent_color, font_family, ad_campaigns!inner(id, owner_id, status, ref_slug, destination_url, daily_budget_cents, spend_today_cents, spend_date, bid_credits, active_experiment_id, default_variant_id)";

export async function loadServingCreatives(sb: SupabaseClient, format: AdFormatId) {
  const rows = [];
  let after: string | undefined;
  for (;;) {
    let query = sb.from("ad_creatives")
      .select(COLUMNS)
      .eq("format", format)
      .eq("status", "ready")
      .in("ad_campaigns.status", ["active", "exhausted"])
      .order("id", { ascending: true })
      .limit(PAGE_SIZE);
    if (after) query = query.gt("id", after);
    const { data, error } = await query;
    if (error) {
      // Never run an auction against a silently incomplete candidate pool.
      console.error("[ads] creative inventory unavailable", error.message);
      return [];
    }
    if (!data?.length) return rows;
    rows.push(...data);
    if (data.length < PAGE_SIZE) return rows;
    after = data[data.length - 1].id as string;
  }
}

/**
 * How long one format's inventory is shared between fills. Every fill used to
 * read all of it, about 1,850 creatives in four pages, for the same answer. A
 * paused or edited ad stops or changes within this long. Money does not wait
 * for it: funds are read per fill and ad_charge_click has the last word.
 */
export const INVENTORY_CACHE_MS = 10_000;

type Inventory = Awaited<ReturnType<typeof loadServingCreatives>>;
const inventory = new Map<AdFormatId, { at: number; rows: Inventory }>();
const loading = new Map<AdFormatId, Promise<Inventory>>();

/** For tests. */
export function resetInventoryCache(): void {
  inventory.clear();
  loading.clear();
}

/** loadServingCreatives, read at most once per format every INVENTORY_CACHE_MS. The rows are shared: do not change them. */
export async function servingCreatives(sb: SupabaseClient, format: AdFormatId, now = Date.now()): Promise<Inventory> {
  const held = inventory.get(format);
  if (held && now - held.at < INVENTORY_CACHE_MS) return held.rows;
  const running = loading.get(format);
  if (running) return running;
  const promise = loadServingCreatives(sb, format)
    .then((rows) => {
      // Empty is also what a failed read looks like, so it is asked again next time.
      if (rows.length) inventory.set(format, { at: now, rows });
      return rows;
    })
    .finally(() => {
      if (loading.get(format) === promise) loading.delete(format);
    });
  loading.set(format, promise);
  return promise;
}
