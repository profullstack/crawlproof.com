// Autoblog article generation pipeline (PRD §6).
//
// One call = one article for one site:
//   1. Pick the next queued keyword (scheduled_for <= today).
//   2. Embed the keyword + site context.
//   3. Pull top-N internal-link candidates via lx_find_internal_links RPC.
//   4. Call the configured backend text model with the keyword, site
//      profile, and link slots to fill. Output is structured JSON
//      (zod-validated).
//   5. Generate the featured image with gpt-image-2, upload it to the
//      lx-article-images public bucket.
//   6. Render markdown → HTML with marked.
//   7. Insert the lx_article row at status='ready'; mark the keyword
//      as article-bound. Webhook delivery is a separate job.

import type { SupabaseClient } from "@supabase/supabase-js";
import type OpenAI from "openai";
import type Anthropic from "@anthropic-ai/sdk";
import { c0mputeImage } from "@/lib/ai/c0mputeImage";
// The SDK's zod helper imports from "zod/v4" internally and calls
// z.toJSONSchema() — a v4-only API. Importing plain "zod" gives v3
// schemas whose `_def` shape v4 can't read.
import { z } from "zod/v4";
import { markdownToHtml } from "../markdown";
import { SCAN_CREDITS } from "@/lib/credits";
import {
  findExchangeCandidates,
  type ExchangeCandidate,
} from "./exchangeMatcher";
import { generateStructuredOutput } from "./backendAi";
import { env } from "../env";
import {
  MAX_PRIOR_BODIES,
  runQualityGate,
  type QualityGateResult,
} from "./qualityGate";
import {
  consumeArticleGenerationCharge,
  refundArticleGenerationCharge,
  type ArticleChargeSource,
} from "../autopilot/entitlements";

const CLAUDE_MODEL = env.backendAiAnthropicModel;
// gpt-image-2 quality tier: low / medium / high / auto. "medium" since
// 2026-10-09: "high" on a hero + 3 inline images was ~$0.165 an image,
// 60 images and ~$10 a day across the fleet. Medium is ~$0.04.
const BUCKET = "lx-article-images";

// Cap on input to the LLM so a malicious or oversized sitemap can't
// blow up the prompt.
const MAX_LINK_CANDIDATES = 8;
const MIN_SEO_LINKS = 2;
const MAX_SEO_LINKS = 3;

type SiteRow = {
  id: string;
  user_id: string;
  project_id: string;
  domain: string;
  blog_root_url: string;
  niche: string | null;
  target_audiences: string[];
  description: string;
  internal_links_per_article: number;
  backlinks_enabled: boolean;
  external_links_per_article: number;
  banner_style: BannerStyle | null;
};

type KeywordRow = {
  id: string;
  keyword: string;
  scheduled_for: string;
  article_type: string | null;
  custom_instructions: string | null;
};

type LinkCandidate = {
  id: string;
  url: string;
  title: string | null;
  description: string | null;
  distance: number;
};

// Hero only since 2026-10-09 (cost, see IMAGE_QUALITY). Raise this to bring
// inline images back: the prompt, schema and render loop all follow it.
export const INLINE_IMAGE_COUNT = 0;
const MAX_PRIOR_ARTICLE_LINKS = 3;

export const ArticleSchema = z.object({
  title: z.string().min(10).max(180),
  slug: z
    .string()
    .min(3)
    .max(96)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "lowercase-kebab-case"),
  meta_description: z.string().min(50).max(320),
  excerpt: z.string().min(50).max(500),
  tags: z.array(z.string().min(2).max(80)).min(3).max(12),
  // 7,500-60,000 chars keeps pathological output bounded while avoiding
  // throwing away otherwise usable posts that run slightly long. We clamp
  // metadata/image-label fields after parsing instead of failing the job.
  //
  // 7,500-32,000 chars ≈ 1,500-4,800 words. Without an upper bound models
  // can produce 70k+ chars, which can't be parsed back as JSON
  // inside max_tokens. The cap is the hard rail; the system prompt asks
  // for 3,200-4,500 words.
  markdown_body: z.string().min(7500).max(60000),
  used_internal_link_urls: z.array(z.string().url()).max(8),
  // Exchange (cross-site) backlinks selected by the Phase 3 matcher.
  // Empty array means the matcher returned no eligible candidates for
  // this topic, OR the site has not opted into the exchange.
  used_exchange_link_urls: z.array(z.string().url()).max(8).default([]),
  // Inline-image slots placed at section boundaries inside markdown_body
  // as `<!--INLINE_IMAGE_N-->` markers (N = 1..INLINE_IMAGE_COUNT). Each
  // entry supplies the alt text + an image-generation prompt; we render
  // them after the article body is back and substitute the markers with
  // `![alt](url)` before HTML conversion.
  inline_image_prompts: z
    .array(
      z.object({
        alt: z.string().min(5).max(200),
        prompt: z.string().min(20).max(500),
        // Per-image style. Drives the art-direction overlay in
        // generateInlineImage. Default "concept" matches the legacy
        // abstract-editorial behavior so older flows still render.
        kind: z
          .enum(["concept", "chart", "flow", "comparison", "checklist"])
          .default("concept"),
        // For chart/flow/comparison/checklist kinds: 2-6 short text
        // labels (≤24 chars each) that should appear in the image.
        // Empty / ignored for "concept". gpt-image-2 renders these
        // legibly when count is small and labels are short.
        labels: z.array(z.string().max(80)).max(12).default([]),
      }),
    )
    // A model that adds extra slots anyway should not cost us the article:
    // normalizeArticleOutput trims to INLINE_IMAGE_COUNT.
    .min(INLINE_IMAGE_COUNT)
    .max(12)
    .default([]),
});

type ArticleOutput = z.infer<typeof ArticleSchema>;

function truncateText(input: string, max: number): string {
  const s = input.trim().replace(/\s+/g, " ");
  if (s.length <= max) return s;
  return s.slice(0, max - 1).trimEnd().replace(/[,\s:;.-]+$/, "") + "…";
}

export function normalizeArticleOutput(article: ArticleOutput): ArticleOutput {
  return {
    ...article,
    title: truncateText(article.title, 180),
    meta_description: truncateText(article.meta_description, 160),
    excerpt: truncateText(article.excerpt, 240),
    tags: article.tags.slice(0, 8).map((t) => truncateText(t, 40)),
    inline_image_prompts: article.inline_image_prompts.slice(0, INLINE_IMAGE_COUNT).map((p) => ({
      ...p,
      alt: truncateText(p.alt, 200),
      prompt: truncateText(p.prompt, 500),
      labels: (p.labels ?? []).slice(0, 6).map((l) => truncateText(l, 24)),
    })),
  };
}

// Remove any `<!--INLINE_IMAGE_N-->` the model placed beyond the slots we
// render, so an unfilled placeholder never reaches the page.
export function dropUnfilledInlineMarkers(markdown: string): string {
  return markdown
    .replace(/^[ \t]*<!--\s*INLINE_IMAGE_\d+\s*-->[ \t]*\n?/gm, "")
    .replace(/<!--\s*INLINE_IMAGE_\d+\s*-->/g, "");
}

