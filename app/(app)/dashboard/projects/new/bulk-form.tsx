"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { createProjectsBulk, type BulkCreateResult } from "@/app/actions/createProjectsBulk";
import {
  BULK_MAX,
  BULK_MAX_CHARS,
  parseSiteList,
  type BulkSchedule,
} from "@/lib/projects/bulkList";

const LABEL = "text-xs uppercase tracking-wider text-[var(--color-muted)]";

export function BulkProjectForm({ next }: { next?: string | null }) {
  const [pending, startTransition] = useTransition();
  const [text, setText] = useState("");
  const [schedule, setSchedule] = useState<BulkSchedule>("off");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Extract<BulkCreateResult, { ok: true }> | null>(null);

  const list = useMemo(() => parseSiteList(text), [text]);
  const count = list.sites.length;
  const tooMany = count > BULK_MAX;

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.target;
    const file = input.files?.[0];
    if (!file) return;
    setError(null);
    if (file.size > 5_000_000) {
      setError("That file is too large.");
    } else {
      // Only the first site on each row: the rest of a CSV is other columns.
      const { sites } = parseSiteList(await file.text(), { firstPerLine: true });
      if (sites.length === 0) setError("No domains or URLs found in that file.");
      else setText((t) => [t.trim(), ...sites].filter(Boolean).join("\n"));
    }
    input.value = "";
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      try {
        const res = await createProjectsBulk({ text, schedule });
        if (res.ok) setResult(res);
        else setError(res.error);
      } catch {
        setError("The request failed. It is safe to submit the same list again.");
      }
    });
  }

  if (result) {
    return (
      <div className="mt-6 space-y-4" role="status">
        <p className="text-lg font-semibold">
          {result.created.length} {result.created.length === 1 ? "project" : "projects"} created
        </p>
        {result.existing.length > 0 && (
          <Details title={`${result.existing.length} already in your projects, left as they were`}>
            {result.existing.map((site) => (
              <li key={site} className="break-all">{site}</li>
            ))}
          </Details>
        )}
        {result.rejected.length > 0 && (
          <Details open title={`${result.rejected.length} not added`}>
            {result.rejected.map((r, i) => (
              <li key={i} className="break-all">
                {r.site} <span className="text-[var(--color-muted)]">({r.reason})</span>
              </li>
            ))}
          </Details>
        )}
        <div className="flex flex-wrap gap-3">
          <Link href={next ?? "/dashboard"} className="btn btn-primary">
            {next ? "Continue" : "View projects"}
          </Link>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setResult(null);
              setText("");
            }}
          >
            Add another list
          </button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="mt-6 space-y-3">
      <div>
        <label htmlFor="bulk-sites" className={LABEL}>
          Domains or URLs
        </label>
        <textarea
          id="bulk-sites"
          className="input mt-1 font-mono text-sm"
          rows={12}
          placeholder={"example.com\nhttps://shop.example.org\nexample.net/pricing"}
          required
          maxLength={BULK_MAX_CHARS}
          spellCheck={false}
          autoCapitalize="off"
          value={text}
          onChange={(e) => setText(e.target.value)}
          autoFocus
        />
        <p className="mt-1 text-xs text-[var(--color-muted)]" aria-live="polite">
          {count === 0
            ? `One per line, or separated by commas or spaces. Up to ${BULK_MAX} at a time.`
            : [
                `${count} ${count === 1 ? "site" : "sites"}`,
                list.duplicates > 0 && `${list.duplicates} repeated`,
                list.unreadable.length > 0 && `${list.unreadable.length} unreadable`,
              ]
                .filter(Boolean)
                .join(" · ")}
        </p>
        {tooMany && (
          <p className="mt-1 text-sm text-[var(--color-fail)]">
            Submit up to {BULK_MAX} sites at a time.
          </p>
        )}
      </div>
      <div>
        <label htmlFor="bulk-file" className={LABEL}>
          Or load a .txt or .csv file
        </label>
        <input
          id="bulk-file"
          type="file"
          accept=".txt,.csv,.tsv,text/plain,text/csv"
          className="mt-1 block w-full text-sm"
          onChange={onFile}
        />
      </div>
      <div>
        <label htmlFor="bulk-schedule" className={LABEL}>
          Schedule for every site
        </label>
        <select
          id="bulk-schedule"
          className="input mt-1"
          value={schedule}
          onChange={(e) => setSchedule(e.target.value as BulkSchedule)}
        >
          <option value="off">No schedule</option>
          <option value="daily">Daily re-audits</option>
          <option value="weekly">Weekly re-audits</option>
          <option value="monthly">Monthly re-audits</option>
        </select>
        <p className="mt-1 text-xs text-[var(--color-muted)]">
          {schedule === "off"
            ? "Adding sites is free. Audits run only when you start them."
            : "Each site spends credits every time its re-audit runs. Runs are spread out, not all at once."}
        </p>
      </div>
      {error && (
        <p role="alert" className="text-sm text-[var(--color-fail)]">
          {error}
        </p>
      )}
      <button
        type="submit"
        className="btn btn-primary w-full"
        disabled={pending || count === 0 || tooMany}
      >
        {pending
          ? "Creating…"
          : count > 0
            ? `Create ${count} ${count === 1 ? "project" : "projects"}`
            : "Create projects"}
      </button>
    </form>
  );
}

function Details({
  title,
  open,
  children,
}: {
  title: string;
  open?: boolean;
  children: React.ReactNode;
}) {
  return (
    <details open={open} className="card p-4 text-sm">
      <summary className="cursor-pointer font-medium">{title}</summary>
      <ul className="mt-2 max-h-64 space-y-1 overflow-y-auto">{children}</ul>
    </details>
  );
}
