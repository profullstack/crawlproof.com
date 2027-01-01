import Link from "next/link";
import { BulkProjectForm } from "./bulk-form";
import { NewProjectForm } from "./form";

export const metadata = { title: "New project" };

// Only same-site relative paths (guards against open redirects).
function safeNext(next: string | undefined): string | null {
  return next && /^\/(?![/\\])/.test(next) ? next : null;
}

export default async function NewProjectPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; mode?: string }>;
}) {
  const { next: nextParam, mode } = await searchParams;
  const next = safeNext(nextParam);
  const bulk = mode === "bulk";
  const tab = (toBulk: boolean) => {
    const params = new URLSearchParams();
    if (toBulk) params.set("mode", "bulk");
    if (next) params.set("next", next);
    const query = params.toString();
    return `/dashboard/projects/new${query ? `?${query}` : ""}`;
  };
  return (
    <div className="mx-auto max-w-xl">
      <Link href="/dashboard" className="text-sm text-[var(--color-muted)]">
        ← Dashboard
      </Link>
      <h1 className="mt-4 text-3xl font-bold">New project</h1>
      <p className="mt-2 text-[var(--color-muted)]">
        Group audits under one project. You can also schedule weekly re-audits on Pro.
      </p>
      <p className="mt-2 text-sm text-[var(--color-muted)]">
        Stats are on from the start. If a GitHub repo you connected matches the domain, we open a
        pull request that adds the tag; otherwise copy it from the project&apos;s Stats tab.
      </p>
      <nav
        aria-label="How many sites"
        className="mt-6 inline-flex gap-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] p-1 text-sm"
      >
        {[false, true].map((toBulk) => (
          <Link
            key={String(toBulk)}
            href={tab(toBulk)}
            aria-current={toBulk === bulk ? "page" : undefined}
            className={`rounded-md px-3 py-1 ${
              toBulk === bulk ? "bg-[var(--color-bg)] font-semibold" : "text-[var(--color-muted)]"
            }`}
          >
            {toBulk ? "List of sites" : "One site"}
          </Link>
        ))}
      </nav>
      {bulk ? <BulkProjectForm next={next} /> : <NewProjectForm next={next} />}
    </div>
  );
}
