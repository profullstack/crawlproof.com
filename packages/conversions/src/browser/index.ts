// The offer card CrawlProof Stats loads (only when a page has an eligible route).
//
// Hard rules, same as stats.js: no dependencies, text set with textContent, and any
// failure leaves the host page as it was. The card sits in a slot the page put
// there, or in the normal flow at the end of the page. It never covers anything,
// never takes focus and is never shown because someone is leaving.

type Offer = { id: string; title: string; body: string; cta: string; terms: string | null; url: string; sponsored: boolean; lang?: string };
type Decision = { v: number; decision: string | null; variant: string; show: boolean; offer: Offer | null };
type Ctx = { site: string; origin: string; session: () => string; visitor: () => string; route: string | null; consent: () => boolean; open?: () => void; close?: () => void };

const w = window as any;
const C: Ctx | undefined = w.__crawlproofConversions;
const KEY = "crawlproof.offers";
const WEEK = 7 * 86400_000;
type Store = { off?: Record<string, number>; seen?: string };
let memory: Store = {};
const load = (): Store => { try { return JSON.parse(localStorage.getItem(KEY) || "null") || memory; } catch { return memory; } };
const save = (s: Store) => { memory = s; try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* in memory only */ } };

let undo: (() => void)[] = [];
let run = 0;

function close() {
  run++;
  for (const f of undo.splice(0)) try { f(); } catch { /* already gone */ }
  if (w.__crawlproofPrompt === "offer") w.__crawlproofPrompt = null;
}

const STYLE = `:host{all:initial;display:block;contain:content;margin:16px 0}
.c{box-sizing:border-box;max-width:640px;margin:0 auto;padding:16px;border:1px solid #cbd5e1;border-radius:12px;background:#fff;color:#0f172a;font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;text-align:start}
.t{margin:0 0 4px;font-size:16px;font-weight:650}.b{margin:0}.s{margin:0 0 4px;font-size:12px;color:#475569}.f{margin:10px 0 0;font-size:12px;color:#475569}
.r{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
.p,.d{box-sizing:border-box;min-height:44px;padding:10px 16px;border-radius:8px;font:inherit;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;text-decoration:none}
.p{background:#1d4ed8;color:#fff;border:1px solid #1d4ed8}.d{background:transparent;color:inherit;border:1px solid #94a3b8}
.p:focus-visible,.d:focus-visible{outline:3px solid #f59e0b;outline-offset:2px}
@media (prefers-color-scheme:dark){.c{background:#0f172a;color:#f1f5f9;border-color:#475569}.s,.f{color:#cbd5e1}.p{background:#93c5fd;color:#0f172a;border-color:#93c5fd}}
@media (forced-colors:active){.c,.p,.d{border:1px solid}}`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function post(path: string, body: unknown, ms = 4000): Promise<any> {
  const a = typeof AbortController === "function" ? new AbortController() : null;
  const t = setTimeout(() => a?.abort(), ms);
  return fetch(C!.origin + "/api/tracker/v1/conversions/" + path, {
    method: "POST", credentials: "omit", mode: "cors", keepalive: true, signal: a?.signal,
    headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }).then((r) => (r.ok && r.status !== 204 ? r.json() : null)).finally(() => clearTimeout(t));
}

const uuid = () => (crypto as any).randomUUID?.() ?? "e" + Math.random().toString(36).slice(2) + Date.now().toString(36);

