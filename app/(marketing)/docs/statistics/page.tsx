import Link from "next/link";

export const metadata = {
  title: "Statistics",
  description:
    "Install CrawlProof's cookieless statistics tracker and track pageviews, sources, clicks, forms, scrolls, routes, and custom events.",
  alternates: { canonical: "/docs/statistics" },
};

export default function StatisticsDocsPage() {
  return (
    <main className="mx-auto max-w-3xl px-4 py-16 sm:px-6">
      <p className="text-sm">
        <Link href="/docs" className="text-[var(--color-muted)] hover:underline">
          ← Docs
        </Link>
      </p>
      <h1 className="mt-2 text-4xl font-extrabold">Statistics</h1>
      <p className="mt-3 text-[var(--color-muted)]">
        CrawlProof statistics is a cookieless tracker for pageviews,
        AI referrals, AI crawler visits, routes, clicks, forms, scrolls,
        downloads, outbound links, and custom events. It works with plain
        HTML, React, Next.js, Vue, Nuxt, Svelte, SvelteKit, Astro, Remix,
        Shopify themes, Webflow embeds, and anything else that can load a
        browser script.
      </p>

      <section className="mt-10 space-y-3">
        <h2 className="text-2xl font-bold">Install</h2>
        <p className="text-sm leading-relaxed">
          Enable the tracker from your project Stats tab, then install the
          script on every page you want tracked. The project id in{" "}
          <code className="font-mono">data-site</code> is the only required
          identifier.
        </p>
        <pre className="overflow-x-auto rounded border border-[var(--color-border)] bg-[#0b0d10] p-3 font-mono text-xs leading-relaxed">{`<script
  data-site="<your-project-id>"
  src="https://crawlproof.com/stats.js"
  async
></script>`}</pre>
        <p className="text-sm leading-relaxed">
          Put the tag in your app shell, layout, root template, or site-wide
          footer. Do not add API keys, auth tokens, cookies, or user ids.
        </p>
        <p className="text-sm leading-relaxed">
          If your site uses a strict Content Security Policy, allow{" "}
          <code className="font-mono">https://crawlproof.com</code> in{" "}
          <code className="font-mono">script-src</code> and{" "}
          <code className="font-mono">connect-src</code>. The GitHub
          auto-installer patches common CSP files such as{" "}
          <code className="font-mono">next.config.*</code>,{" "}
          <code className="font-mono">vercel.json</code>,{" "}
          <code className="font-mono">netlify.toml</code>, and{" "}
          <code className="font-mono">_headers</code> when it opens the PR.
        </p>
      </section>

      <section className="mt-10 space-y-3">
        <h2 className="text-2xl font-bold">Framework installs</h2>
        <pre className="overflow-x-auto rounded border border-[var(--color-border)] bg-[#0b0d10] p-3 font-mono text-xs leading-relaxed">{`// Next.js / React
import Script from "next/script";

export default function Layout({ children }) {
  return (
    <>
      {children}
      <Script
        data-site="<your-project-id>"
        src="https://crawlproof.com/stats.js"
        strategy="afterInteractive"
      />
    </>
  );
}`}</pre>
        <pre className="overflow-x-auto rounded border border-[var(--color-border)] bg-[#0b0d10] p-3 font-mono text-xs leading-relaxed">{`<!-- Vue, Nuxt, Svelte, SvelteKit, Astro, Webflow, plain HTML -->
<script
  data-site="<your-project-id>"
  src="https://crawlproof.com/stats.js"
  async
></script>`}</pre>
      </section>

      <section className="mt-10 space-y-3">
        <h2 className="text-2xl font-bold">Automatic tracking</h2>
        <p className="text-sm leading-relaxed">
          The tracker is plain browser JavaScript. It automatically sends
          anonymous HTTP requests for:
        </p>
        <ul className="list-disc pl-5 text-sm leading-relaxed">
          <li>Initial pageviews.</li>
          <li>
            SPA route changes via{" "}
            <code className="font-mono">history.pushState</code>,{" "}
            <code className="font-mono">history.replaceState</code>, and{" "}
            <code className="font-mono">popstate</code>.
          </li>
          <li>Internal clicks, outbound clicks, and download clicks.</li>
          <li>Button clicks and elements marked with tracking attributes.</li>
          <li>Form submits.</li>
          <li>Scroll milestones at 25%, 50%, 75%, and 100%.</li>
          <li>
            One <code className="font-mono">engaged</code> event per page
            view once a person shows they are there (a real click, tap, key
            press or wheel scroll, or 10 seconds with the page visible and
            focused). Never sent when{" "}
            <code className="font-mono">navigator.webdriver</code> is set. It
            powers the Active users figure.
          </li>
        </ul>
        <p className="text-sm leading-relaxed">
          Each request includes the project id, event name, current URL,
          current page&apos;s <code className="font-mono">document.referrer</code>,
          viewport, language, timezone, anonymous tab-scoped visitor/session
          ids, and a small target label when available. The server reads{" "}
          <code className="font-mono">User-Agent</code> and{" "}
          <code className="font-mono">Referer</code> from the HTTP request.
        </p>
      </section>

      <section className="mt-10 space-y-3">
        <h2 className="text-2xl font-bold">Custom events</h2>
        <p className="text-sm leading-relaxed">
          Use the global API after the script loads. This works from React,
          Vue, Svelte, or any browser code.
        </p>
        <pre className="overflow-x-auto rounded border border-[var(--color-border)] bg-[#0b0d10] p-3 font-mono text-xs leading-relaxed">{`window.crawlproof?.track("signup");
window.crawlproof?.track("checkout_started", "pricing_button");
window.crawlproof?.track("purchase", "pro_plan");`}</pre>
        <p className="text-sm leading-relaxed">
          You can also mark elements declaratively:
        </p>
        <pre className="overflow-x-auto rounded border border-[var(--color-border)] bg-[#0b0d10] p-3 font-mono text-xs leading-relaxed">{`<button data-cp-track="signup_clicked" data-cp-label="hero_cta">
  Start free
</button>

<a data-cp-track="docs_opened" href="/docs">
  Read docs
</a>`}</pre>
      </section>

      <section id="declared-actors" className="mt-10 space-y-3">
        <h2 className="text-2xl font-bold">Declared actors (opt-in)</h2>
        <p className="text-sm leading-relaxed">
          Nothing on the wire separates a person from an agent driving a real
          browser, so visitors may say who they are. A CrawlProof account
          registers actors (an email and a kind: human or agent) and mints a{" "}
          <code className="font-mono">cpa_</code> token for each browser or
          agent. The token is the credential; an email alone claims nothing.
        </p>
        <pre className="overflow-x-auto rounded border border-[var(--color-border)] bg-[#0b0d10] p-3 font-mono text-xs leading-relaxed">{`# an agent: send the header on every request
Crawlproof-Actor: cpa_…

# a person: open each site once (stored for that site, removed from the URL)
https://example.com/?crp_actor=cpa_…

# or from page code
window.crawlproof?.("actor", "cpa_…");   // null forgets it`}</pre>
        <p className="text-sm leading-relaxed">
          For an agent&apos;s browser, generate an extension instead of changing
          its code. It sends the token on{" "}
          <code className="font-mono">/api/track</code> requests and nothing
          else, so the sites the agent visits never see it (a blanket extra
          header on every request would hand them the token):
        </p>
        <pre className="overflow-x-auto rounded border border-[var(--color-border)] bg-[#0b0d10] p-3 font-mono text-xs leading-relaxed">{`crawlproof actors extension mybot@example.com --out=./crawlproof-declare

chromium --load-extension=./crawlproof-declare --disable-extensions-except=./crawlproof-declare
# chrome-devtools-mcp: --chromeArg=--load-extension=<dir> --chromeArg=--disable-extensions-except=<dir>
# Playwright: launchPersistentContext(profile, { args: [the same two flags] })`}</pre>
        <p className="text-sm leading-relaxed">
          Use Chromium or Chrome for Testing: branded Google Chrome 137 and
          later ignores <code className="font-mono">--load-extension</code>.
        </p>
        <p className="text-sm leading-relaxed">
          It is self-reported, so the rule is one-way: a declared agent is
          believed and counted as a bot; a declared human is recorded but never
          overrides bot detection, and a mismatch is counted as a contradiction
          against that actor. Names are visible only to the actor&apos;s owner
          unless made public; other site owners see per-kind counts. Manage
          actors under Settings → Declared actors, or with{" "}
          <code className="font-mono">crawlproof actors</code>.
        </p>
      </section>

      <section id="careers" className="mt-10 space-y-3">
        <h2 className="text-2xl font-bold">Careers widget</h2>
        <p className="text-sm leading-relaxed">
          An optional module of the same snippet. Turn it on under{" "}
          <span className="font-mono">Stats → Careers</span>, add your roles, and
          the tracker paints a job board with an inline application form —{" "}
          name, email, and one portfolio / LinkedIn / GitHub link. No second
          script tag.
        </p>
        <p className="text-sm leading-relaxed">
          On any page at <span className="font-mono">/careers</span> it mounts
          automatically. To place it precisely, drop a container anywhere:
        </p>
        <pre className="overflow-x-auto rounded border border-[var(--color-border)] bg-[#0b0d10] p-3 font-mono text-xs leading-relaxed">{`<div data-cp-careers></div>`}</pre>
        <p className="text-sm leading-relaxed">
          Using a different path, or want it off on a site that has the tracker?
        </p>
        <pre className="overflow-x-auto rounded border border-[var(--color-border)] bg-[#0b0d10] p-3 font-mono text-xs leading-relaxed">{`<script data-site="<project_id>" data-careers-path="/jobs" src="https://crawlproof.com/stats.js" async></script>
<script data-site="<project_id>" data-careers="off" src="https://crawlproof.com/stats.js" async></script>`}</pre>
        <p className="text-sm leading-relaxed">
          Publishing a role costs 1 credit, charged once when it first goes
          live. Closing a posting and re-opening it later is free, and the
          widget itself costs nothing to switch on.
        </p>
        <p className="text-sm leading-relaxed">
          A client-rendered job board is invisible to crawlers, so the widget
          also writes <span className="font-mono">JobPosting</span> schema into
          your page, and every open role gets a server-rendered canonical page on
          crawlproof.com. Google for Jobs and answer engines get real HTML to
          read either way. Pages you don&apos;t enable it on pay nothing — the
          module is only fetched when the page looks like a careers page.
        </p>
      </section>

      <section id="webmcp" className="mt-10 space-y-3">
        <h2 className="text-2xl font-bold">WebMCP plugin (optional)</h2>
        <p className="text-sm leading-relaxed">
          WebMCP lets the AI agent in a visitor&apos;s browser use your site
          through tools instead of screenshots and clicks. Add{" "}
          <code className="font-mono">data-webmcp</code> to the tag and stats.js
          loads{" "}
          <a className="underline" href="https://github.com/profullstack/webmcp">
            @profullstack/webmcp
          </a>
          : <span className="font-mono">site_info</span> (with your llms.txt),{" "}
          <span className="font-mono">open_page</span>, a{" "}
          <span className="font-mono">search_site</span> tool when you give it a
          search URL, every form marked with{" "}
          <span className="font-mono">toolname</span>, and every tool of your own
          MCP server, called with the visitor&apos;s session.
        </p>
        <pre className="overflow-x-auto rounded border border-[var(--color-border)] bg-[#0b0d10] p-3 font-mono text-xs leading-relaxed">{`<script data-site="<project_id>" src="https://crawlproof.com/stats.js" async
  data-webmcp
  data-webmcp-mcp="/mcp"
  data-webmcp-search="/search?q={query}"
  data-webmcp-pages='{"pricing":"/pricing","docs":"/docs"}'></script>`}</pre>
        <p className="text-sm leading-relaxed">
          Other keys: <span className="font-mono">data-webmcp-search-api</span>{" "}
          (a JSON search endpoint),{" "}
          <span className="font-mono">data-webmcp-mcp-exclude</span> (comma
          list of tools to hide), <span className="font-mono">data-webmcp-mcp-prefix</span>,{" "}
          <span className="font-mono">data-webmcp-name</span>,{" "}
          <span className="font-mono">data-webmcp-forms=&quot;false&quot;</span>.
          The module is only fetched in browsers that ship WebMCP, so it costs
          other visitors nothing.
        </p>
        <p className="text-sm leading-relaxed">
          No attribute? Switch it on per project under{" "}
          <span className="font-mono">Stats → WebMCP plugin</span> instead and
          the snippet you already installed picks it up.{" "}
          <span className="font-mono">data-webmcp=&quot;off&quot;</span> on the
          tag always wins. It never loads twice: not when the page includes
          stats.js twice, and not when the page already carries its own copy of
          the embed.
        </p>
        <p className="text-sm leading-relaxed">
          Every tool an agent runs shows up in your stats as a{" "}
          <span className="font-mono">webmcp_tool</span> event whose target is
          the tool name (or <span className="font-mono">name:error</span>), with
          or without the plugin, as long as the page runs the embed. Inputs and
          results are never sent.
        </p>
      </section>

      <section id="chat" className="mt-10 space-y-3">
        <h2 className="text-2xl font-bold">AI chat plugin (optional)</h2>
        <p className="text-sm leading-relaxed">
          A chat bubble on every page that runs your snippet. Visitors&apos;
          questions are answered by AI on the{" "}
          <a className="underline" href="https://c0mpute.com">c0mpute</a> network
          (with OpenAI or Anthropic as a fallback when it is slow), using the
          notes you give it about your site. A{" "}
          <span className="font-mono">Text a human</span> button texts your
          phone through <a className="underline" href="https://smshub.dev">smshub</a>{" "}
          with the conversation so far; reply to that text and your answer shows
          up in the visitor&apos;s chat window. Start a reply with the{" "}
          <span className="font-mono">#CODE</span> from the text when more than
          one chat is waiting on you, or reply{" "}
          <span className="font-mono">close</span> to end it.
        </p>
        <p className="text-sm leading-relaxed">
          Switch it on under <span className="font-mono">Stats → AI chat</span>,
          set the phone and the notes there, and read or answer conversations
          under <span className="font-mono">Conversations</span>. The snippet you
          already installed picks it up;{" "}
          <span className="font-mono">data-chat=&quot;off&quot;</span> on the tag
          always wins. Without the tracker, load it directly:
        </p>
        <pre className="overflow-x-auto rounded border border-[var(--color-border)] bg-[#0b0d10] p-3 font-mono text-xs leading-relaxed">{`<script async src="https://crawlproof.com/chat.js" data-site="<project_id>"></script>`}</pre>
        <p className="text-sm leading-relaxed">
          The widget renders in a shadow root with a constructable stylesheet, so
          your CSS cannot break it and it needs no inline-style CSP exception.
          It needs <span className="font-mono">script-src</span> and{" "}
          <span className="font-mono">connect-src</span> for crawlproof.com, the
          same as stats.js.
        </p>
      </section>

      <section id="server-side" className="mt-10 space-y-3">
        <h2 className="text-2xl font-bold">Server-side, CLI, and programmatic</h2>
        <p className="text-sm leading-relaxed">
          The browser script just POSTs JSON to{" "}
          <code className="font-mono">/api/track</code>. Any backend, cron
          job, mobile app, or shell can hit the same endpoint — no SDK,
          no auth headers. The project id is the only required field.
        </p>
        <p className="text-sm leading-relaxed">curl:</p>
        <pre className="overflow-x-auto rounded border border-[var(--color-border)] bg-[#0b0d10] p-3 font-mono text-xs leading-relaxed">{`curl -X POST https://crawlproof.com/api/track \\
  -H "content-type: application/json" \\
  -d '{
    "site": "<your-project-uuid>",
    "event": "signup",
    "url": "https://example.com/pricing",
    "target": "hero_cta"
  }'`}</pre>
        <p className="text-sm leading-relaxed">Node / Deno / Bun:</p>
        <pre className="overflow-x-auto rounded border border-[var(--color-border)] bg-[#0b0d10] p-3 font-mono text-xs leading-relaxed">{`await fetch("https://crawlproof.com/api/track", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    site: process.env.CRAWLPROOF_PROJECT,
    event: "checkout_started",
    url: "https://example.com/pricing",
    target: "pro_plan",
  }),
});`}</pre>
        <p className="text-sm leading-relaxed">CLI (ships in the repo as <code className="font-mono">cli/index.ts</code>):</p>
        <pre className="overflow-x-auto rounded border border-[var(--color-border)] bg-[#0b0d10] p-3 font-mono text-xs leading-relaxed">{`crawlproof track \\
  --project=<your-project-uuid> \\
  --event=deploy \\
  --target=production`}</pre>
        <p className="text-sm leading-relaxed">
          Accepted fields: <code className="font-mono">site</code> (UUID, required),{" "}
          <code className="font-mono">event</code> (defaults to{" "}
          <code className="font-mono">pageview</code>),{" "}
          <code className="font-mono">url</code> or{" "}
          <code className="font-mono">path</code> (the page being tracked),{" "}
          <code className="font-mono">referrer</code>,{" "}
          <code className="font-mono">target</code> (short label). The
          server categorizes by{" "}
          <code className="font-mono">User-Agent</code> and{" "}
          <code className="font-mono">Referer</code> — set them from the
          HTTP client when you want bucket attribution other than &quot;direct&quot;.
          The response is always <code className="font-mono">204 No Content</code>.
        </p>
      </section>

      <section className="mt-10 space-y-3">
        <h2 className="text-2xl font-bold">Privacy model</h2>
        <ul className="list-disc pl-5 text-sm leading-relaxed">
          <li>No cookies.</li>
          <li>
            A random visitor id and a session id (30 minutes of inactivity)
            live in this site&apos;s <code className="font-mono">localStorage</code>,
            plus a declared-actor token only for visitors who opt in.
          </li>
          <li>No fingerprinting.</li>
          <li>No auth tokens or API keys in the browser.</li>
          <li>No user ids required.</li>
          <li>No raw visitor sessions stored for the default tracker.</li>
        </ul>
        <p className="text-sm leading-relaxed">
          CrawlProof stores daily aggregate rollups by source, event, page,
          referrer host, target label, location, and device (device type,
          browser, and OS, derived server-side from the User-Agent — raw
          User-Agent strings are never stored). The network request is
          best-effort and never blocks the host page.
        </p>
      </section>

      <section className="mt-10 space-y-3">
        <h2 className="text-2xl font-bold">Location data</h2>
        <p className="text-sm leading-relaxed">
          Location charts use the free MaxMind GeoLite2 City database on the
          server. The browser never sends an IP address, and CrawlProof does
          not store raw IPs. The API reads the request IP from trusted proxy
          headers, looks it up locally, and stores only daily aggregate fields:
          country, region, city, and timezone.
        </p>
        <pre className="overflow-x-auto rounded border border-[var(--color-border)] bg-[#0b0d10] p-3 font-mono text-xs leading-relaxed">{`MAXMIND_LICENSE_KEY=<your-maxmind-license-key>
MAXMIND_GEOLITE2_CITY_DB_PATH=data/GeoLite2-City.mmdb
npm run download-geolite2`}</pre>
        <p className="text-sm leading-relaxed">
          The <code className="font-mono">.mmdb</code> file is local-only and
          ignored by git. If the file is missing, tracking continues without
          location rollups.
        </p>
      </section>
    </main>
  );
}
