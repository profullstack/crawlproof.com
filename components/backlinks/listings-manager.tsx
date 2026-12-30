"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  MAX_PASTE_ROWS,
  PRICE_HELP,
  PRICE_KEYS,
  PRICE_LABEL,
  RELS,
  parseList,
  parsePrice,
  type ListingPatch,
  type PriceKey,
} from "@/lib/backlinks/core";
import type { Listing } from "@/lib/backlinks/store";
import { api, msg } from "./api";

type Notice = { ok: boolean; text: string; lines?: string[] } | null;
type Fields = Partial<Record<PriceKey | "niche" | "rel" | "turnaround_days", string>>;

/** Form text to a patch. Blank = leave alone; "off" on a price = stop offering it. */
function toPatch(f: Fields): ListingPatch {
  const patch: Record<string, unknown> = {};
  for (const k of PRICE_KEYS) {
    const v = f[k]?.trim();
    if (!v) continue;
    if (/^(off|none|-)$/i.test(v)) patch[k] = null;
    else {
      const cents = parsePrice(v);
      if (cents === null) throw new Error(`${PRICE_LABEL[k]}: "${v}" is not a price.`);
      patch[k] = cents;
    }
  }
  if (f.niche?.trim()) patch.niche = f.niche;
  if (f.rel) patch.rel = f.rel;
  if (f.turnaround_days?.trim()) patch.turnaround_days = Number(f.turnaround_days);
  return patch as ListingPatch;
}

function PriceInputs({ value, onChange, placeholder }: { value: Fields; onChange: (f: Fields) => void; placeholder: string }) {
  const set = (k: keyof Fields) => (e: { target: { value: string } }) => onChange({ ...value, [k]: e.target.value });
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {PRICE_KEYS.map((k) => (
        <label key={k} className="text-sm" title={PRICE_HELP[k]}>
          <span className="mb-1 block font-semibold">{PRICE_LABEL[k]} ($)</span>
          <input className="input" inputMode="decimal" value={value[k] ?? ""} onChange={set(k)} placeholder={placeholder} />
        </label>
      ))}
      <label className="text-sm">
        <span className="mb-1 block font-semibold">Niche</span>
        <input className="input" value={value.niche ?? ""} onChange={set("niche")} placeholder="e.g. saas" />
      </label>
      <label className="text-sm">
        <span className="mb-1 block font-semibold">Link type</span>
        <select className="input" value={value.rel ?? ""} onChange={set("rel")}>
          <option value="">{placeholder === "keep" ? "keep" : "sponsored (default)"}</option>
          {RELS.map((r) => <option key={r}>{r}</option>)}
        </select>
      </label>
      <label className="text-sm">
        <span className="mb-1 block font-semibold">Turnaround (days)</span>
        <input className="input" type="number" min={1} max={60} value={value.turnaround_days ?? ""} onChange={set("turnaround_days")} placeholder={placeholder === "keep" ? "keep" : "7"} />
      </label>
    </div>
  );
}

