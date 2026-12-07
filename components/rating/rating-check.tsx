"use client";

// The instant check on /rating. Posts a domain to /api/rating/v1/check and
// shows the reading, with the Ahrefs attribution when the number is theirs.

import { useState } from "react";

type Result = {
  domain: string;
  rating: number | null;
  source: "ahrefs" | "open" | null;
  open_score: number | null;
  tranco_rank: number | null;
  wikipedia_links: number | null;
  hacker_news_stories: number | null;
  github_repos: number | null;
  attribution?: string;
  attribution_url?: string;
};

const n = (v: number | null) => (v === null ? "n/a" : v.toLocaleString("en-US"));

export function RatingCheck() {
  const [domain, setDomain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!domain.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/rating/v1/check", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ domain }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setResult(null);
        setError(typeof json.error === "string" ? json.error : "Could not check that domain. Try again.");
      } else {
        setResult(json as Result);
      }
    } catch {
      setError("Could not reach the server. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <form onSubmit={submit} className="flex flex-wrap gap-3">
        <label className="sr-only" htmlFor="rating-domain">
          Domain
        </label>
        <input
          id="rating-domain"
          className="input min-w-0 grow"
          placeholder="yourdomain.com"
          value={domain}
          onChange={(e) => setDomain(e.target.value)}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          required
        />
        <button className="btn btn-primary" disabled={busy}>
          {busy ? "Checking…" : "Check rating"}
        </button>
      </form>
      <div aria-live="polite">
        {error && <p className="mt-3 text-sm text-[var(--color-fail)]">{error}</p>}
        {result && (
          <div className="card mt-5 p-5">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <div className="text-sm text-[var(--color-muted)]">{result.domain}</div>
                <div className="text-5xl font-extrabold">{result.rating ?? "n/a"}</div>
                <div className="text-sm text-[var(--color-muted)]">
                  {result.source === "ahrefs" ? (
                    <a href={result.attribution_url} target="_blank" rel="noreferrer" className="underline">
                      {result.attribution}
                    </a>
                  ) : (
                    "CrawlProof open rating, out of 100"
                  )}
                </div>
              </div>
              <a href={`/signup?redirect=${encodeURIComponent(`/dashboard/rating?add=${result.domain}`)}`} className="btn btn-primary">
                Track {result.domain} free
              </a>
            </div>
            <dl className="mt-5 grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
              <div>
                <dt className="text-[var(--color-muted)]">Tranco rank</dt>
                <dd className="font-semibold">{result.tranco_rank ? `#${n(result.tranco_rank)}` : "not in top 1M"}</dd>
              </div>
              <div>
                <dt className="text-[var(--color-muted)]">Wikipedia articles</dt>
                <dd className="font-semibold">{n(result.wikipedia_links)}</dd>
              </div>
              <div>
                <dt className="text-[var(--color-muted)]">Hacker News stories</dt>
                <dd className="font-semibold">{n(result.hacker_news_stories)}</dd>
              </div>
              <div>
                <dt className="text-[var(--color-muted)]">GitHub repositories</dt>
                <dd className="font-semibold">{n(result.github_repos)}</dd>
              </div>
            </dl>
            {result.source === "ahrefs" && result.open_score !== null && (
              <p className="mt-3 text-xs text-[var(--color-muted)]">CrawlProof open rating: {result.open_score}</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
