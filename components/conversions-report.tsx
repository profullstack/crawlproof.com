import type { Cell, conversionsReport, MachineReport } from "@/lib/conversions/report";
import { machineRates } from "@/lib/conversions/report";
import { usd } from "@/packages/conversions/src/core";

type Report = Awaited<ReturnType<typeof conversionsReport>>;
const n = (m: Record<string, Cell>, k: string) => Number(m[k]?.n ?? 0);
const c = (m: Record<string, Cell>, k: string) => Number(m[k]?.cents ?? 0);
const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : "no data");

function Tiles({ items }: { items: [string, string, string?][] }) {
  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {items.map(([label, value, note]) => (
        <div key={label} className="card p-3">
          <dt className="text-xs text-[var(--color-muted)]">{label}</dt>
          <dd className="mt-1 text-xl font-semibold tabular-nums">{value}</dd>
          {note && <dd className="text-xs text-[var(--color-muted)]">{note}</dd>}
        </div>
      ))}
    </dl>
  );
}
function Table({ head, rows, empty }: { head: string[]; rows: (string | number)[][]; empty: string }) {
  if (!rows.length) return <p className="text-sm text-[var(--color-muted)]">{empty}</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead><tr>{head.map((h, i) => <th key={h} scope="col" className={`py-1 pr-3 font-medium ${i ? "text-right" : "text-left"}`}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => (
          <tr key={i} className="border-t border-[var(--color-border)]">
            {r.map((x, j) => <td key={j} className={`py-1 pr-3 tabular-nums ${j ? "text-right" : "text-left"}`}>{typeof x === "number" ? x.toLocaleString() : x}</td>)}
          </tr>))}
        </tbody>
      </table>
    </div>
  );
}

export function HumanReport({ r }: { r: Report }) {
  const t = r.totals, orders = n(t, "settled"), referred = n(t, "settled_referred");
  return (
    <section className="space-y-4">
      <h2 className="text-lg font-semibold">People, last {r.days} days</h2>
      <Tiles items={[
        ["Eligible active sessions", n(t, "eligible_session").toLocaleString(), "A person was there and an offer fitted"],
        ["Offers seen", n(t, "offer_view").toLocaleString(), "Half on screen for a second"],
        ["Offer clicks", n(t, "offer_click").toLocaleString(), `${pct(n(t, "offer_click"), n(t, "offer_view"))} of seen`],
        ["Dismissed", n(t, "dismiss").toLocaleString()],
        ["Checkouts started", n(t, "checkout_started").toLocaleString()],
        ["Payments failed", n(t, "payment_failed").toLocaleString()],
        ["Orders paid", orders.toLocaleString(), `${usd(c(t, "settled"))}, ${referred} referred, ${n(t, "first_buyer")} first-time`],
        ["Refunds", n(t, "refunded").toLocaleString(), `${usd(c(t, "refunded"))}; ${n(t, "fulfilled")} of ${orders} orders delivered`],
      ]} />
      <div className="card p-4">
        <h3 className="mb-2 font-semibold">By offer</h3>
        <Table head={["Offer", "Shown to", "Sessions", "Seen", "Clicks", "Orders", "Net sales"]} empty="No offer has had an eligible session yet."
          rows={r.arms.map((a) => [a.offer, a.variant === "control" ? "nobody (control)" : a.variant === "none" ? "nobody (observing)" : "visitors", n(a.m, "eligible_session"), n(a.m, "offer_view"), n(a.m, "offer_click"), n(a.m, "settled"), usd(c(a.m, "settled") - c(a.m, "refunded"))])} />
      </div>
      {r.experiments.map((e) => (
        <div key={e.id} className="card p-4">
          <h3 className="mb-2 font-semibold">Test: {e.id}</h3>
          <Table head={["Group", "Sessions", "Orders", "Net sales per 1,000"]} empty=""
            rows={([["Saw the offer", e.treatment], ["Did not (control)", e.control]] as const).map(([name, a]) => [name, a.sessions, a.orders, a.salesPer1000 === null ? "no data" : usd(Math.round(a.salesPer1000))])} />
          <p className="mt-2 text-sm text-[var(--color-muted)]">
            Result: {e.result.verdict}.
            {e.result.diff !== null && ` Order rate differs by ${(100 * e.result.diff).toFixed(2)} points (95% range ${(100 * e.result.low!).toFixed(2)} to ${(100 * e.result.high!).toFixed(2)}).`}
            {e.samplePerArm ? ` Planned size: ${e.samplePerArm.toLocaleString()} sessions in each group.` : " No sample size has been set, so no winner will be named."}
            {" "}Payment fees, delivery costs and reward costs are not recorded per group yet, so this is sales, not profit.
          </p>
        </div>
      ))}
    </section>
  );
}

