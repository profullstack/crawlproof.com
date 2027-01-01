"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

type Dest = { key: string; label: string; reward: string; min: string; terms: string };
type Link = { code: string; url: string; label: string; active: boolean };

export function ReferralLinks({ destinations, links }: { destinations: Dest[]; links: Link[] }) {
  const router = useRouter();
  const [dest, setDest] = useState(destinations[0]?.key ?? "");
  const [made, setMade] = useState<{ url: string; share: string } | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const d = destinations.find((x) => x.key === dest);

  async function call(method: "POST" | "DELETE", body: object) {
    setBusy(true); setNote("");
    try {
      const r = await fetch("/api/conversions/links", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setNote(j.error ?? "That did not work. Try again."); return null; }
      router.refresh();
      return j;
    } catch { setNote("No connection. Try again."); return null; } finally { setBusy(false); }
  }
  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); setNote("Copied."); } catch { setNote("Select the text and copy it."); }
  }

  return (
    <div className="space-y-4 text-sm">
      {d ? (
        <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); const j = await call("POST", { destination: dest }); if (j) setMade({ url: j.url, share: j.share }); }}>
          <p>Earn <b>{d.reward}</b> in ad credit when someone new makes a first purchase of {d.min} or more.</p>
          <label className="block">What to share
            <select className="input mt-1 w-full" value={dest} onChange={(e) => { setDest(e.target.value); setMade(null); }}>
              {destinations.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
            </select>
          </label>
          <p className="text-xs text-[var(--color-muted)]">{d.terms}</p>
          <button className="btn btn-primary" disabled={busy}>Get my link</button>
        </form>
      ) : <p className="text-[var(--color-muted)]">No program is taking new referrals right now. Rewards you already earned are not affected.</p>}
      {made && (
        <div className="space-y-2">
          <label className="block">Ready to paste. It says you earn credit, which people should know.
            <textarea readOnly rows={3} className="input mt-1 w-full" value={made.share} onFocus={(e) => e.target.select()} />
          </label>
          <div className="flex gap-2">
            <button type="button" className="btn" onClick={() => copy(made.share)}>Copy text</button>
            <button type="button" className="btn" onClick={() => copy(made.url)}>Copy link only</button>
          </div>
        </div>
      )}
      <p role="status" aria-live="polite">{note}</p>
      {links.length > 0 && (
        <ul className="space-y-2">{links.map((l) => (
          <li key={l.code} className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-border)] pt-2">
            <span>{l.label}<br /><code className="break-all">{l.url}</code></span>
            {l.active ? <button type="button" className="btn" disabled={busy} onClick={() => call("DELETE", { code: l.code })}>Stop this link</button> : <span>Stopped</span>}
          </li>))}
        </ul>
      )}
    </div>
  );
}
