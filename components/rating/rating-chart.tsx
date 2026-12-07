// Rating history as hand-rolled inline SVG (no charting library, like the AEO
// trend). Plots the headline rating on a fixed 0-100 axis. Days measured by a
// different source than the latest point are left out, so the line never
// joins a Domain Rating to an open rating.

import { headline, type Snapshot } from "@/lib/rating/core";

export function RatingChart({
  history,
  goal,
  width = 640,
  height = 180,
  compact = false,
}: {
  history: Snapshot[];
  goal?: number | null;
  width?: number;
  height?: number;
  compact?: boolean;
}) {
  const sorted = [...history].sort((a, b) => a.day.localeCompare(b.day));
  const latest = headline(sorted[sorted.length - 1]);
  const pts = sorted
    .map((s) => ({ day: s.day, h: headline(s) }))
    .filter((p): p is { day: string; h: NonNullable<ReturnType<typeof headline>> } => !!p.h && p.h.source === latest?.source);
  if (!pts.length) {
    return compact ? null : <p className="text-sm text-[var(--color-muted)]">No rating history yet. The first point lands today.</p>;
  }
  const padX = compact ? 2 : 30;
  const padY = compact ? 3 : 12;
  const t0 = Date.parse(pts[0]!.day);
  const span = Math.max(1, Date.parse(pts[pts.length - 1]!.day) - t0);
  const x = (day: string) => (pts.length === 1 ? width / 2 : padX + ((Date.parse(day) - t0) / span) * (width - padX * 2));
  // Compact sparklines zoom to the data; the full chart keeps the honest 0-100 axis.
  const values = pts.map((p) => p.h.value);
  const lo = compact ? Math.max(0, Math.min(...values) - 2) : 0;
  const hi = compact ? Math.min(100, Math.max(...values) + 2) : 100;
  const y = (v: number) => padY + ((hi - v) / Math.max(1, hi - lo)) * (height - padY * 2);
  const line = pts.map((p) => `${x(p.day).toFixed(1)},${y(p.h.value).toFixed(1)}`).join(" ");
  const last = pts[pts.length - 1]!;
  const label = `Rating from ${pts[0]!.day} to ${last.day}: ${pts[0]!.h.value} to ${last.h.value}`;

  return (
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label} className={compact ? "h-8 w-28" : "w-full"} preserveAspectRatio="none">
      {!compact &&
        [0, 25, 50, 75, 100].map((v) => (
          <g key={v}>
            <line x1={padX} x2={width - padX} y1={y(v)} y2={y(v)} stroke="var(--color-border, #1f2630)" strokeWidth="1" />
            <text x={padX - 6} y={y(v) + 4} textAnchor="end" fontSize="10" fill="var(--color-muted, #64748b)">
              {v}
            </text>
          </g>
        ))}
      {!compact && goal ? (
        <g>
          <line x1={padX} x2={width - padX} y1={y(goal)} y2={y(goal)} stroke="var(--color-warn, #fcd34d)" strokeWidth="1" strokeDasharray="4 4" />
          <text x={width - padX} y={y(goal) - 4} textAnchor="end" fontSize="10" fill="var(--color-warn, #fcd34d)">
            goal {goal}
          </text>
        </g>
      ) : null}
      {pts.length > 1 && (
        <polyline points={line} fill="none" stroke="var(--color-accent, #6ee7b7)" strokeWidth={compact ? 3 : 2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      )}
      <circle cx={x(last.day)} cy={y(last.h.value)} r={compact ? 4 : 3.5} fill="var(--color-accent, #6ee7b7)" />
    </svg>
  );
}

/** Tranco rank over time. Lower is better, so the axis is flipped: up means the rank improved. */
export function RankChart({ history, width = 640, height = 110 }: { history: Snapshot[]; width?: number; height?: number }) {
  const pts = [...history].filter((s) => s.tranco_rank && s.tranco_rank > 0).sort((a, b) => a.day.localeCompare(b.day));
  if (pts.length < 2) return null;
  const pad = 10;
  const ranks = pts.map((p) => p.tranco_rank!);
  const best = Math.min(...ranks);
  const worst = Math.max(...ranks);
  const t0 = Date.parse(pts[0]!.day);
  const span = Math.max(1, Date.parse(pts[pts.length - 1]!.day) - t0);
  const x = (day: string) => pad + ((Date.parse(day) - t0) / span) * (width - pad * 2);
  const y = (r: number) => pad + ((r - best) / Math.max(1, worst - best)) * (height - pad * 2);
  const line = pts.map((p) => `${x(p.day).toFixed(1)},${y(p.tranco_rank!).toFixed(1)}`).join(" ");
  const fmt = (n: number) => `#${n.toLocaleString("en-US")}`;
  return (
    <figure>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Tranco rank from ${fmt(pts[0]!.tranco_rank!)} to ${fmt(pts[pts.length - 1]!.tranco_rank!)}`} className="w-full" preserveAspectRatio="none">
        <polyline points={line} fill="none" stroke="var(--color-muted, #9aa3b2)" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </svg>
      <figcaption className="mt-1 flex justify-between text-xs text-[var(--color-muted)]">
        <span>
          {pts[0]!.day}: {fmt(pts[0]!.tranco_rank!)}
        </span>
        <span>
          best {fmt(best)} · now {fmt(pts[pts.length - 1]!.tranco_rank!)}
        </span>
      </figcaption>
    </figure>
  );
}
