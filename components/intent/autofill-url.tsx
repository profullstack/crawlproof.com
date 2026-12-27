"use client";

import { useRef, useState, useTransition } from "react";
import { autofillWatchAction } from "@/app/actions/intent";

/**
 * Optional: paste the product's own URL and pre-fill the new-watch form from
 * the rendered page. The render runs on the c0mpute browser and c0mpute drafts
 * the fields; everything stays editable and nothing is saved until the form is
 * submitted. The sibling inputs are plain (uncontrolled) DOM, so we set their
 * values directly on the surrounding <form>.
 */
export function AutofillUrl() {
  const ref = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const fill = () => {
    if (!url.trim() || pending) return;
    start(async () => {
      setError(null);
      setNote(null);
      const r = await autofillWatchAction(url.trim());
      if (!r.ok) {
        setError(r.error);
        return;
      }
      const form = ref.current?.closest("form");
      if (!form) return;
      const set = (name: string, value: string) => {
        const el = form.elements.namedItem(name);
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
          el.value = value;
        }
      };
      const { name, sells, keywords, competitors } = r.fields;
      if (name) set("name", name);
      if (sells) set("sells", sells);
      if (keywords.length) set("keywords", keywords.join(", "));
      if (competitors.length) set("competitors", competitors.join(", "));
      setNote("Filled from your site — edit anything below, then create the watch.");
    });
  };

  return (
    <div
      ref={ref}
      className="rounded-md border border-[var(--color-border)] bg-[var(--color-bg)] p-3 sm:col-span-2"
    >
      <label className="text-sm font-medium">
        Autofill from your site (optional)
        <div className="mt-1 flex flex-wrap gap-2">
          <input
            type="url"
            inputMode="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                fill();
              }
            }}
            placeholder="https://your-product.com"
            className="input min-w-48 flex-1"
            aria-label="Your product's website URL"
          />
          <button type="button" className="btn" disabled={pending || !url.trim()} onClick={fill}>
            {pending ? "Reading your site…" : "Fetch from site"}
          </button>
        </div>
      </label>
      <p className="mt-1 text-xs text-[var(--color-muted)]">
        We render the page with the c0mpute browser and draft the name, pitch, keywords and competitors below. Nothing is
        saved until you submit.
      </p>
      {note && <p className="mt-2 text-xs text-[var(--color-pass)]">{note}</p>}
      {error && <p className="mt-2 text-xs text-[var(--color-fail)]">{error}</p>}
    </div>
  );
}
