"use client";

import { useState, useTransition } from "react";
import { review, setHostMode, setPaused, setProgram } from "@/app/actions/conversions";

type Result = { ok: true } | { ok: false; error: string };
function useAction() {
  const [note, setNote] = useState("");
  const [busy, start] = useTransition();
  return { busy, run: (f: () => Promise<Result>) => start(async () => { const r = await f(); setNote(r.ok ? "Done." : r.error); }), note: <span role="status" aria-live="polite" className="text-sm">{note}</span> };
}
const field = (e: HTMLFormElement, k: string) => String(new FormData(e).get(k) ?? "");
const Reason = () => <input name="reason" required minLength={3} maxLength={300} placeholder="Why" aria-label="Why" className="input" />;

export function PauseForm({ fixed, label }: { fixed?: { scope: string; key: string }; label?: string }) {
  const { busy, run, note } = useAction();
  return (
    <form className="flex flex-wrap items-center gap-2 text-sm" onSubmit={(e) => {
      e.preventDefault(); const f = e.currentTarget, scope = (fixed?.scope ?? field(f, "scope")) as "global";
      run(() => setPaused({ scope, key: fixed?.key ?? (field(f, "key") || "*"), paused: !fixed, reason: field(f, "reason") }));
    }}>
      {fixed ? <span>{label}</span> : (
        <>
          <select name="scope" aria-label="What to pause" className="input">{[["global", "Everything"], ["host", "One site"], ["offer", "One offer"], ["program", "One program"], ["partner", "One partner"], ["rail", "One payout method"]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          <input name="key" placeholder="Name (blank for everything)" aria-label="Name" className="input" />
        </>
      )}
      <Reason /><button className="btn" disabled={busy}>{fixed ? "Resume" : "Pause"}</button>{note}
    </form>
  );
}
export function HostForm({ hosts }: { hosts: { host: string; mode: string }[] }) {
  const { busy, run, note } = useAction();
  return (
    <form className="flex flex-wrap items-center gap-2 text-sm" onSubmit={(e) => { e.preventDefault(); const f = e.currentTarget; run(() => setHostMode({ host: field(f, "host"), mode: field(f, "mode") as "observe", reason: field(f, "reason") })); }}>
      <select name="host" aria-label="Site" className="input">{hosts.map((h) => <option key={h.host} value={h.host}>{h.host} ({h.mode})</option>)}</select>
      <select name="mode" aria-label="Mode" className="input">{["observe", "pilot", "expand", "off"].map((m) => <option key={m}>{m}</option>)}</select>
      <Reason /><button className="btn" disabled={busy}>Set mode</button>{note}
    </form>
  );
}
type Program = { id: string; name: string; status: string; terms: string; reward_cents: number; budget_cents: number; daily_cents: number; monthly_cents: number; per_referrer_cents: number };
export function ProgramForm({ p, used }: { p: Program; used: number }) {
  const { busy, run, note } = useAction();
  const caps = [["budget_cents", "Total"], ["monthly_cents", "Per month"], ["daily_cents", "Per day"], ["per_referrer_cents", "Per person"]] as const;
  return (
    <form className="space-y-2 text-sm" onSubmit={(e) => {
      e.preventDefault(); const f = e.currentTarget, c = (k: string) => Math.round(Number(field(f, k)) * 100);
      run(() => setProgram({ id: p.id, status: field(f, "status") as "draft", budget_cents: c("budget_cents"), daily_cents: c("daily_cents"), monthly_cents: c("monthly_cents"), per_referrer_cents: c("per_referrer_cents"), reason: field(f, "reason") }));
    }}>
      <p><b>{p.name}</b> ({p.id}). ${(p.reward_cents / 100).toFixed(2)} a reward. ${(used / 100).toFixed(2)} reserved or given so far.</p>
      <p className="text-[var(--color-muted)]">{p.terms}</p>
      <div className="flex flex-wrap items-end gap-2">
        {caps.map(([k, l]) => <label key={k}>{l}, $<input name={k} type="number" min={0} step={5} defaultValue={p[k] / 100} className="input block w-24" /></label>)}
        <label>Status<select name="status" defaultValue={p.status} className="input block">{["draft", "active", "paused", "ended"].map((x) => <option key={x}>{x}</option>)}</select></label>
        <Reason /><button className="btn" disabled={busy}>Save</button>{note}
      </div>
    </form>
  );
}
export function ReviewForm({ kind, id, text }: { kind: "reward" | "cashback"; id: string; text: string }) {
  const { busy, run, note } = useAction();
  return (
    <form className="flex flex-wrap items-center gap-2 text-sm" onSubmit={(e) => {
      e.preventDefault(); const f = e.currentTarget, yes = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "yes";
      run(() => review({ kind, id, approve: yes, reason: field(f, "reason") }));
    }}>
      <span>{text}</span><Reason /><button className="btn" value="yes" disabled={busy}>Approve</button><button className="btn" value="no" disabled={busy}>Refuse</button>{note}
    </form>
  );
}