export function ListingsManager(props: {
  listings: Listing[];
  total: number;
  q: string;
  state: string;
  token: string;
  mySites: string[];
}) {
  const { listings, total, q, state, token, mySites } = props;
  const router = useRouter();
  const [refreshing, startTransition] = useTransition();
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState<Notice>(null);
  const [text, setText] = useState("");
  const [defaults, setDefaults] = useState<Fields>({ link_cents: "50" });
  const [updateExisting, setUpdateExisting] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [allMatching, setAllMatching] = useState(false);
  const [bulk, setBulk] = useState<Fields>({});
  const [percent, setPercent] = useState("");
  const [showProof, setShowProof] = useState(listings.some((l) => !l.verified_at));

  const preview = useMemo(() => {
    if (!text.trim()) return null;
    try {
      return parseList(text, toPatch(defaults));
    } catch {
      return parseList(text);
    }
  }, [text, defaults]);

  // Ids from a page we have left must not be acted on.
  const visible = listings.filter((l) => picked.has(l.id)).map((l) => l.id);
  const count = allMatching ? total : visible.length;
  const selection = allMatching ? { all: true, q, state: state || undefined } : { ids: visible };

  async function run(name: string, fn: () => Promise<Notice>) {
    setBusy(name);
    setNotice(null);
    try {
      setNotice(await fn());
      startTransition(() => router.refresh());
    } catch (e) {
      setNotice({ ok: false, text: msg(e) });
    } finally {
      setBusy("");
    }
  }

  const add = () =>
    run("add", async () => {
      const r = await api<{ inserted: number; updated: number; skipped: number; error_count: number; errors: { line: number; text: string; reason: string }[] }>(
        "POST", "listings", { text, defaults: toPatch(defaults), update_existing: updateExisting },
      );
      if (!r.error_count) setText("");
      if (r.inserted) setShowProof(true);
      return {
        ok: true,
        text: `${r.inserted} added, ${r.updated} updated, ${r.skipped} already listed${r.error_count ? `, ${r.error_count} line${r.error_count === 1 ? "" : "s"} skipped` : ""}.`,
        lines: r.errors.slice(0, 20).map((e) => `Line ${e.line}: ${e.text} (${e.reason})`),
      };
    });

  const patch = (name: string, body: Record<string, unknown>) =>
    run(name, async () => {
      const r = await api<{ updated: number }>("PATCH", "listings", { ...selection, ...body });
      setBulk({});
      setPercent("");
      return { ok: true, text: `${r.updated} listing${r.updated === 1 ? "" : "s"} updated.` };
    });

  const remove = () => {
    if (!confirm(`Delete ${count} listing${count === 1 ? "" : "s"}? Open orders are not affected.`)) return;
    void run("delete", async () => {
      const r = await api<{ deleted: number }>("DELETE", "listings", selection);
      setPicked(new Set());
      setAllMatching(false);
      return { ok: true, text: `${r.deleted} deleted.` };
    });
  };

  const verify = (sel: Record<string, unknown>) =>
    run("verify", async () => {
      const r = await api<{ checked: number; verified: number; still_unverified: number }>("POST", "listings/verify", sel);
      return {
        ok: true,
        text: `Checked ${r.checked}: ${r.verified} verified. ${r.still_unverified ? `${r.still_unverified} still to go; we keep checking in the background.` : "Everything is verified."}`,
      };
    });

  const saveCell = (l: Listing, k: PriceKey, raw: string) => {
    const was = l[k] === null ? "" : String(l[k]! / 100);
    if (raw.trim() === was) return;
    void run("cell", async () => {
      await api("PATCH", "listings", { ids: [l.id], set: raw.trim() ? toPatch({ [k]: raw }) : { [k]: null } });
      return { ok: true, text: `${l.domain}: ${PRICE_LABEL[k]} saved.` };
    });
  };

  const toggle = (id: string) => {
    setAllMatching(false);
    setPicked((p) => {
      const next = new Set(p);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };
  const pageAll = listings.length > 0 && visible.length === listings.length;
  const working = !!busy || refreshing;

  return (
    <div>
      <section className="card mt-6 p-5">
        <h2 className="text-xl font-bold">Add sites in bulk</h2>
        <p className="mt-1 text-sm text-[var(--color-muted)]">
          Paste up to {MAX_PASTE_ROWS.toLocaleString("en-US")} domains or URLs. Prices and a niche after the URL override the defaults for that line: <code>example.com, 50, 120, 200, saas</code> is link, blog post, written post, niche.
        </p>
        <label className="mt-3 block text-sm">
          <span className="mb-1 block font-semibold">Domains or URLs</span>
          <textarea className="input font-mono text-sm" rows={8} value={text} onChange={(e) => setText(e.target.value)} placeholder={"example.com\nblog.example.org, 80\nhttps://example.net/magazine, 50, 150, 250, finance"} spellCheck={false} />
        </label>
        {mySites.length > 0 && (
          <button type="button" className="btn mt-2 px-3 py-1.5 text-sm" onClick={() => setText((t) => [t.trim(), ...mySites].filter(Boolean).join("\n"))}>
            Fill in my {mySites.length} CrawlProof sites
          </button>
        )}
        <h3 className="mb-2 mt-4 text-sm font-semibold text-[var(--color-muted)]">Defaults for every line. Leave a price blank to not offer it.</h3>
        <PriceInputs value={defaults} onChange={setDefaults} placeholder="not offered" />
        <label className="mt-3 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={updateExisting} onChange={(e) => setUpdateExisting(e.target.checked)} />
          Update sites I have already listed
        </label>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button className="btn btn-primary" disabled={working || !preview?.rows.length} onClick={add}>
            {busy === "add" ? "Adding…" : preview?.rows.length ? `List ${preview.rows.length.toLocaleString("en-US")} site${preview.rows.length === 1 ? "" : "s"}` : "List sites"}
          </button>
          {preview && (
            <span className="text-sm text-[var(--color-muted)]">
              {preview.duplicates > 0 && `${preview.duplicates} duplicate${preview.duplicates === 1 ? "" : "s"} merged. `}
              {preview.errors.length > 0 && `${preview.errors.length} line${preview.errors.length === 1 ? "" : "s"} cannot be read; first, line ${preview.errors[0]!.line}: ${preview.errors[0]!.reason}`}
            </span>
          )}
        </div>
      </section>

      <div role="status" aria-live="polite">
        {notice && (
          <div className={`card mt-4 p-3 text-sm ${notice.ok ? "text-[var(--color-pass)]" : "text-[var(--color-fail)]"}`}>
            {notice.text}
            {!!notice.lines?.length && <ul className="mt-2 text-[var(--color-muted)]">{notice.lines.map((l) => <li key={l}>{l}</li>)}</ul>}
          </div>
        )}
      </div>

      <section className="card mt-6 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold">Prove the sites are yours</h2>
            <p className="text-sm text-[var(--color-muted)]">A site goes on sale once it is verified. The same value works for every site.</p>
          </div>
          <div className="flex gap-2">
            <button className="btn" aria-expanded={showProof} onClick={() => setShowProof(!showProof)}>{showProof ? "Hide" : "Show how"}</button>
            <button className="btn" disabled={working} onClick={() => verify({ all: true })}>{busy === "verify" ? "Checking…" : "Check now"}</button>
          </div>
        </div>
        {showProof && (
          <dl className="mt-4 grid gap-3 text-sm [&_code]:break-all">
            <div><dt className="font-semibold">DNS (easiest in bulk)</dt><dd>TXT record <code>_crawlproof</code> with the value <code>crawlproof-verify={token}</code></dd></div>
            <div><dt className="font-semibold">Or a file</dt><dd><code>/.well-known/crawlproof-verify.txt</code> containing <code>{token}</code></dd></div>
            <div><dt className="font-semibold">Or a homepage tag</dt><dd><code>{`<meta name="crawlproof-verify" content="${token}">`}</code></dd></div>
            <div><dt className="font-semibold">Or nothing at all</dt><dd>Sites running the CrawlProof stats tag from one of your projects verify by themselves.</dd></div>
          </dl>
        )}
      </section>

      <section className="mt-8">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 className="text-xl font-bold">{total.toLocaleString("en-US")} listing{total === 1 ? "" : "s"}{q || state ? " match" : ""}</h2>
          <a className="btn" href="/api/backlinks/v1/listings?format=csv">Export CSV</a>
        </div>
        <form className="mt-3 flex flex-wrap gap-2" action="/dashboard/backlinks">
          <input name="q" defaultValue={q} className="input max-w-xs" placeholder="Search URL or niche" aria-label="Search URL or niche" />
          <select name="state" defaultValue={state} className="input" style={{ width: "auto" }} aria-label="Status">
            <option value="">All</option>
            <option value="live">On sale</option>
            <option value="unverified">Not verified</option>
            <option value="unpriced">No price</option>
            <option value="paused">Paused</option>
          </select>
          <button className="btn">Filter</button>
        </form>

        {count > 0 && (
          <div className="card mt-4 p-4">
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <strong>{count.toLocaleString("en-US")} selected</strong>
              {!allMatching && pageAll && total > listings.length && (
                <button className="underline" onClick={() => setAllMatching(true)}>Select all {total.toLocaleString("en-US")}{q || state ? " that match" : ""}</button>
              )}
              <button className="underline" onClick={() => { setPicked(new Set()); setAllMatching(false); }}>Clear</button>
            </div>
            <p className="mb-2 mt-3 text-sm text-[var(--color-muted)]">Fill in only what should change. Type <code>off</code> in a price to stop offering it.</p>
            <PriceInputs value={bulk} onChange={setBulk} placeholder="keep" />
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <label className="text-sm">
                <span className="mb-1 block font-semibold">Raise or lower prices (%)</span>
                <input className="input" style={{ width: "10rem" }} type="number" min={-90} max={500} value={percent} onChange={(e) => setPercent(e.target.value)} placeholder="e.g. 10 or -15" />
              </label>
              <button className="btn btn-primary" disabled={working} onClick={() => {
                try {
                  void patch("apply", { set: toPatch(bulk), percent: percent || undefined });
                } catch (e) {
                  setNotice({ ok: false, text: msg(e) });
                }
              }}>{busy === "apply" ? "Applying…" : `Apply to ${count.toLocaleString("en-US")}`}</button>
              <button className="btn" disabled={working} onClick={() => patch("pause", { set: { status: "paused" } })}>Pause</button>
              <button className="btn" disabled={working} onClick={() => patch("resume", { set: { status: "active" } })}>Resume</button>
              <button className="btn" disabled={working} onClick={() => verify(selection)}>Check ownership</button>
              <button className="btn text-[var(--color-fail)]" disabled={working} onClick={remove}>Delete</button>
            </div>
          </div>
        )}

        {listings.length === 0 ? (
          <p className="card mt-4 p-6 text-[var(--color-muted)]">{q || state ? "No listings match that filter." : "No listings yet. Paste your first sites above."}</p>
        ) : (
          <div className="card mt-4 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-[var(--color-muted)]">
                <tr>
                  <th className="p-3">
                    <input type="checkbox" aria-label="Select every listing on this page" checked={pageAll || allMatching}
                      onChange={() => { setAllMatching(false); setPicked(pageAll ? new Set() : new Set(listings.map((l) => l.id))); }} />
                  </th>
                  <th className="p-3">Site</th>
                  <th className="p-3">Status</th>
                  {PRICE_KEYS.map((k) => <th key={k} className="whitespace-nowrap p-3" title={PRICE_HELP[k]}>{PRICE_LABEL[k]} ($)</th>)}
                  <th className="p-3">Link type</th>
                </tr>
              </thead>
              <tbody>
                {listings.map((l) => (
                  <tr key={l.id} className="border-t border-[var(--color-border)]">
                    <td className="p-3"><input type="checkbox" aria-label={`Select ${l.url}`} checked={allMatching || picked.has(l.id)} onChange={() => toggle(l.id)} /></td>
                    <td className="max-w-64 p-3">
                      <a href={l.url} target="_blank" rel="noreferrer nofollow" className="block truncate font-semibold hover:underline">{l.url.replace(/^https:\/\/|\/$/g, "")}</a>
                      <span className="text-xs text-[var(--color-muted)]">{[l.niche, `${l.turnaround_days} days`].filter(Boolean).join(" · ")}</span>
                    </td>
                    <td className="p-3">
                      {l.hidden ? <span className="badge badge-fail">Removed by CrawlProof</span>
                        : l.status === "paused" ? <span className="badge">Paused</span>
                        : !l.verified_at ? <span className="badge badge-warn" title={l.verify_error ?? "Not checked yet"}>Not verified</span>
                        : l.link_cents ?? l.post_cents ?? l.written_cents ? <span className="badge badge-pass">On sale</span>
                        : <span className="badge badge-warn">No price</span>}
                    </td>
                    {PRICE_KEYS.map((k) => (
                      <td key={k} className="p-2">
                        {/* Keyed on the saved value so a mass edit shows up in the box. */}
                        <input key={String(l[k])} className="input" style={{ width: "5.5rem", padding: "0.3rem 0.5rem", fontSize: "0.875rem" }} inputMode="decimal" aria-label={`${PRICE_LABEL[k]} price for ${l.domain}`}
                          defaultValue={l[k] === null ? "" : l[k]! / 100} onBlur={(e) => saveCell(l, k, e.target.value)}
                          onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
                      </td>
                    ))}
                    <td className="p-3">{l.rel}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
