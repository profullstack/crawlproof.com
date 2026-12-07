// Shared table for the public leaderboard and directory. Listed domains paid
// for an advanced slot and opted in, so the link out is a normal (do-follow)
// link; that is the listing they are paying for.

import { AHREFS_ATTRIBUTION, AHREFS_URL, fmtDelta, sourceLabel } from "@/lib/rating/core";
import type { ListedDomain } from "@/lib/rating/store";

export function ListedTable({ rows, ranked = false }: { rows: ListedDomain[]; ranked?: boolean }) {
  if (!rows.length) {
    return (
      <p className="card p-6 text-[var(--color-muted)]">
        Nobody is listed yet. Track a domain, make it advanced and switch on the public listing to be first.
      </p>
    );
  }
  const anyAhrefs = rows.some((r) => r.source === "ahrefs");
  return (
    <>
      <div className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-xs uppercase tracking-wider text-[var(--color-muted)]">
            <tr>
              {ranked && <th className="p-3">Rank</th>}
              <th className="p-3">Website</th>
              <th className="p-3">Rating</th>
              <th className="p-3">30-day growth</th>
              <th className="p-3">Tranco rank</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.domain} className="border-t border-[var(--color-border)]">
                {ranked && <td className="p-3 text-[var(--color-muted)]">{i + 1}</td>}
                <td className="p-3">
                  <a href={`https://${r.domain}`} target="_blank" rel="noopener" className="font-semibold hover:underline">
                    {r.domain}
                  </a>
                </td>
                <td className="p-3">
                  <strong>{r.rating}</strong>{" "}
                  <span className="text-xs text-[var(--color-muted)]">{r.source ? sourceLabel(r.source) : ""}</span>
                </td>
                <td className={`p-3 ${r.growth_30d && r.growth_30d > 0 ? "text-[var(--color-pass)]" : "text-[var(--color-muted)]"}`}>
                  {r.growth_30d === null ? "new" : fmtDelta(r.growth_30d)}
                </td>
                <td className="p-3">{r.tranco_rank ? `#${r.tranco_rank.toLocaleString("en-US")}` : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {anyAhrefs && (
        <p className="mt-2 text-xs text-[var(--color-muted)]">
          <a href={AHREFS_URL} target="_blank" rel="noreferrer" className="underline">
            {AHREFS_ATTRIBUTION}
          </a>
        </p>
      )}
    </>
  );
}
