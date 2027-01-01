import { notFound } from "next/navigation";
import { requireProjectAccess } from "@/lib/lx/currentSite";
import { serviceClient } from "@/lib/supabase/service";
import { conversionsReport, machineReport } from "@/lib/conversions/report";
import { decide, hostVerdict, snapshot, type Snapshot } from "@/lib/conversions/config";
import { HumanReport, MachineSales } from "@/components/conversions-report";
import { StatsUnavailable } from "@/components/stats-unavailable";
import { usd } from "@/packages/conversions/src/core";
import { StatsSubnav } from "../stats-subnav";
import { ConversionsToggle } from "../conversions-toggle";

const MODE: Record<string, string> = {
  off: "Off for this site", observe: "Observing: counts who would fit an offer, shows nothing",
  pilot: "Pilot: shown to part of the visitors", expand: "Live",
};
const REASON: Record<string, string> = {
  observe: "Nobody sees it yet: this site is only observing", program_not_funded: "The referral program has no budget", partner_not_approved: "No approved partner",
  offer_paused: "Paused", daily_cap: "Shown enough today", entity_missing: "Needs the listing it is about, which the page supplies", slot_missing: "Needs its place on the page",
  tracker_off: "The stats tracker is off", turned_off: "Turned off here", host_not_enrolled: "This site has no offers set up. Nothing is shown on it",
  sensitive_host: "No offers run on this site", host_paused: "Paused for this site", paused: "Paused everywhere", host_off: "Off for this site",
};
const say = (r: string | null) => (r ? REASON[r] ?? r.replaceAll("_", " ") : "Would be shown");

/** Every rule this host has, run now, without counting anything. */
function dryRun(s: Snapshot, host: Snapshot["hosts"][number]) {
  return host.routes.flatMap((route) =>
    s.offers.filter((o) => o.hosts.includes(host.host) && o.routes.includes(route.key)).map((o) => {
      const d = decide({ ...s, offers: [o], experiments: [] }, host, { route: route.key, slot: o.slot, entity: "example", visitor: "preview", dismissed: [] });
      return { route, o, why: d.offer ? d.reason : d.skipped[0]?.reason ?? d.reason };
    }));
}

export default async function ConversionsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const access = await requireProjectAccess(id, { allowViewer: true });
  if (!access.ok) notFound();
  const db = serviceClient();
  const { data: p } = await db.from("projects").select("id, name, url, tracker_enabled, conversions_enabled, conversions_last_load_at").eq("id", id).maybeSingle();
  if (!p) notFound();
  const enabled = p.conversions_enabled !== false;
  const s = await snapshot();
  const hosts = s.hosts.filter((h) => h.project_id === id);
  const fallback = (() => { try { return new URL(p.url as string).hostname; } catch { return null; } })();
  const [people, machines] = await Promise.all([conversionsReport(id, 30).catch(() => null), machineReport(id, 30).catch(() => null)]);

  return (
    <div className="space-y-6">
      <StatsSubnav projectId={id} />
      <section className="card p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="max-w-2xl">
            <h1 className="text-lg font-semibold">Conversions</h1>
            <p className="text-sm text-[var(--color-muted)]">
              Offers a visitor one next step after they finish something, through the stats tag you already have.
              {enabled ? " On." : " Off. Nothing is shown or counted."}
              {!p.tracker_enabled && " Turn the stats tracker on first: this loads through it."}
            </p>
            <p className="mt-1 text-sm text-[var(--color-muted)]">
              Last loaded on your site: {p.conversions_last_load_at ? `${String(p.conversions_last_load_at).slice(0, 16).replace("T", " ")} UTC` : "not yet"}.
              To keep it off one page, add <code>data-conversions=&quot;off&quot;</code> to the tag.
            </p>
          </div>
          {!access.isViewer && <ConversionsToggle projectId={id} initialEnabled={enabled} />}
        </div>
      </section>

      <section className="card p-4 space-y-3">
        <h2 className="text-lg font-semibold">What would show right now</h2>
        {!hosts.length && <p className="text-sm text-[var(--color-muted)]">{say("host_not_enrolled")}.</p>}
        {hosts.map((h) => {
          const v = hostVerdict(s, id, h.host, p), rules = dryRun(s, h);
          return (
            <div key={h.host} className="space-y-2">
              <p className="text-sm"><b>{h.host}</b>: {v.ok ? MODE[h.mode] : say(v.reason)}.</p>
              {!rules.length && <p className="text-sm text-[var(--color-muted)]">No offer is set up for its pages.</p>}
              {rules.map(({ route, o, why }) => (
                <div key={route.key + o.id} className="rounded-lg border border-[var(--color-border)] p-3 text-sm">
                  <p className="text-xs text-[var(--color-muted)]">On {route.pattern} · {say(why)}</p>
                  <p className="mt-1 font-semibold">{o.title}</p>
                  <p>{o.body}</p>
                  <p className="mt-1 text-xs text-[var(--color-muted)]">Button: {o.cta}{o.price_cents ? ` · ${usd(o.price_cents)}` : ""}{o.terms ? ` · ${o.terms}` : ""}</p>
                </div>
              ))}
            </div>
          );
        })}
        {!hosts.length && fallback && <p className="text-xs text-[var(--color-muted)]">Checked for {fallback}.</p>}
      </section>

      {people ? <HumanReport r={people} /> : <StatsUnavailable what="conversion counts" />}
      {machines ? <MachineSales r={machines} days={30} /> : <StatsUnavailable what="machine sales" />}
    </div>
  );
}
