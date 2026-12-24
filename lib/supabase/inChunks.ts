// PostgREST puts a filter in the URL, and an id is 37 characters there. Our
// gateway refuses a URL somewhere between 16 and 31 KB (measured 2026-12-24:
// 400 ids pass, 800 do not), so `.in(column, ids)` with a list that grows with
// the data works for months and then fails on every call. PostgREST also returns
// at most 1,000 rows an answer, whatever limit or range is asked for.

/** Ids in one request. 200 uuids are about 8 KB of URL. */
export const IN_CHUNK = 200;

export function chunk<T>(items: readonly T[], size = IN_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

type Answer = { data: unknown; error: { message?: string } | null };

/**
 * Run one query per chunk of ids and join the rows. Stops at the first error
 * and returns it, so a caller never mistakes part of an answer for all of it.
 * For lookups of about one row per id: a chunk's answer is still capped at 1,000.
 */
export async function selectIn<Row>(
  ids: readonly string[],
  query: (ids: string[]) => PromiseLike<Answer>,
): Promise<{ data: Row[] | null; error: { message?: string } | null }> {
  const rows: Row[] = [];
  for (const part of chunk([...new Set(ids.filter(Boolean))])) {
    const { data, error } = await query(part);
    if (error) return { data: null, error };
    if (Array.isArray(data)) rows.push(...(data as Row[]));
  }
  return { data: rows, error: null };
}

/** Read every row, a page at a time, ordered by id. */
export async function selectAll<Row extends { id: string }>(
  page: (after: string | undefined, limit: number) => PromiseLike<Answer>,
  limit = 500,
): Promise<{ data: Row[] | null; error: { message?: string } | null }> {
  const rows: Row[] = [];
  let after: string | undefined;
  for (;;) {
    const { data, error } = await page(after, limit);
    if (error) return { data: null, error };
    const got = (Array.isArray(data) ? data : []) as Row[];
    rows.push(...got);
    if (got.length < limit) return { data: rows, error: null };
    after = got[got.length - 1].id;
  }
}
