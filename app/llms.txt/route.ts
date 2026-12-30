import { SCAN_CREDITS, SIGNUP_CREDITS, SCAN_RACK_CENTS, SCAN_MIN_CENTS, dollars } from "@/lib/credits";
import { env } from "@/lib/env";
import { MONITOR_PLANS, priceLabel } from "@/lib/monitoring";

const body = `# CrawlProof

> See your site the way AI crawlers do. CrawlProof runs an AEO audit on any URL and produces a structured report of what LLM crawlers and answer engines can actually find — content, schema, robots rules, AI-bot access, positioning clarity, and recommended fixes.

## Product
- Free single-URL AEO audit, 10 per day per IP, no signup required.
- Signed-in users get ${SIGNUP_CREDITS} free credits (${SIGNUP_CREDITS / SCAN_CREDITS} AI-model scan); each AI-model scan costs ${SCAN_CREDITS} credits (${dollars(SCAN_RACK_CENTS)} before volume discounts, down to ${dollars(SCAN_MIN_CENTS)}/scan at the 100-scan pack). Scan credits never expire.
- Weekly monitoring is available as a separate monthly plan, paid up front with no automatic renewal: Solo (${priceLabel(MONITOR_PLANS.solo.amountCents)}/month for 1 site) or Agency (${priceLabel(MONITOR_PLANS.agency.amountCents)}/month for up to 20 sites).
- Saved projects, scheduled re-audits, multi-engine LLM scans (Claude Sonnet 4.6, OpenAI GPT-5 Mini, Gemini 2.5 Pro, Perplexity Sonar Pro, Qwen Plus, Kimi v2.6, DeepSeek V4, Z.AI GLM-5.2), consolidated PDF reports, and diff view.
- Identifies as CrawlProofBot/1.0 (+https://crawlproof.com/bot).

## Key pages
- ${env.siteUrl}/ — homepage with free audit input
- ${env.siteUrl}/pricing — pricing
- ${env.siteUrl}/monitor — weekly AI-visibility monitoring
- ${env.siteUrl}/rating — domain rating tracker: free instant check (GET /api/rating/v1/check?domain=example.com), daily tracking with change alerts, 6 domains free then 1 credit per domain per 30 days
- ${env.siteUrl}/backlinks — backlink marketplace: links and blog posts on owner-verified sites, payment held until the link is live; sellers list and price sites in bulk (public JSON: GET /api/backlinks/v1/market)
- ${env.siteUrl}/rankings/yc-fall-2026-ai-visibility — YC Fall 2026 AI-visibility ranking
- ${env.siteUrl}/about — about
- ${env.siteUrl}/blog — blog / AEO notes
- ${env.siteUrl}/bot — info about CrawlProofBot

## What we check
- Homepage fetch, raw-vs-JS-rendered text ratio
- JSON-LD structured data (Organization, SoftwareApplication, FAQPage, BreadcrumbList)
- Meta tags, canonical, Open Graph
- robots.txt and sitemap.xml
- llms.txt, skill.md, /.well-known/ai-plugin.json
- AI-bot rules for GPTBot, ClaudeBot, PerplexityBot, Google-Extended, OAI-SearchBot, Applebot-Extended, CCBot
- Positioning clarity: who, what, audience, pricing, CTA

## CLI
- Install: curl -fsSL ${env.siteUrl}/install.sh | sh (or npm install -g @profullstack/crawlproof; the unscoped "crawlproof" package is not ours)
- crawlproof dashboard, crawlproof stats <site>, crawlproof ads; authenticates with an API token (CRAWLPROOF_TOKEN or ~/.crawlproof.json)
- Docs: ${env.siteUrl}/docs/cli

## Contact
- General: hello@crawlproof.com
- Sales: sales@crawlproof.com
`;

export async function GET() {
  return new Response(body, {
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}
