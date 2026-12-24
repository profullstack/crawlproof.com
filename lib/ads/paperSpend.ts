import type { SupabaseClient } from "@supabase/supabase-js";
import type { PaperBudgetFields } from "./autobid";

// What each campaign has spent in paper money today, for the free-tier auction.
//
// This used to ask for every candidate by id. With 1,500 live campaigns that
// put 60 KB of ids in the URL, the gateway answered 414 to every one of them,
// and the failure read as "nobody has spent anything": the paper daily budget
// was not enforced and the access log grew by about 1 GB an hour.
//
// A campaign that is not in the answer has spent nothing today, which is what
// the caller assumes anyway. So no id is ever sent: the query asks who HAS
// spent today, and the answer is the same for every slot, so it is shared.

/** How long an answer is shared. A paper budget may overshoot by this much. */
export const PAPER_SPEND_CACHE_MS = 15_000;

// PostgREST caps the rows in one answer, so read in pages.
const PAGE_SIZE = 500;

type Spend = Map<string, PaperBudgetFields>;

let cache: { at: number; day: string; value: Spend } | null = null;
let loading: { day: string; promise: Promise<Spend> } | null = null;

/** For tests. */
export function resetPaperSpendCache(): void {
  cache = null;
  loading = null;
}

async function load(sb: SupabaseClient, day: string): Promise<Spend> {
  const out: Spend = new Map();
  let after: string | undefined;
  for (;;) {
    let query = sb
      .from("ad_campaigns")
      .select("id, daily_budget_cents, paper_spend_today_cents, paper_spend_date")
      .eq("paper_spend_date", day)
      .gt("paper_spend_today_cents", 0)
      .order("id", { ascending: true })
      .limit(PAGE_SIZE);
    if (after) query = query.gt("id", after);
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    if (!Array.isArray(data)) return out;
    const rows = data as (PaperBudgetFields & { id: string })[];
    for (const row of rows) out.set(row.id, row);
    if (rows.length < PAGE_SIZE) return out;
    after = rows[rows.length - 1].id;
  }
}

/**
 * Today's paper spend by campaign id. A campaign that is missing spent nothing.
 *
 * Never throws: the columns ride behind a hand-applied migration, and a paper
 * budget is not worth failing a fill over. On an error the last answer from the
 * same day stands, or an empty one, and the error is logged. It was silent
 * before, which is how it stayed broken.
 */
export async function paperSpendToday(
  sb: SupabaseClient,
  day: string,
  now = Date.now(),
): Promise<Spend> {
  if (cache && cache.day === day && now - cache.at < PAPER_SPEND_CACHE_MS) return cache.value;
  // One read at a time: fills that arrive meanwhile wait for the same answer.
  if (loading?.day === day) return loading.promise;
  const promise = load(sb, day)
    .catch((err: unknown) => {
      console.error("[ads] paper spend unavailable", err instanceof Error ? err.message : err);
      return cache?.day === day ? cache.value : (new Map() as Spend);
    })
    .then((value) => {
      cache = { at: now, day, value };
      return value;
    })
    .finally(() => {
      if (loading?.promise === promise) loading = null;
    });
  loading = { day, promise };
  return promise;
}
