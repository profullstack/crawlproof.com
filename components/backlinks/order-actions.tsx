"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { OrderView as BaseOrder } from "@/lib/backlinks/orders";

type OrderView = BaseOrder & { can_publish?: boolean };
import { api, msg } from "./api";

type Ask = { action: string; label: string; field?: "placed_url" | "reason" | "article"; prompt?: string; primary?: boolean; optional?: boolean };

function choices(o: OrderView, now: number): Ask[] {
  if (o.role === "seller") {
    if (o.status === "paid") return [
      ...(o.can_publish ? [{ action: "publish", label: "Publish on my blog", field: "article", prompt: "The article: title on the first line, then the text (Markdown). Your buyer's link is added if it is missing.", primary: true } as Ask] : []),
      { action: "deliver", label: "Submit live page", field: "placed_url", prompt: "URL of the page with the link", primary: !o.can_publish },
      { action: "decline", label: "Decline and refund", field: "reason", prompt: "Reason (optional)", optional: true },
    ];
    if (o.status === "delivered" && o.check_error) return [{ action: "deliver", label: "Check again", field: "placed_url", prompt: "URL of the page with the link", primary: true }];
  }
  if (o.role === "buyer") {
    if (o.status === "paid" && o.due_at && Date.parse(o.due_at) < now) return [{ action: "cancel", label: "Cancel and refund" }];
    if (o.status === "delivered") return [{ action: "approve", label: "Approve and pay now" }, { action: "dispute", label: "Report a problem", field: "reason", prompt: "What is wrong?" }];
    if (o.status === "disputed") return [{ action: "approve", label: "Fixed: approve and pay" }];
  }
  if (o.role === "admin") return [
    { action: "admin_release", label: "Pay the seller", field: "reason", prompt: "Reason", optional: true },
    { action: "admin_refund", label: "Refund the buyer", field: "reason", prompt: "Reason", optional: true },
  ];
  return [];
}

export function OrderActions({ order, now }: { order: OrderView; now: number }) {
  const router = useRouter();
  const [ask, setAsk] = useState<Ask | null>(null);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const list = choices(order, now);
  if (!list.length) return null;

  async function send(a: Ask) {
    setBusy(true);
    setError("");
    try {
      await api("POST", `orders/${order.id}`, { action: a.action, ...(a.field && value ? { [a.field]: value } : {}) });
      setAsk(null);
      router.refresh();
    } catch (e) {
      setError(msg(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-3">
      {ask ? (
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void send(ask); }}>
          <label className="grow text-sm"><span className="mb-1 block font-semibold">{ask.prompt}</span>
            {ask.field === "article" ? <textarea className="input" autoFocus rows={14} required maxLength={60000} value={value} onChange={(e) => setValue(e.target.value)} /> :
            <input className="input" autoFocus type={ask.field === "placed_url" ? "url" : "text"} required={!ask.optional} maxLength={500} value={value} onChange={(e) => setValue(e.target.value)} />}</label>
          <button className="btn btn-primary" disabled={busy}>{busy ? "Checking…" : ask.label}</button>
          <button type="button" className="btn" onClick={() => setAsk(null)}>Back</button>
        </form>
      ) : (
        <div className="flex flex-wrap gap-2">
          {list.map((a) => (
            <button key={a.action} className={`btn px-3 py-1.5 text-sm ${a.primary ? "btn-primary" : ""}`} disabled={busy}
              onClick={() => {
                setError("");
                if (a.field) { setValue(a.field === "placed_url" ? order.placed_url ?? "" : a.field === "article" ? order.brief ?? "" : ""); setAsk(a); }
                else if (confirm(`${a.label}?`)) void send(a);
              }}>{a.label}</button>
          ))}
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-sm text-[var(--color-fail)]">{error}</p>}
    </div>
  );
}

export function WithdrawButton({ disabled }: { disabled: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <div>
      <button className="btn btn-primary" disabled={disabled || busy} onClick={async () => {
        if (!confirm("Withdraw your whole balance to your CoinPay wallet?")) return;
        setBusy(true);
        try {
          const r = await api<{ status: string }>("POST", "wallet");
          setNote({ ok: true, text: r.status === "requested" ? "Withdrawal queued. We are confirming it with CoinPay." : "Withdrawal sent." });
          router.refresh();
        } catch (e) {
          setNote({ ok: false, text: msg(e) });
        } finally {
          setBusy(false);
        }
      }}>{busy ? "Withdrawing…" : "Withdraw"}</button>
      {note && <p role="status" className={`mt-2 text-sm ${note.ok ? "text-[var(--color-pass)]" : "text-[var(--color-fail)]"}`}>{note.text}</p>}
    </div>
  );
}