export function MachineSales({ r, days, sandbox = false }: { r: MachineReport; days: number; sandbox?: boolean }) {
  const t = r.totals, rate = machineRates(t), by = new Map<string, Record<string, Cell>>();
  for (const x of r.rows) {
    const k = [x.host, x.actor || "unknown", x.sku || "any", x.network || "any"].join("|"), m = by.get(k) ?? {};
    m[x.metric] = { n: (m[x.metric]?.n ?? 0) + Number(x.n), cents: (m[x.metric]?.cents ?? 0) + Number(x.cents) };
    by.set(k, m);
  }
  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold">Machine sales, last {days} days{sandbox && " (sandbox)"}</h2>
        <p className="text-sm text-[var(--color-muted)]">What crawlers and agents bought through x402 gateways. Counted apart from people and in no test above.</p>
      </div>
      {!r.gateways.length ? <p className="text-sm text-[var(--color-muted)]">No gateway reports here yet.</p> : (
        <>
          <Tiles items={[
            ["Sales", n(t, "settled").toLocaleString(), n(t, "settled_unpriced") ? `${n(t, "settled_unpriced")} with no dollar value recorded` : undefined],
            ["Received", usd(c(t, "settled") - c(t, "refunded")), `${n(t, "refunded")} refunded; our fee ${usd(Number(r.fees_cents))}`],
            ["Passes issued", n(t, "pass_issued").toLocaleString(), `used ${n(t, "pass_use").toLocaleString()} times`],
            ["Free uses", n(t, "free_use").toLocaleString()],
            ["Quotes", n(t, "quote").toLocaleString(), rate.quoteToSale === null ? "no quotes yet" : `${(100 * rate.quoteToSale).toFixed(1)}% bought`],
            ["Proofs sent", n(t, "proof").toLocaleString(), `${n(t, "verified")} verified, ${n(t, "failed")} refused`],
            ["Payment service trouble", (n(t, "unavailable") + n(t, "pending")).toLocaleString(), "Buyers told to retry, not to pay again"],
            ["Net per 1,000 requests", rate.netPer1000 === null ? "no data" : usd(Math.round(rate.netPer1000)), `${n(t, "eligible").toLocaleString()} eligible requests`],
          ]} />
          <div className="card p-4">
            <Table head={["Site", "Who", "What", "Network", "Quotes", "Sales", "Received"]} empty="Nothing yet."
              rows={[...by].filter(([, m]) => m.settled || m.quote).map(([k, m]) => { const [h, a, s, net] = k.split("|"); return [h, a, s, net, n(m, "quote"), n(m, "settled"), usd(c(m, "settled") - c(m, "refunded"))]; })} />
          </div>
          <p className="text-sm text-[var(--color-muted)]">{r.gateways.map((g) => `${g.id} (${[g.runtime, g.version].filter(Boolean).join(" ") || "version unknown"}), last heard ${g.last_seen_at ? g.last_seen_at.slice(0, 16).replace("T", " ") + " UTC" : "never"}`).join(" · ")}</p>
        </>
      )}
    </section>
  );
}