async function open() {
  const mine = ++run;
  const route = C!.route;
  if (!route || !C!.consent()) return;
  const slotEl = document.querySelector<HTMLElement>("[data-cp-slot]");
  const s = load(), session = C!.session();
  // One offer a session. Someone already being asked something else is left alone.
  if (s.seen === session || w.__crawlproofPrompt) return;
  w.__crawlproofPrompt = "offer";
  const d: Decision | null = await post("decision", {
    site: C!.site, route, session, visitor: C!.visitor(),
    slot: slotEl?.dataset.cpSlot ?? null, entity: slotEl?.dataset.cpEntity ?? null,
    dismissed: Object.entries(s.off ?? {}).filter(([, at]) => Date.now() - at < WEEK).map(([id]) => id).slice(0, 20),
  }).catch(() => null);
  if (mine !== run) return;
  if (d?.decision && slotEl) {
    // Both arms: the host's own checkout sends this along, so a sale with no
    // click still counts for the right side of the test.
    slotEl.dataset.cpDecision = d.decision;
    undo.push(() => { delete slotEl.dataset.cpDecision; });
  }
  if (!d || d.v !== 1 || !d.show || !d.offer || !d.decision) { w.__crawlproofPrompt = null; return; }
  let url: URL;
  try { url = new URL(d.offer.url); } catch { w.__crawlproofPrompt = null; return; }
  if (url.protocol !== "https:") { w.__crawlproofPrompt = null; return; }
  url.searchParams.set("cp_d", d.decision);
  render(d.offer, d.decision, url.href, slotEl, session);
}

function render(o: Offer, decision: string, href: string, slot: HTMLElement | null, session: string) {
  const send = (type: string) => { post("events", { site: C!.site, events: [{ id: uuid(), decision, type }] }).catch(() => {}); };
  const host = document.createElement("div");
  host.setAttribute("data-crawlproof-offer", "");
  const root = host.attachShadow({ mode: "open" });
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(STYLE);
    root.adoptedStyleSheets = [sheet];
  } catch {
    const st = document.createElement("style"); st.textContent = STYLE; root.appendChild(st);
  }
  const card = el("section", "c");
  card.setAttribute("aria-label", o.title);
  card.dir = "auto";
  if (o.lang) card.lang = o.lang;
  if (o.sponsored) card.appendChild(el("p", "s", "Sponsored"));
  card.appendChild(el("p", "t", o.title));
  card.appendChild(el("p", "b", o.body));
  const row = el("div", "r");
  const go = el("a", "p", o.cta); go.href = href; go.rel = o.sponsored ? "sponsored noopener" : "noopener";
  const no = el("button", "d", "Not now"); no.type = "button";
  row.append(go, no); card.appendChild(row);
  if (o.terms) card.appendChild(el("p", "f", o.terms));
  root.appendChild(card);

  const dismiss = () => {
    const s = load();
    save({ ...s, off: { ...(s.off ?? {}), [o.id]: Date.now() }, seen: session });
    send("dismiss");
    close();
  };
  go.addEventListener("click", () => send("offer_click"));
  no.addEventListener("click", dismiss);
  card.addEventListener("keydown", (e) => { if (e.key === "Escape") dismiss(); });

  // Seen means at least half of it was on screen for a full second.
  let timer = 0;
  const watch = new IntersectionObserver((list) => {
    const on = list[list.length - 1].intersectionRatio >= 0.5;
    if (on && !timer) timer = window.setTimeout(() => { watch.disconnect(); save({ ...load(), seen: session }); send("offer_view"); }, 1000);
    if (!on && timer) { clearTimeout(timer); timer = 0; }
  }, { threshold: [0, 0.5] });
  undo.push(() => { watch.disconnect(); clearTimeout(timer); host.remove(); });

  const put = () => { (slot ?? document.body).appendChild(host); watch.observe(host); };
  // Never push down what someone is reading: a slot above the screen waits until
  // it is scrolled back to.
  if (slot && slot.getBoundingClientRect().bottom < 0) {
    const near = new IntersectionObserver((l) => { if (l.some((x) => x.isIntersecting)) { near.disconnect(); put(); } });
    near.observe(slot);
    undo.push(() => near.disconnect());
  } else put();
}

if (C && !C.open) {
  C.open = () => { open().catch(() => { if (w.__crawlproofPrompt === "offer") w.__crawlproofPrompt = null; }); };
  C.close = close;
  C.open();
}