export function stripInPageAnchorLinks(markdown: string): string {
  // The receiver quality gate counts every rendered <a>. A 30-link table
  // of contents can push link density over 1% even when the body only has
  // one or two real outbound links. Keep the TOC readable but plain-text.
  return markdown.replace(/\[([^\]\n]+)\]\(#[^)]+\)/g, "$1");
}

function plainHeadingText(markdownHeadingText: string): string {
  return markdownHeadingText
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[*_~]+/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function tocLineText(input: string): string {
  return input
    .replace(/^\[([^\]\n]+)\]\(#[^)]+\)$/i, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

export function ensureTableOfContentsLinks(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const headingSlugs = new Map<string, string>();

  for (const line of lines) {
    const match = line.match(/^(#{2,3})\s+(.+?)\s*$/);
    if (!match) continue;
    const text = plainHeadingText(match[2]);
    if (!text || /^table of contents$/i.test(text)) continue;
    const key = text.toLowerCase();
    if (!headingSlugs.has(key)) {
      headingSlugs.set(key, slugify(text));
    }
  }

  let inToc = false;
  let touched = false;
  const out = lines.map((line) => {
    const heading = line.match(/^(#{1,6})\s+(.+?)\s*$/);
    if (heading) {
      const text = plainHeadingText(heading[2]);
      inToc = heading[1].length === 2 && /^table of contents$/i.test(text);
      return line;
    }
    if (!inToc) return line;

    const bullet = line.match(/^(\s*[-*+]\s+)(.+?)(\s*)$/);
    if (!bullet) return line;
    const rawText = bullet[2].trim();
    if (!rawText || /^(<!--|```)/.test(rawText)) return line;

    const text = tocLineText(rawText);
    if (!text) return line;
    const slug = headingSlugs.get(text.toLowerCase()) ?? slugify(text);
    if (!slug) return line;

    const linked = `${bullet[1]}[${text}](#${slug})${bullet[3]}`;
    if (linked !== line) touched = true;
    return linked;
  });

  return touched ? out.join("\n") : markdown;
}

export function slugify(input: string, max = 80): string {
  return input
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max)
    .replace(/-+$/g, "");
}

export function buildSystemPrompt(): string {
  return [
    "You are writing a long-form SEO blog post in the practical, operator-focused style of ThreatCrush and CoinPayPortal: pragmatic B2B/technical voice, strong opening pain point, the topic reframed as an architecture/workflow problem (not a definition), table of contents, H2/H3 sections, practical rules in blockquotes, bullets/tables, implementation advice, soft product CTA near the end.",
    "",
    "Voice:",
    "- Direct, confident, technical but readable, slightly skeptical of hype.",
    "- Pragmatic founder/operator explaining a real workflow problem, not a generic SEO writer.",
    "- Open with a concrete pain point in 2–4 short paragraphs.",
    "- Use the pattern: \"Teams think the problem is X. The real problem is Y.\"",
    "- Use phrases like: \"The mistake teams make is…\" / \"That changes the conversation.\" / \"The practical question is…\" / \"A useful way to think about it is…\" / \"What breaks in practice is…\"",
    "- Avoid fluff, motivational language, generic marketing claims, emoji clutter, academic tone.",
    "- Do not invent stats or citations. If sources are provided, weave them naturally. If not, hedge (\"many teams\", \"in production\").",
    "",
    "Structure for markdown_body (do NOT include front matter / a leading H1 — title goes in the title field):",
    "- Intro: real-world problem, why now, reframe the keyword as an architecture/workflow/business decision.",
    "- Table of Contents: markdown links to 9–12 H2 sections, each with 2–4 H3 subsection links nested beneath it as an indented sublist. Example shape:",
    "  ```",
    "  ## Table of contents",
    "  - [Section title 1](#section-title-1)",
    "    - [Subsection title 1a](#subsection-title-1a)",
    "    - [Subsection title 1b](#subsection-title-1b)",
    "  - [Section title 2](#section-title-2)",
    "    - [Subsection title 2a](#subsection-title-2a)",
    "  ```",
    "  For each link use `[Section Title](#section-title)` where the fragment is the section title lowercased, non-alphanumerics replaced with hyphens, multiple hyphens collapsed. Every H3 you list in the TOC MUST actually exist as an H3 in the body, and every body H2/H3 should appear in the TOC. Do NOT append `{#id}` attributes to the headings themselves — both our markdown renderers auto-slug headings the same way.",
    "- Body sections: each H2 makes one strong point; each H3 answers a practical sub-question.",
    "- Include at least 3 blockquotes formatted `> Practical rule: …`.",
    "- Include at least one comparison table.",
    "- Include at least one numbered workflow / implementation sequence.",
    "- Discuss common failure modes and what breaks when teams implement the topic badly.",
    "- Where useful, include explicit \"what works\" and \"what fails\" sections.",
    "- Near the end, a product-fit section connecting the topic to the brand — useful and architectural, not salesy.",
    "- Final CTA: a horizontal rule, then a short `### Try {brand}` block with the brand one-liner and a markdown link.",
    "",
    "Content patterns:",
    "- Security/CTEM/SOC topics: signals, workflows, detection, automation, integration, ownership, response, validation, operational context. Emphasize reducing noise, shortening investigation time, connecting proactive and reactive work, avoiding disconnected tooling.",
    "- Payments/API/crypto topics: checkout architecture, APIs, webhooks, reconciliation, custody boundaries, escrow, settlement, rate limits, retries, idempotency, merchant operations. Emphasize that the UI is not the whole system — state, trust, settlement, and support are the real work.",
    "",
    "SEO requirements:",
    "- Use the topic naturally in the H1, the first 100 words, at least 2 H2 headings, and the closing.",
    "- Use secondary keywords naturally; never stuff.",
    "- Include semantic variations.",
    "- meta_description: ≤160 characters.",
    "- excerpt: ≤240 characters.",
    "- 5–8 lowercase tags related to the topic.",
    "",
    "Length: STRICTLY 3,200–4,500 words. Hard cap on markdown_body is ~32,000 characters — outputs over that are rejected. Prioritize depth and usefulness; expand with concrete examples, code/config snippets, and edge cases rather than padding.",
    "",
    "TOC + anchors: emit the table of contents as plain markdown anchor links — `- [Section title](#section-id)` — NEVER as raw `<a>` HTML and NEVER with `target=\"_blank\"`. TOC links jump within the same page; opening them in a new tab is a bug.",
    "",
    "Internal links: insert each provided URL inline exactly once as a standard markdown `[anchor](url)` link where the surrounding sentence is genuinely about that URL's topic. Never create a \"Further reading\" list. Never invent URLs — use only those provided. Link candidates may include both site pages AND prior blog posts on this same site — treat both the same way (inline contextual anchor; the prior posts are clearly labeled in the candidate list).",
    "",
    ...(INLINE_IMAGE_COUNT > 0
      ? [
          `Inline images: place exactly ${INLINE_IMAGE_COUNT} placeholder lines of the form '<!--INLINE_IMAGE_1-->', '<!--INLINE_IMAGE_2-->', '<!--INLINE_IMAGE_3-->' (each on its own line, in numeric order) inside markdown_body. Place each marker on a blank line immediately after a major H2 boundary, distributed across the body — never inside the intro, the TOC, a blockquote, a table, or inside the final '### Try {brand}' CTA block.`,
          "",
          `For each placeholder, return one object in inline_image_prompts (same 1→${INLINE_IMAGE_COUNT} order). Each object MUST set a kind that fits what the surrounding section is doing — this is the difference between a decorative blob and an informative graphic:`,
          "",
          "- kind=\"chart\" — when the section discusses metrics, percentages, comparisons of magnitudes, or trends. Provide 2–5 short labels (≤24 chars each) that should appear on bars/segments. Plausible numbers are fine; the chart is illustrative.",
          "- kind=\"flow\" — when the section walks through a process or workflow with 3–5 steps. Provide the step labels in order.",
          "- kind=\"comparison\" — when the section explicitly contrasts two approaches (good/bad, before/after, wrong/right). Provide exactly 2 labels (e.g., [\"Before\", \"After\"]).",
          "- kind=\"checklist\" — when the section is a 'do these things' list of 3–6 items. Provide the checklist labels.",
          "- kind=\"concept\" — fallback for atmospheric / opening sections where no data, flow, comparison, or list is being presented. No labels needed.",
          "",
          "Aim for a MIX across the three inline images — at least one should be chart/flow/comparison/checklist when the article has any quantitative or procedural content. 'concept' is fine for at most one of the three.",
          "",
          "alt: a short accessibility description of what the image shows.",
          "prompt: a one-sentence brief describing the image's content (this becomes the image-model prompt). Don't include style direction — the renderer adds it.",
          "",
        ]
      : [
          "Inline images: none. Put no image placeholders, HTML comments or image markdown in markdown_body, and return inline_image_prompts as an empty array.",
          "",
        ]),
    "Output: strict JSON matching the schema. The markdown_body is the article body only.",
  ].join("\n");
}

function brandOneLiner(site: SiteRow): string {
  // First sentence of the site's description, capped — gives the LLM a
  // crisp one-liner to use in the final CTA without us guessing.
  const desc = (site.description ?? "").trim();
  if (!desc) return `${site.domain} — autoblog feed.`;
  const m = desc.match(/^[\s\S]{20,200}?[.!?](?:\s|$)/);
  return (m ? m[0] : desc).trim().slice(0, 200);
}

type LabeledCandidate = LinkCandidate & { kind: "site_page" | "prior_post" };

function buildUserPrompt(input: {
  site: SiteRow;
  keyword: string;
  keywordMeta: {
    articleType: string | null;
    customInstructions: string | null;
  };
  candidates: LabeledCandidate[];
  linkSlots: number;
  exchangeCandidates: ExchangeCandidate[];
  exchangeSlots: number;
  exchangeRelaxed?: boolean;
}): string {
  const {
    site,
    keyword,
    keywordMeta,
    candidates,
    linkSlots,
    exchangeCandidates,
    exchangeSlots,
    exchangeRelaxed,
  } = input;
  const brand = site.domain;
  const niche = site.niche?.trim() || "B2B / technical SaaS";
  const audiences = site.target_audiences.length
    ? site.target_audiences.join(", ")
    : "technical operators and engineering leads";
  const today = new Date().toISOString().slice(0, 10);
  const year = new Date().getUTCFullYear();
  const ctaUrl = `https://${site.domain}`;
  const ctaText = `Try ${brand}`;

  const linkList = candidates
    .slice(0, MAX_LINK_CANDIDATES)
    .map(
      (c, i) =>
        `${i + 1}. [${c.kind === "prior_post" ? "PRIOR POST" : "SITE PAGE"}] ${c.url}\n   Title: ${c.title ?? "(untitled)"}\n   About: ${
          c.description ?? "(no description)"
        }`,
    )
    .join("\n");
  const linkSlotLine = linkSlots > 0
    ? `Insert EXACTLY ${linkSlots} of the following internal links inline as standard markdown links, where each fits naturally in the surrounding sentence. Pick the ${linkSlots} most relevant — do not include the others. Do not invent additional URLs. PRIOR POST candidates are previously published articles on this same blog; linking back to them is preferred when their topic is genuinely adjacent.`
    : "Internal-link slots: 0. Return used_internal_link_urls: [] and do not link out.";

  const exchangeList = exchangeCandidates
    .map(
      (c, i) =>
        `${i + 1}. [PARTNER BLOG: ${c.domain}] ${c.url}\n   Title: ${c.title}\n   About: ${c.meta_description ?? "(no description)"}`,
    )
    .join("\n");
  const exchangeMax = Math.min(exchangeSlots, exchangeCandidates.length);
  const exchangeSlotLine = exchangeSlots > 0 && exchangeCandidates.length > 0
    ? exchangeRelaxed
      ? `Insert EXACTLY ${exchangeMax} of the following external partner-blog links. These are pre-vetted blogs in our shared content network — the network is still small, so topical overlap may be loose. Place each as a natural "Related reading from our network: [anchor](url)"-style inline reference where the surrounding paragraph allows even a tangential connection (e.g., a "for adjacent reading" aside, a comparison, or a "teams in {their niche} face similar tradeoffs" sentence). Do not invent URLs. Return the URLs you used in used_exchange_link_urls.`
      : `Insert EXACTLY ${exchangeMax} of the following external partner-blog links inline as standard markdown links, where each fits naturally in a sentence whose topic genuinely overlaps. Pick the most relevant candidates; do not invent URLs. Return the URLs you used in used_exchange_link_urls.`
    : "External-link slots: 0. Return used_exchange_link_urls: [] and do not link out.";

  return [
    "Runtime inputs:",
    `- Site/brand: ${brand}`,
    `- Brand one-liner: ${brandOneLiner(site)}`,
    `- Niche/audience: ${niche}`,
    `- Main topic/keyword: "${keyword}"`,
    keywordMeta.articleType ? `- Planned article type: ${keywordMeta.articleType}` : "",
    keywordMeta.customInstructions
      ? `- User instructions for this article: ${keywordMeta.customInstructions}`
      : "",
    `- Target reader: ${audiences}`,
    `- Desired CTA URL/text: ${ctaUrl} / ${ctaText}`,
    `- Current year: ${year}`,
    `- Current date: ${today}`,
    site.description ? `- Site description: ${site.description}` : "",
    "",
    "Internal links to fit naturally inline (do NOT include in a Further Reading list):",
    linkSlotLine,
    "",
    linkList || "(none — return used_internal_link_urls: [])",
    "",
    "External partner-blog backlinks (link out to other blogs in the network where topically relevant — these are NOT internal):",
    exchangeSlotLine,
    "",
    exchangeList || "(none available — return used_exchange_link_urls: [])",
    "",
    "Now write the blog post. Return the JSON object only.",
  ]
    .filter(Boolean)
    .join("\n");
}

async function pickKeyword(
  supabase: SupabaseClient<any>,
  siteId: string,
  opts: { manual?: boolean } = {},
): Promise<KeywordRow | null> {
  // The cron loop respects scheduled_for so it produces one post per due
  // slot. Manual "Generate now" / "Preview next post" clicks intentionally
  // bypass that filter — otherwise the button silently no-ops whenever the
  // earliest queued slot is in the future.
  let q = supabase
    .from("lx_keyword")
    .select("id, keyword, scheduled_for, article_type, custom_instructions")
    .eq("site_id", siteId)
    .eq("status", "queued");
  if (!opts.manual) {
    const today = new Date().toISOString().slice(0, 10);
    q = q.lte("scheduled_for", today);
  }
  const { data } = await q
    .order("scheduled_for", { ascending: true })
    .limit(1)
    .maybeSingle();
  return (data as KeywordRow | null) ?? null;
}

async function claimKeyword(
  supabase: SupabaseClient<any>,
  keywordId: string,
): Promise<boolean> {
  const { data } = await supabase
    .from("lx_keyword")
    .update({ status: "generating" })
    .eq("id", keywordId)
    .eq("status", "queued")
    .select("id")
    .maybeSingle();
  return !!data;
}

/**
 * The article a site already has on this topic, or null.
 *
 * uniqueSlug() used to be the only check, and it answers a different question:
 * it finds a free URL. When a keyword came back to the queue (regenerated
 * keyword lists delete the old row, so nothing remembered it was done), the
 * topic was written again and published as `<slug>-2` … `<slug>-6`, then
 * `<slug>-hl4w`: threatcrush.com carried fifteen CI/CD threat detection posts
 * whose titles differed only after the colon. A topic counts as taken when an
 * existing slug is the candidate itself or the candidate plus a collision
 * suffix, or when the title's head (before the colon) names the same thing.
 */
export function findPublishedTopic(
  existing: ReadonlyArray<{ slug: string; title: string | null }>,
  candidate: { slugs: string[]; heads: string[] },
): string | null {
  const head = (t: string) => slugify(t.split(/[:\u2013\u2014|]/)[0] ?? "");
  const bases = candidate.slugs.map((one) => one.replace(COLLISION_SUFFIX, "")).filter(Boolean);
  const heads = new Set(candidate.heads.map(head).filter(Boolean));
  for (const row of existing) {
    const base = row.slug.replace(COLLISION_SUFFIX, "");
    if (bases.includes(row.slug) || bases.includes(base)) return row.slug;
    if (row.title && heads.has(head(row.title))) return row.slug;
  }
  return null;
}

/** What uniqueSlug() appends: -2 … -7, or four base-36 characters. */
const COLLISION_SUFFIX = /-(?:\d{1,2}|[a-z0-9]{4})$/;

async function publishedTopic(
  supabase: SupabaseClient<any>,
  siteId: string,
  candidate: { slugs: string[]; heads: string[] },
): Promise<string | null> {
  const { data, error } = await supabase
    .from("lx_article")
    .select("slug, title")
    .eq("site_id", siteId);
  // Unknown is not "taken": a failed read must not stop publishing.
  if (error) return null;
  return findPublishedTopic((data as Array<{ slug: string; title: string | null }> | null) ?? [], candidate);
}

/** A keyword whose topic is already published: skipped with the reason, never failed. */
async function skipDuplicateKeyword(
  supabase: SupabaseClient<any>,
  keywordId: string,
  existingSlug: string,
): Promise<void> {
  await supabase
    .from("lx_keyword")
    .update({ status: "skipped", status_reason: `topic already published as /${existingSlug}` })
    .eq("id", keywordId);
}

export async function uniqueSlug(
  supabase: SupabaseClient<any>,
  siteId: string,
  base: string,
): Promise<string> {
  let candidate = base;
  for (let i = 0; i < 6; i++) {
    const { data } = await supabase
      .from("lx_article")
      .select("id")
      .eq("site_id", siteId)
      .eq("slug", candidate)
      .maybeSingle();
    if (!data) return candidate;
    candidate = `${base}-${i + 2}`;
  }
  // Unlikely fallback — append a timestamp.
  return `${base}-${Date.now().toString(36).slice(-4)}`;
}

// Find previously-generated articles on the same site to backlink into the
// current post. No embedding column on lx_article, so we use token-overlap
// scoring on (title + meta_description + tags) vs (current keyword + niche).
// Cheap, deterministic, and good enough until the article volume grows
// enough to justify on-write embeddings.
async function findPriorArticles(
  supabase: SupabaseClient<any>,
  siteId: string,
  blogRootUrl: string,
  currentKeyword: string,
  niche: string | null,
): Promise<LinkCandidate[]> {
  const { data: rows } = await supabase
    .from("lx_article")
    .select("id, title, slug, meta_description, tags")
    .eq("site_id", siteId)
    .in("status", ["ready", "published"])
    .order("created_at", { ascending: false })
    .limit(100);
  if (!rows || rows.length === 0) return [];

  const tokenize = (s: string): Set<string> =>
    new Set(
      s
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((t) => t.length >= 4),
    );
  const queryTokens = tokenize(`${currentKeyword} ${niche ?? ""}`);
  if (queryTokens.size === 0) return [];

  type Scored = {
    row: { id: string; title: string; slug: string; meta_description: string; tags: string[] };
    score: number;
  };
  const scored: Scored[] = (rows as Scored["row"][])
    .map((r) => {
      const tokens = tokenize(
        `${r.title} ${r.meta_description ?? ""} ${(r.tags ?? []).join(" ")}`,
      );
      let score = 0;
      for (const t of queryTokens) if (tokens.has(t)) score++;
      return { row: r, score };
    })
    .filter((s) => s.score > 0);
  scored.sort((a, b) => b.score - a.score);

  const base = blogRootUrl.replace(/\/$/, "");
  return scored.slice(0, MAX_PRIOR_ARTICLE_LINKS).map(({ row }) => ({
    id: row.id,
    url: `${base}/${row.slug}`,
    title: row.title,
    description: row.meta_description,
    distance: 0,
  }));
}

// Pull the section that contains the Nth inline-image marker out of
// the article body. Walk backward from the marker to the nearest H2,
// then forward to the next H2 (or EOF), then strip markdown noise so
// gpt-image-2 can read the actual prose / numbers / list items. Caps
// at 1500 chars so we leave headroom for the art-direction blob in
// the final prompt (gpt-image-2 limits the whole prompt to ~4000).
//
// Exported so tests can pin the extraction behavior — wrong section
// content means the chart renders with the wrong numbers, which is
// the failure mode this whole helper exists to prevent.
const MAX_SECTION_EXCERPT_LEN = 1500;
export function extractSectionForMarker(
  markdownBody: string,
  markerIndex: number, // 1-based, matches the <!--INLINE_IMAGE_N--> placeholder
): string {
  const marker = new RegExp(`<!--\\s*INLINE_IMAGE_${markerIndex}\\s*-->`);
  const m = marker.exec(markdownBody);
  if (!m) return "";
  const pos = m.index;

  // Walk backward to find the H2 that opens the containing section.
  const beforeMarker = markdownBody.slice(0, pos);
  const h2Backward = /^##\s+([^\n]+)$/gm;
  let lastH2Start = -1;
  let lastH2Text = "";
  let match: RegExpExecArray | null;
  while ((match = h2Backward.exec(beforeMarker)) !== null) {
    lastH2Start = match.index;
    lastH2Text = match[1].trim();
  }
  if (lastH2Start === -1) return "";

  // Walk forward from the H2 to the next H2 (or end of body).
  const fromH2 = markdownBody.slice(lastH2Start);
  const nextH2 = /\n##\s+/g;
  nextH2.lastIndex = 3; // skip the opening H2 itself
  const nextMatch = nextH2.exec(fromH2);
  const sectionRaw = nextMatch ? fromH2.slice(0, nextMatch.index) : fromH2;

  const cleanedHeading = lastH2Text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .trim();
  return cleanSectionMarkdown(sectionRaw, cleanedHeading).slice(
    0,
    MAX_SECTION_EXCERPT_LEN,
  );
}

function cleanSectionMarkdown(section: string, heading: string): string {
  // Strip noise that doesn't help the image model: image markdown,
  // anchor-attribute braces, inline-image placeholder comments, code
  // fences (keep their content as plain text), and excess blank lines.
  let s = section
    .replace(/<!--\s*INLINE_IMAGE_\d+\s*-->/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")        // ![alt](url)
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")     // [text](url) -> text
    .replace(/```[a-z]*\n([\s\S]*?)```/g, "$1")  // strip fence markers, keep code text
    .replace(/^\s*\{#[a-z0-9-]+\}\s*$/gim, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  // Prepend the section heading so the image model knows what topic
  // this section is about even if the excerpt gets truncated.
  return `Section heading: "${heading}"\n\n${s}`;
}

export async function generateInlineImage(
  promptText: string,
  nicheHint: string | null,
  _opts: { kind?: string; labels?: string[]; sectionContext?: string } = {},
): Promise<Buffer | null> {
  // Every kind is drawn as an illustration: c0mpute's image model cannot letter
  // a chart or a diagram, and garbled labels are worse than none.
  return drawIdea("concept", [promptText, nicheHint]);
}

export type BannerStyle = "editorial" | "hype" | "concept" | "tech" | "bold_type";

export const BANNER_STYLES: ReadonlyArray<{
  id: BannerStyle;
  label: string;
  description: string;
}> = [
  {
    id: "editorial",
    label: "Editorial photo",
    description: "Cinematic photojournalistic cover — a real-feeling scene about the topic.",
  },
  {
    id: "hype",
    label: "Marketing hype",
    description: "Bold, energetic launch-poster look. Punchy, high-contrast, scroll-stopping.",
  },
  {
    id: "concept",
    label: "Concept illustration",
    description: "Clean illustrated metaphor of the post's core idea.",
  },
  {
    id: "tech",
    label: "3D / isometric",
    description: "Sleek 3D or isometric render of the topic's objects and systems.",
  },
  {
    id: "bold_type",
    label: "Bold minimal",
    description: "Striking minimal composition built around the topic's key motif.",
  },
];

export function isBannerStyle(v: unknown): v is BannerStyle {
  return (
    typeof v === "string" && BANNER_STYLES.some((s) => s.id === v)
  );
}

export type HeroImageMeta = {
  title: string;
  excerpt?: string | null;
  metaDescription?: string | null;
  tags?: string[] | null;
  niche?: string | null;
  audiences?: string[] | null;
  brand?: string | null;
  style?: BannerStyle | null;
};

// How each style is drawn. Written for a small image model, which draws what a
// prompt names even after "no": so these name objects and light only, and never
// mention words, people, screens, banners or articles.
const PICTURE_STYLE: Record<BannerStyle, string> = {
  editorial:
    "Cinematic still life photograph of real physical objects, dramatic side light, deep shadows, one rich colour palette, shallow depth of field, film grain",
  hype:
    "Bold product photograph of one glossy sculptural object floating in a spotlight, saturated colours, strong diagonal energy, rim light and glow",
  concept:
    "Clean flat vector illustration of a single clear visual metaphor, simple shapes, soft depth, a tight palette of three colours",
  tech:
    "Isometric 3D render of small polished machines and blocks connected together, studio light, soft shadows, matte and glass materials, one accent colour",
  bold_type:
    "Minimal photograph of one symbolic object on a plain coloured background, generous empty space, dramatic light, one strong accent colour",
};

const PictureObjects = z.object({ objects: z.array(z.string()) });

// Things that would bring words, screens or people into the picture.
const NOT_A_PROP =
  /\b(text|words?|letters?|sign|label|title|page|paper|note|book|newspaper|poster|screen|monitor|laptop|computer|phone|keyboard|person|people|man|woman|hands?|logo|chart|diagram)s?\b/i;

/** The usable objects in a model's answer: short, plain, and nothing that carries words or people. */
export function pictureProps(objects: string[]): string[] {
  return objects
    .map((o) => o.replace(/["“”]/g, "").replace(/\s+/g, " ").trim())
    .filter((o) => o.length > 2 && o.length <= 80 && !NOT_A_PROP.test(o))
    .slice(0, 3);
}

/** A picture prompt: the treatment, then the objects in it. */
export function picturePrompt(style: BannerStyle, props: string[]): string {
  return `${PICTURE_STYLE[style]}. In the scene: ${props.join(", ")}. The scene fills the whole frame, edge to edge.`;
}

/**
 * Draws a picture for an idea. Given the idea itself, the image model prints the
 * sentence on a sheet of paper; so the text model first names objects that stand
 * for it, and the image model is only told about those.
 */
async function drawIdea(style: BannerStyle, idea: Array<string | null | undefined>): Promise<Buffer> {
  const { output } = await generateStructuredOutput({
    name: "picture_objects",
    schema: PictureObjects,
    system:
      "You pick props for a still life photograph. Reply with JSON only. Each object is a physical thing described in 3 to 8 plain words, with its material or colour. Never pick paper, books, signs, screens, computers, phones or people.",
    user: `Name 3 physical objects that together symbolise this idea: ${idea.filter(Boolean).join("; ").slice(0, 500)}`,
    maxTokens: 200,
  });
  const props = pictureProps(output.objects);
  if (props.length === 0) throw new Error("no usable objects for the picture");
  return c0mputeImage(picturePrompt(style, props));
}

export async function generateImage(
  meta: HeroImageMeta,
): Promise<Buffer | null> {
  // Hero image. The thumbnail on /blog and the card on every share. The lede
  // says what the post is about better than a headline does.
  const lede = (meta.excerpt || meta.metaDescription || "").trim();
  const tags = (meta.tags ?? []).map((t) => t.trim()).filter(Boolean).slice(0, 4).join(", ");
  return drawIdea(meta.style ?? "editorial", [meta.title, lede, tags, meta.niche]);
}

export async function uploadImage(
  supabase: SupabaseClient<any>,
  siteId: string,
  slug: string,
  bytes: Buffer,
): Promise<string | null> {
  const path = `${siteId}/${slug}.png`;
  const { error } = await supabase.storage.from(BUCKET).upload(path, bytes, {
    contentType: "image/png",
    upsert: true,
  });
  if (error) {
    console.warn("[lx] image upload failed", error.message);
    return null;
  }
  const { data } = supabase.storage.from(BUCKET).getPublicUrl(path);
  return data.publicUrl;
}

// An inline image that fails to generate used to have its marker deleted,
// which threw away the only record of where the image belonged and what it
// was meant to show — the post published a paragraph short of its plan and
// nothing could put it back. Leave a self-describing marker instead: it is
// an HTML comment, so it renders as nothing for the reader, and the repair
// sweep can regenerate exactly that image later. See repairImages.ts.
const PENDING_INLINE_RE = /<!--\s*INLINE_IMAGE_PENDING\s+([^>]*?)-->/g;

// `--` cannot appear inside an HTML comment, and a quote would end the
// attribute early. Neither survives a round trip, so drop both.
function markerAttr(value: string): string {
  return value.replace(/--+/g, " ").replace(/["<>]/g, "").trim();
}

export function pendingInlineMarker(spec: {
  // 1-based position of this image in the article, which is also what names
  // its object in storage. Carried on the marker so a repair that fills in
  // only image 2 cannot overwrite image 1.
  index: number;
  kind?: string | null;
  alt?: string | null;
  prompt: string;
}): string {
  const kind = markerAttr(spec.kind ?? "concept");
  const alt = markerAttr(spec.alt ?? "");
  const prompt = markerAttr(spec.prompt);
  return `<!-- INLINE_IMAGE_PENDING n="${spec.index}" kind="${kind}" alt="${alt}" prompt="${prompt}" -->`;
}

export type PendingInlineImage = {
  raw: string;
  index: number;
  kind: string;
  alt: string;
  prompt: string;
};

export function parsePendingInlineMarkers(markdown: string): PendingInlineImage[] {
  const out: PendingInlineImage[] = [];
  for (const m of markdown.matchAll(PENDING_INLINE_RE)) {
    const attrs = m[1] ?? "";
    const read = (name: string) =>
      new RegExp(`${name}="([^"]*)"`).exec(attrs)?.[1] ?? "";
    const prompt = read("prompt");
    // A marker with no prompt can't be regenerated — skip it rather than
    // sending the image model an empty brief.
    if (!prompt) continue;
    const index = Number.parseInt(read("n"), 10);
    out.push({
      raw: m[0],
      index: Number.isFinite(index) && index > 0 ? index : out.length + 1,
      kind: read("kind") || "concept",
      alt: read("alt"),
      prompt,
    });
  }
  return out;
}

export function validateInternalLinks(
  markdown: string,
  expected: string[],
): { ok: true } | { ok: false; missing: string[] } {
  const missing: string[] = [];
  for (const url of expected) {
    if (!markdown.includes(url)) missing.push(url);
  }
  return missing.length === 0 ? { ok: true } : { ok: false, missing };
}

// How many times we ask the model for a usable draft. Attempt 2 is a repair
// pass that receives the previous attempt's violations. Two is deliberate:
// the common failure is the model dropping one link or leaning on a filler
// phrase, which one round of specific feedback fixes. Beyond that the draft
// is usually wrong in a way more sampling will not fix, and each attempt
// costs a full long-form generation.
const MAX_GENERATION_ATTEMPTS = 2;

/**
 * Link-placement violations, phrased for the model rather than for a log line.
 *
 * Previously each of these called failKeyword() directly, which threw away a
 * finished 4,000-word draft because one URL was missing from the body. They
 * are now collected so the repair pass can fix them in place.
 */
export function collectLinkViolations(
  article: ArticleOutput,
  offeredExchangeUrls: Set<string>,
): string[] {
  const violations: string[] = [];

  const internal = validateInternalLinks(
    article.markdown_body,
    article.used_internal_link_urls,
  );
  if (!internal.ok) {
    violations.push(
      `You listed these URLs in used_internal_link_urls but did not actually place them in markdown_body: ${internal.missing.join(", ")}. Insert each one inline as [anchor](url) in a sentence genuinely about that page, or drop it from used_internal_link_urls.`,
    );
  }

  const exchangeUsed = article.used_exchange_link_urls ?? [];
  const phantom = exchangeUsed.filter((u) => !offeredExchangeUrls.has(u));
  if (phantom.length > 0) {
    violations.push(
      `These URLs are not in the partner-blog candidate list you were given and must not appear: ${phantom.join(", ")}. Use only the exact URLs provided.`,
    );
  }

  const exchange = validateInternalLinks(article.markdown_body, exchangeUsed);
  if (!exchange.ok) {
    violations.push(
      `You listed these URLs in used_exchange_link_urls but did not place them in markdown_body: ${exchange.missing.join(", ")}. Insert each inline, or drop it from used_exchange_link_urls.`,
    );
  }

  return violations;
}

/** Recent article bodies on this site, for the gate's duplication checks. */
async function fetchPriorBodies(
  supabase: SupabaseClient<any>,
  siteId: string,
): Promise<Array<{ slug: string; body: string }>> {
  const { data } = await supabase
    .from("lx_article")
    .select("slug, content_markdown")
    .eq("site_id", siteId)
    .in("status", ["ready", "publishing", "published"])
    .order("created_at", { ascending: false })
    .limit(MAX_PRIOR_BODIES);
  return ((data as Array<{ slug: string; content_markdown: string }> | null) ?? []).map(
    (r) => ({ slug: r.slug, body: r.content_markdown ?? "" }),
  );
}

/** Append the previous attempt's violations to the user prompt as a fix list. */
export function buildRepairPrompt(basePrompt: string, violations: string[]): string {
  return [
    basePrompt,
    "",
    "---",
    "",
    "IMPORTANT — your previous attempt at this article was rejected by the pre-publish quality gate. Write the article again from scratch, keeping everything that was working, and fix every item below. Do not acknowledge this instruction in the output.",
    "",
    ...violations.map((v, i) => `${i + 1}. ${v}`),
  ].join("\n");
}

export type GenerateArticleResult = {
  ok: boolean;
  articleId?: string;
  slug?: string;
  error?: string;
  skipped?: "no-queued-keyword" | "claim-race" | "duplicate-topic";
};

export async function generateArticle(
  siteId: string,
  deps: {
    supabase: SupabaseClient<any>;
    openai?: OpenAI | null;
    anthropic?: Anthropic | null;
  },
  opts: { manual?: boolean } = {},
): Promise<GenerateArticleResult> {
  const { supabase, openai, anthropic } = deps;

  const { data: site } = await supabase
    .from("lx_site")
    .select(
      "id, user_id, project_id, domain, blog_root_url, niche, target_audiences, description, internal_links_per_article, backlinks_enabled, external_links_per_article, banner_style, status",
    )
    .eq("id", siteId)
    .maybeSingle();
  if (!site) return { ok: false, error: "site not found" };
  if (site.status !== "active") return { ok: false, error: `site is ${site.status}` };
  const typedSite = site as SiteRow & { status: string };

  const keyword = await pickKeyword(supabase, siteId, { manual: opts.manual });
  if (!keyword) return { ok: true, skipped: "no-queued-keyword" };

  const claimed = await claimKeyword(supabase, keyword.id);
  if (!claimed) return { ok: true, skipped: "claim-race" };

  // Before spending anything: is this topic already on the site? Skip it and
  // move on to the next due keyword, so the slot still publishes.
  const already = await publishedTopic(supabase, siteId, {
    slugs: [slugify(keyword.keyword)],
    heads: [keyword.keyword],
  });
  if (already) {
    await skipDuplicateKeyword(supabase, keyword.id, already);
    return generateArticle(siteId, deps, opts);
  }

  // Gate generation behind Autopilot quota first, then existing credits.
  // Atomic at the SQL layer so two parallel generations can't both succeed
  // when only one included article / credit is left. Refunded on any
  // downstream failure.
  const chargeSource: ArticleChargeSource =
    await consumeArticleGenerationCharge(
      supabase,
      typedSite.project_id,
      typedSite.user_id,
    );
  const charge = {
    projectId: typedSite.project_id,
    ownerId: typedSite.user_id,
    source: chargeSource,
  };
  if (chargeSource === "none") {
    // Return the claim — the keyword can run later once credits exist.
    //
    // The reason is written even though the row goes back to `queued`, because
    // this is the one failure that leaves no trace anywhere else: the keyword
    // looks untouched, no article row is created, and nothing reaches the
    // model, so a site silently stops publishing while its dashboard shows a
    // healthy queue. That is exactly the shape of the outage that ran from
    // 2026-08-19 undetected.
    await supabase
      .from("lx_keyword")
      .update({
        status: "queued",
        status_reason: "out of article quota and credits",
      })
      .eq("id", keyword.id);
    return { ok: false, error: "out of article quota and credits" };
  }

  // Find internal links.
  // c0mpute serves no embeddings, so there are no vector-matched internal
  // links; the other candidate sources below still apply.
  const queryEmbedding: number[] = [];

  // Build the link-exchange candidate pool from three sources, ordered
  // by SEO value: prior posts (own + sitemap-discovered) carry topical
  // authority and inbound link equity to specific articles; pillar pages
  // anchor entity-level signals. Deduped by URL; capped at
  // MAX_LINK_CANDIDATES so the prompt doesn't bloat.
  //
  // Source 1+2: lx_site_page via pgvector RPC, one call per is_blog_post
  // value so both pillar pages AND existing on-site blog posts surface.
  const desiredInternalLinks = Math.min(
    MAX_SEO_LINKS,
    Math.max(MIN_SEO_LINKS, typedSite.internal_links_per_article || 0),
  );
  const sitePageSlots = Math.min(desiredInternalLinks, MAX_LINK_CANDIDATES);
  let candidates: LabeledCandidate[] = [];
  if (sitePageSlots > 0 && queryEmbedding.length > 0) {
    const [{ data: pillarRows, error: pillarErr }, { data: blogRows, error: blogErr }] =
      await Promise.all([
        supabase.rpc("lx_find_internal_links", {
          p_site_id: typedSite.id,
          p_query_embedding: queryEmbedding,
          p_limit: sitePageSlots * 2,
          p_is_blog_post: false,
        }),
        supabase.rpc("lx_find_internal_links", {
          p_site_id: typedSite.id,
          p_query_embedding: queryEmbedding,
          p_limit: sitePageSlots * 2,
          p_is_blog_post: true,
        }),
      ]);
    if (pillarErr) console.warn("[lx] pillar-link rpc failed", pillarErr.message);
    if (blogErr) console.warn("[lx] blog-link rpc failed", blogErr.message);
    const pillars = ((pillarRows as LinkCandidate[] | null) ?? []).map((c) => ({
      ...c,
      kind: "site_page" as const,
    }));
    const sitemapBlogs = ((blogRows as LinkCandidate[] | null) ?? []).map((c) => ({
      ...c,
      kind: "prior_post" as const,
    }));
    candidates = [...pillars, ...sitemapBlogs];
  }

  // Source 3: lx_article — articles we generated ourselves. Token-overlap
  // scoring; complements pgvector when the same post hasn't been re-crawled
  // into lx_site_page yet.
  const priorArticles = await findPriorArticles(
    supabase,
    typedSite.id,
    typedSite.blog_root_url,
    keyword.keyword,
    typedSite.niche,
  );
  candidates = [
    ...candidates,
    ...priorArticles.map((c) => ({ ...c, kind: "prior_post" as const })),
  ];

  // Dedupe by normalized URL — the same post can appear in both lx_site_page
  // (via sitemap crawl) and lx_article (via our generation). Preserve order
  // (first occurrence wins) so the SEO-ranked sources stay ranked.
  const seen = new Set<string>();
  candidates = candidates
    .filter((c) => {
      const key = c.url.replace(/\/$/, "").toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, MAX_LINK_CANDIDATES);
  const linkSlots = Math.min(candidates.length, desiredInternalLinks);

  // Source 4: Phase 3 link-exchange candidates — articles on OTHER
  // opted-in sites in the network whose topic overlaps. Only requested
  // when this site has explicitly opted in via backlinks_enabled and
  // configured external_links_per_article > 0.
  const exchangeSlots = typedSite.backlinks_enabled
    ? Math.min(
        MAX_SEO_LINKS,
        Math.max(MIN_SEO_LINKS, typedSite.external_links_per_article || 0),
      )
    : 0;
  const exchangeMatch = await findExchangeCandidates(supabase, {
    selfSiteId: typedSite.id,
    selfNiche: typedSite.niche,
    keyword: keyword.keyword,
    slots: exchangeSlots,
  });
  const exchangeCandidates = exchangeMatch.candidates;
  const exchangeRelaxed = exchangeMatch.relaxed;
  if (exchangeSlots > 0) {
    console.log(
      `[lx] exchange candidates for ${typedSite.id} keyword="${keyword.keyword}": ${exchangeCandidates.length}/${exchangeSlots} slots (mode=${exchangeRelaxed ? "relaxed" : "strict"}, network=${exchangeMatch.networkSize})`,
    );
  }

  // Prior bodies for the gate's near-duplicate / repeated-opening checks.
  // Fetched once and reused across attempts.
  const priorBodies = await fetchPriorBodies(supabase, typedSite.id);
  const offeredExchangeUrls = new Set(exchangeCandidates.map((c) => c.url));
  const basePrompt = buildUserPrompt({
    site: typedSite,
    keyword: keyword.keyword,
    keywordMeta: {
      articleType: keyword.article_type,
      customInstructions: keyword.custom_instructions,
    },
    candidates,
    linkSlots,
    exchangeCandidates,
    exchangeSlots,
    exchangeRelaxed,
  });

  // Generate the article body, re-running once with the gate's complaints if
  // the first draft is not publishable. Gating happens BEFORE image
  // generation so a rejected draft never pays for four gpt-image-2 calls.
  let article: ArticleOutput | null = null;
  let gate: QualityGateResult | null = null;
  let violations: string[] = [];

  for (let attempt = 1; attempt <= MAX_GENERATION_ATTEMPTS; attempt++) {
    let candidate: ArticleOutput;
    try {
      const generated = await generateStructuredOutput({
        name: "lx_article",
        schema: ArticleSchema,
        system: buildSystemPrompt(),
        user:
          violations.length > 0
            ? buildRepairPrompt(basePrompt, violations)
            : basePrompt,
        anthropic,
        openai,
        anthropicModel: CLAUDE_MODEL,
        // 3,200–4,500 words ≈ ~18k–25k output tokens. JSON escape overhead
        // can push that another 30%, and on Opus 5 / gpt-5.6 the model's
        // reasoning tokens come out of the same ceiling. 64k keeps headroom
        // for both; the call streams, so the size costs no timeout risk.
        maxTokens: 64000,
        anthropicCacheSystemPrompt: true,
      });
      candidate = normalizeArticleOutput(generated.output);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      // Provider monthly caps (e.g. Anthropic HTTP 400 "specified API usage
      // limits") and generic rate-limits are transient. Marking the keyword
      // 'failed' here permanently consumes it — when the cap resets the
      // user is stuck with stranded rows and a dedup'd research path that
      // never re-inserts them. Requeue instead so the keyword retries on
      // the next worker tick once the upstream is back.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const status = (err as any)?.status;
      const isTransient =
        status === 429 ||
        /specified API usage limits|usage limits|rate.?limit/i.test(errMsg);
      if (isTransient) {
        await supabase
          .from("lx_keyword")
          .update({ status: "queued" })
          .eq("id", keyword.id);
        await refundArticleGenerationCharge(supabase, charge);
        console.warn(
          `[lx] keyword ${keyword.id} requeued (transient backend AI error): ${errMsg}`,
        );
        return { ok: false, error: "backend AI transient error" };
      }
      await failKeyword(supabase, keyword.id, `backend AI error: ${errMsg}`);
      await refundArticleGenerationCharge(supabase, charge);
      return { ok: false, error: "backend AI error" };
    }

    // Link placement, then the content gate. Both produce model-readable
    // violations rather than terminal failures, so attempt 2 can fix them.
    //
    // Exchange links are framed as UP TO (not EXACTLY) in the prompt, so an
    // empty used_exchange_link_urls is a judgement call, not a violation —
    // only a claimed-but-absent or never-offered URL counts.
    const linkViolations = collectLinkViolations(candidate, offeredExchangeUrls);

    // The gate needs rendered HTML. Render the body without images: the
    // inline-image markers are comments and the hero is not in the body, so
    // the word count, link density, and slop signals are unaffected — and
    // rendering here means a rejected draft never reaches image generation.
    let gateHtml = "";
    try {
      gateHtml = await markdownToHtml(candidate.markdown_body);
    } catch (err) {
      // A body that will not render is not repairable by re-prompting on
      // content grounds, but the next attempt may simply not hit it.
      console.warn(
        `[lx] gate render failed on attempt ${attempt}`,
        err instanceof Error ? err.message : err,
      );
    }

    const result = gateHtml
      ? runQualityGate({
          html: gateHtml,
          title: candidate.title,
          metaDescription: candidate.meta_description,
          priorBodies,
        })
      : null;

    article = candidate;
    gate = result;
    violations = [...linkViolations, ...(result?.violations ?? [])];

    if (violations.length === 0) break;

    console.warn(
      `[lx] keyword ${keyword.id} attempt ${attempt}/${MAX_GENERATION_ATTEMPTS} rejected (slop=${result?.score ?? "n/a"}): ${violations.join(" | ")}`,
    );
  }

  if (!article) {
    // Unreachable — the loop either assigns or returns — but it keeps the
    // narrowing honest for everything below.
    await failKeyword(supabase, keyword.id, "no draft produced");
    await refundArticleGenerationCharge(supabase, charge);
    return { ok: false, error: "no draft produced" };
  }

  if (violations.length > 0) {
    await failKeyword(
      supabase,
      keyword.id,
      `quality gate failed after ${MAX_GENERATION_ATTEMPTS} attempts (slop=${gate?.score ?? "n/a"}): ${violations.join(" | ")}`,
    );
    await refundArticleGenerationCharge(supabase, charge);
    return { ok: false, error: "quality gate failed" };
  }

  const exchangeUrlsUsed = article.used_exchange_link_urls ?? [];

  // Slugify + dedupe slug. A model can name a taken topic under a keyword
  // that looked new; that is a duplicate post, not a reason for `-2`.
  const baseSlug = article.slug || slugify(article.title);
  const duplicate = await publishedTopic(supabase, typedSite.id, {
    slugs: [baseSlug],
    heads: [article.title],
  });
  if (duplicate) {
    await skipDuplicateKeyword(supabase, keyword.id, duplicate);
    await refundArticleGenerationCharge(supabase, charge);
    return { ok: true, skipped: "duplicate-topic" };
  }
  const finalSlug = await uniqueSlug(supabase, typedSite.id, baseSlug);

  // Featured image + inline section images, generated in parallel so the
  // 30–60s image latency stacks once instead of 4×.
  let imageUrl: string | null = null;
  // Every image call is best-effort so a provider blip can't cost us the
  // article. That silence is the trap: for a week in August every post
  // published image-less and nothing recorded why. Collect the reasons and
  // store them on the row.
  const imageFailures: string[] = [];
  const inlineImageUrls: Array<string | null> = new Array(
    article.inline_image_prompts.length,
  ).fill(null);
  await Promise.all([
    (async () => {
      try {
        const bytes = await generateImage({
          title: article.title,
          excerpt: article.excerpt,
          metaDescription: article.meta_description,
          tags: article.tags,
          niche: typedSite.niche,
          audiences: typedSite.target_audiences,
          brand: typedSite.domain ?? null,
          style: typedSite.banner_style ?? "editorial",
        });
        if (bytes)
          imageUrl = await uploadImage(supabase, typedSite.id, finalSlug, bytes);
        if (!imageUrl) imageFailures.push("hero: no image returned");
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        imageFailures.push(`hero: ${msg}`);
        console.warn("[lx] hero image generation failed, continuing without", msg);
      }
    })(),
    ...article.inline_image_prompts.map(async (p, i) => {
      try {
        const sectionContext = extractSectionForMarker(article.markdown_body, i + 1);
        const bytes = await generateInlineImage(p.prompt, typedSite.niche, {
          kind: p.kind,
          labels: p.labels,
          sectionContext,
        });
        if (bytes) {
          inlineImageUrls[i] = await uploadImage(
            supabase,
            typedSite.id,
            `${finalSlug}-inline-${i + 1}`,
            bytes,
          );
        }
        if (!inlineImageUrls[i]) {
          imageFailures.push(`inline ${i + 1}: no image returned`);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        imageFailures.push(`inline ${i + 1}: ${msg}`);
        console.warn(`[lx] inline image ${i + 1} failed, continuing without`, msg);
      }
    }),
  ]);

  // Substitute the inline-image markers in markdown. A missing/failed image
  // leaves a PENDING marker — invisible to the reader, but enough for the
  // repair sweep to generate that one image later instead of losing it.
  let bodyWithImages = article.markdown_body;
  for (let i = 0; i < article.inline_image_prompts.length; i++) {
    const marker = new RegExp(`<!--\\s*INLINE_IMAGE_${i + 1}\\s*-->`, "g");
    const url = inlineImageUrls[i];
    const spec = article.inline_image_prompts[i];
    const alt = spec?.alt ?? "";
    bodyWithImages = bodyWithImages.replace(
      marker,
      url
        ? `![${alt.replace(/[\[\]]/g, "")}](${url})`
        : spec
          ? pendingInlineMarker({ index: i + 1, kind: spec.kind, alt, prompt: spec.prompt })
          : "",
    );
  }

  bodyWithImages = dropUnfilledInlineMarkers(bodyWithImages);

  // Strip pandoc-style `## Heading {#anchor-id}` attributes from headings.
  // Both our renderers (pandoc with gfm_auto_identifiers, marked with the
  // custom heading renderer) auto-slug headings, so explicit IDs are noise.
  // Models sometimes emit them anyway as a TOC anchoring hint; without
  // header_attributes enabled they leak through as visible "{#…}" text on
  // the rendered page.
  bodyWithImages = bodyWithImages.replace(
    /^(#{1,6}[^\n]*?)\s*\{#[a-z0-9][a-z0-9-]*\}\s*$/gim,
    "$1",
  );
  bodyWithImages = ensureTableOfContentsLinks(bodyWithImages);

  // Render HTML.
  let html: string;
  try {
    html = await markdownToHtml(bodyWithImages);
  } catch (err) {
    await failKeyword(
      supabase,
      keyword.id,
      `markdown render failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    await refundArticleGenerationCharge(supabase, charge);
    return { ok: false, error: "markdown render failed" };
  }

  // Persist the article.
  const internalLinksPayload = candidates
    .filter((c) => article.used_internal_link_urls.includes(c.url))
    .map((c) => ({ url: c.url, title: c.title ?? "" }));
  const usedExchange = exchangeCandidates.filter((c) =>
    exchangeUrlsUsed.includes(c.url),
  );
  const outboundLinksPayload = usedExchange.map((c) => ({
    url: c.url,
    anchor: c.title,
    site_domain: c.domain,
  }));

  const { data: inserted, error: insErr } = await supabase
    .from("lx_article")
    .insert({
      site_id: typedSite.id,
      keyword_id: keyword.id,
      title: article.title,
      slug: finalSlug,
      meta_description: article.meta_description,
      excerpt: article.excerpt,
      content_markdown: bodyWithImages,
      content_html: html,
      image_url: imageUrl,
      tags: article.tags,
      internal_links: internalLinksPayload,
      outbound_links: outboundLinksPayload,
      // Gate verdict for the draft we accepted. Stored so a site's quality
      // can be tracked over time rather than only enforced at a threshold —
      // a blog whose scores are creeping up is drifting before it fails.
      slop_score: gate?.score ?? null,
      slop_issues: gate ? gate.issues : [],
      generation_error:
        imageFailures.length > 0
          ? `images: ${imageFailures.join("; ")}`.slice(0, 2000)
          : null,
      status: "ready",
    })
    .select("id")
    .single();
  if (insErr || !inserted) {
    await failKeyword(supabase, keyword.id, `insert failed: ${insErr?.message}`);
    await refundArticleGenerationCharge(supabase, charge);
    return { ok: false, error: insErr?.message ?? "insert failed" };
  }

  // Append-only lx_backlink ledger — one row per actually-placed exchange
  // link. Best-effort: a failure here doesn't unwind the article (the
  // article is the user's product; the ledger is internal bookkeeping).
  if (usedExchange.length > 0) {
    const ledgerRows = usedExchange.map((c) => ({
      giver_site_id: typedSite.id,
      giver_article_id: inserted.id,
      receiver_site_id: c.site_id,
      receiver_article_id: c.article_id,
      target_url: c.url,
      anchor: c.title,
    }));
    const { error: ledgerErr } = await supabase
      .from("lx_backlink")
      .insert(ledgerRows);
    if (ledgerErr) {
      console.warn(
        `[lx] backlink ledger insert failed for article ${inserted.id}:`,
        ledgerErr.message,
      );
    }
  }

  // Transition the keyword off 'generating' once the article row exists.
  // 'published' is a misnomer in preview mode (the article is in 'ready'),
  // but it's the terminal status the schema allows and the sweep won't
  // touch it. Without this update the sweep at lxSweep() would eventually
  // reset the keyword to 'queued' and produce duplicate articles.
  await supabase
    .from("lx_keyword")
    .update({ article_id: inserted.id, status: "published" })
    .eq("id", keyword.id);

  return { ok: true, articleId: inserted.id, slug: finalSlug };
}

/**
 * Mark a keyword failed, and record WHY on the row.
 *
 * The reason used to go only to `console.warn`, which meant it lived in the
 * Railway log buffer and nowhere else. That cost nine days: publishing stopped
 * on 2026-08-19 and every one of the 308 failed rows carried a null
 * `status_reason`, so the outage was invisible from the database and from the
 * dashboard — the only symptom was a number going up. Every caller here
 * already computes a precise reason ("embedding failed: …", "quality gate
 * failed after N attempts (slop=…)"); it simply was not being kept.
 *
 * Best-effort and never throws: a keyword that cannot record its reason must
 * still be marked failed, or the generator retries it forever.
 */
async function failKeyword(
  supabase: SupabaseClient<any>,
  keywordId: string,
  reason: string,
): Promise<void> {
  console.warn(`[lx] keyword ${keywordId} failed:`, reason);
  const { error } = await supabase
    .from("lx_keyword")
    .update({ status: "failed", status_reason: reason.slice(0, 2000) })
    .eq("id", keywordId);
  if (error) {
    console.warn(`[lx] keyword ${keywordId}: could not record reason:`, error.message);
    await supabase
      .from("lx_keyword")
      .update({ status: "failed" })
      .eq("id", keywordId);
  }
}

// Bump the user's credit balance back by SCAN_CREDITS — called when generation
// was gated by consume_credit but then failed before producing an article.
// Best-effort: if the balance read or update fails, we log and move on
// rather than retry-loop. The cost is wasted credits, not corruption.
export async function refundCredit(
  supabase: SupabaseClient<any>,
  ownerId: string,
): Promise<void> {
  const { data: prof, error: readErr } = await supabase
    .from("profiles")
    .select("credits_balance")
    .eq("id", ownerId)
    .maybeSingle();
  if (readErr || !prof) {
    console.warn(`[lx] credit refund: profile read failed`, readErr?.message);
    return;
  }
  const { error: updErr } = await supabase
    .from("profiles")
    .update({ credits_balance: (prof.credits_balance ?? 0) + SCAN_CREDITS })
    .eq("id", ownerId);
  if (updErr) {
    console.warn(`[lx] credit refund update failed`, updErr.message);
  }
}
