import Link from "next/link";

export function Pager({ page, total, size, path, params }: { page: number; total: number; size: number; path: string; params: Record<string, string | undefined> }) {
  const last = Math.max(1, Math.ceil(total / size));
  if (last === 1) return null;
  const href = (p: number) => {
    const s = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) s.set(k, v);
    if (p > 1) s.set("page", String(p));
    return s.size ? `${path}?${s}` : path;
  };
  return (
    <nav aria-label="Pages" className="mt-4 flex items-center gap-3 text-sm">
      {page > 1 && <Link className="btn px-3 py-1.5 text-sm" href={href(Math.min(page - 1, last))}>Previous</Link>}
      <span className="text-[var(--color-muted)]">Page {page} of {last}</span>
      {page < last && <Link className="btn px-3 py-1.5 text-sm" href={href(page + 1)}>Next</Link>}
    </nav>
  );
}
