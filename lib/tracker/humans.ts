// The one place that says what "human" means on the analytics pages.
//
// WHY: the dashboards used to lead with a bot-inclusive total. On one property
// 99% of ~257k weekly hits were a single AI training crawler, and the card was
// read as "80k pageviews a day" for a site with a few hundred real readers.
// Every headline now leads with humans and shows bot crawls separately, and
// every number that gets labelled points at these strings so the definition
// is the same wherever it is shown.
//
// Definition (mirrored in supabase/migrations/20260905120000_tracker_human_split.sql):
//   human = bucket does NOT start with "bot:"  (ai_referral / search / social /
//           referral / human:direct — a person arriving from ChatGPT is a person)
//   bot   = bucket starts with "bot:"          (named AI crawlers + bot:other)
// so humans + bots = events, exactly.

// Two human figures, and the names keep them apart:
//   VISITORS — distinct visitor ids per day (tracker_visitor_daily_stats),
//              the number of PEOPLE. This is the headline.
//   HUMANS   — every beacon from a non-crawler (tracker_daily_stats), i.e.
//              EVENTS: the page view plus each scroll depth, click and form
//              submit stats.js fires. Three to four per page view. It used to
//              be labelled "Human visits" and read 100x above the number of
//              people; it keeps its name in code and loses it in the UI.
export const VISITORS_LABEL = "Human visitors";
export const HUMANS_LABEL = "Human events";
export const BOTS_LABEL = "Bot crawls";
export const PAGEVIEWS_LABEL = "Page views";
export const ACTIVE_USERS_LABEL = "Active users";
export const ACTIVE_RATE_LABEL = "Active rate";

export const VISITORS_DEFINITION =
  "Distinct people, counted once per site per day by the visitor id the tracker stores in the browser. Crawlers and scripted browsers are excluded.";

export const ACTIVE_USERS_DEFINITION =
  "Human visitors whose browser showed a person was there: a real click, tap, key press or scroll, or the page kept visible and focused for 10 seconds. Automated browsers that announce themselves (navigator.webdriver) never count, and neither do crawlers or scripted browsers.";

export const HUMANS_DEFINITION =
  "Every tracked event from a visitor not identified as a crawler: the page view plus each scroll depth, click and form submit. Several per page view, so this is not a count of people. Includes visits referred by AI assistants such as ChatGPT or Perplexity.";

export const PAGEVIEWS_DEFINITION =
  "Pages rendered for people: one per page load from a visitor not identified as a crawler or a scripted browser.";

export const BOTS_DEFINITION =
  "Hits from user agents identified as crawlers (AI training and retrieval bots, search engine bots, other automated clients) plus scripted browsers caught by volume. Not people — and not prospects. This is a protection counter: most of these are refused or rate-limited scraper swarms that rotate IPs to dodge the paywall, so a high number means the gate is working, not that traffic went unmonetised. It is not a funnel for x402 day-pass sales, which only convert the rare agents configured to pay automatically; do not read this count against payer or revenue figures.";

export const AI_REFERRALS_DEFINITION =
  "People who arrived from an AI assistant. These are already counted inside human visits.";

export const ALL_EVENTS_DEFINITION =
  "Every tracked event, human and bot together. This is the old headline number; bots can dominate it.";

/**
 * The side of the line a single hit falls on, as recorded in the `kind`
 * column of the bucket-less rollups (tracker_event/device/geo/exit_daily_stats)
 * by 20260905190000_tracker_kind_split.sql. Rows written before that
 * migration are 'unknown' in the database and are never produced here.
 */
export type TrackerKind = "human" | "bot";

/** Same rule as the SQL: bot iff the bucket starts with "bot:". */
export function kindFromBucket(bucket: string): TrackerKind {
  return bucket.startsWith("bot:") ? "bot" : "human";
}

type Countable = number | string | null | undefined;

/** Coerce a PostgREST count (bigint columns arrive as strings). null when absent. */
export function toCount(value: Countable): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Humans for one RPC row. Prefers the `humans` column the split migration
 * adds; before it is applied the column is missing, and the identity
 * humans = events - bots is exact for every bucket-based leg, so fall back to
 * that rather than to zero (a dashboard that says "0 human visits" while the
 * bot column climbs is the misreading this exists to prevent, mirrored).
 */
export function humansFrom(row: {
  humans?: Countable;
  events: Countable;
  bots: Countable;
}): number {
  const explicit = toCount(row.humans);
  if (explicit !== null) return explicit;
  return Math.max(0, (toCount(row.events) ?? 0) - (toCount(row.bots) ?? 0));
}
