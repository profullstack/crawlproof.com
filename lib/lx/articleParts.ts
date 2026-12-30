// Write an article in small steps a small model can finish: an outline as a few
// plain lines, then one section per call, about 250 words each. Code owns the
// structure: contents list, links, call to action, tags and lengths.
//
// This replaced one request for a 4,000-word article inside a JSON string,
// written for a large paid model. On c0mpute that never came back; a section
// takes 20 to 70 seconds and arrives complete.
import { generateBackendText } from "./backendAi";
import type { ArticleOutput } from "./articleGen";

export type PartsLink = { url: string; about: string; partner?: boolean };
export type PartsInput = {
  topic: string;
  /** Whose blog it is, in a sentence. The only facts the model gets about it. */
  brand: { domain: string; description: string };
  audience: string;
  instructions?: string | null;
  links: PartsLink[];
  /** A link the article must carry (a guest post's credit to its author). */
  credit?: { url: string; name: string } | null;
  /** What was wrong with the last draft. */
  fix?: string[];
};
export type WriteText = (args: { name: string; system: string; user: string; maxTokens: number }) => Promise<string>;

export const SECTIONS = 6;
const words = (s: string) => s.split(/\s+/).filter(Boolean).length;
const clip = (s: string, n: number) => (s.length <= n ? s : s.slice(0, n).replace(/\s+\S*$/, ""));
const plain = (s: string) => s.replace(/^\s*(?:[-*•#]+|\d+[.)])\s*/, "").replace(/[*_`"]/g, "").trim();

const SYSTEM = [
  "You write practical blog articles for people who do the work. Plain, specific sentences.",
  "Never invent facts: no statistics, percentages, prices, dates, studies, quotes, customer stories or product features that you were not given.",
  "Never leave a blank for somebody to fill in, such as [your name] or \"your company name\".",
  "Say \"for example\" when a situation is made up. No hype, no filler such as \"in today's world\".",
  "Answer with only what is asked for. No preamble, no comments about the task.",
].join("\n");

/** Template copy a small model leaves behind; the section is written again rather than failing the article. */
export const PLACEHOLDER = /lorem ipsum|\[(?:insert|your (?:name|company|brand|product|link))\b[^\]]*\](?!\()|\binsert (?:your |the )?(?:text|name|content|logo|image|link) here\b|\byour (?:company|business|brand|product) name\b/i;

/** TITLE / SUMMARY / six section lines, however the model decorates them. */
export function parseOutline(text: string): { title: string; summary: string; sections: string[] } | null {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const field = (name: string) => {
    const l = lines.find((x) => new RegExp(`^[*#\\s]*${name}[*\\s]*:`, "i").test(x));
    return l ? plain(l.replace(/^[^:]*:/, "")) : "";
  };
  const title = field("title");
  const summary = field("summary");
  const sections = lines
    .filter((l) => /^\d+[.)]\s+\S/.test(l))
    .map(plain)
    .filter((s) => s.length >= 4 && s.length <= 120);
  const unique = [...new Map(sections.map((s) => [s.toLowerCase(), s])).values()].slice(0, SECTIONS);
  return title.length >= 10 && title.length <= 180 && summary.length >= 40 && unique.length >= 4 ? { title, summary, sections: unique } : null;
}

/** One section's text without the headings, links and images only code may add. */
export function tidySection(text: string, allowed: string | null): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/i, "$1")
    .replace(/^#{1,2}\s.*$/gm, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\(([^)\s]*)[^)]*\)/g, (all, label: string, url: string) => (allowed && url === allowed ? all : label))
    .replace(/<[^>]+>/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function retry<T>(tries: number, fn: () => Promise<T | null>, what: string): Promise<T> {
  let last: unknown = null;
  for (let i = 0; i < tries; i++) {
    try {
      const out = await fn();
      if (out !== null) return out;
    } catch (err) {
      last = err;
    }
  }
  throw last instanceof Error ? last : new Error(`${what}: no usable answer after ${tries} tries`);
}

/**
 * Two articles at a time in this process. c0mpute answers two calls at once, so
 * starting fourteen articles together meant none finished for half an hour and
 * a restart lost all of them.
 */
export const MAX_WRITING = 2;
let writing = 0;
const waiting: (() => void)[] = [];

export async function writeArticleInParts(input: PartsInput, write: WriteText = generateBackendText): Promise<ArticleOutput> {
  if (writing >= MAX_WRITING) await new Promise<void>((go) => waiting.push(go));
  else writing++;
  try {
    return await writeParts(input, write);
  } finally {
    // Hand the place straight to the next in line, or free it.
    const next = waiting.shift();
    if (next) next();
    else writing--;
  }
}

async function writeParts(input: PartsInput, write: WriteText): Promise<ArticleOutput> {
  const about = [
    `Topic: ${input.topic}`,
    `Readers: ${input.audience}`,
    `Published by ${input.brand.domain}. What it does: ${clip(input.brand.description, 400) || "not stated, so do not describe it"}`,
    input.instructions ? `Editor's instructions: ${clip(input.instructions, 600)}` : "",
    input.fix?.length ? `The last draft was rejected. Avoid this: ${clip(input.fix.join(" "), 700)}` : "",
  ].filter(Boolean).join("\n");

  const outline = await retry(3, async () =>
    parseOutline(await write({
      name: "lx_outline",
      system: SYSTEM,
      user: `${about}\n\nPlan the article. Answer in exactly this form:\nTITLE: a specific title, 50 to 90 characters\nSUMMARY: one sentence of 100 to 155 characters saying what the reader will learn\n1. first section heading\n2. second section heading\n(${SECTIONS} numbered headings, each about something different, in the order a reader needs them)`,
      maxTokens: 500,
    })), "outline");

  const place = input.links.slice(0, outline.sections.length - 1);
  const list = outline.sections.map((s, i) => `${i + 1}. ${s}`).join("\n");
  const bodies: string[] = [];
  let before = "";
  for (const [i, heading] of outline.sections.entries()) {
    // The first section opens the article; links start after it.
    const link = i > 0 ? place[i - 1] ?? null : null;
    const body = await retry(3, async () => {
      const text = tidySection(await write({
        name: "lx_section",
        system: SYSTEM,
        user: [
          about,
          `Article title: ${outline.title}`,
          `All sections:\n${list}`,
          before ? `The previous section ended: "...${before}"` : "",
          `Write only section ${i + 1}, "${heading}", in 220 to 320 words of Markdown.`,
          i === 0 ? "It opens the article: start with the reader's concrete problem." : "Do not repeat points that belong to the other sections.",
          // The quality gate wants something a reader can use, not only prose.
          i === 2
            ? "Include one Markdown comparison table with a header row and 3 or 4 rows, comparing real options or signals by when to use them. No made-up numbers."
            : i % 2 ? "Include one short bulleted or numbered list of concrete steps." : "Write in paragraphs of two to four sentences.",
          "Do not write the heading. Do not conclude the article.",
          link ? `If a sentence here is really about it, link once with exactly this Markdown: [${clip(link.about.replace(/[[\]]/g, ""), 70)}](${link.url})` : "Do not include any links.",
        ].filter(Boolean).join("\n\n"),
        maxTokens: 900,
      }), link?.url ?? null);
      return words(text) >= 110 && !PLACEHOLDER.test(text) ? text : null;
    }, `section ${i + 1}`);
    bodies.push(body);
    before = clip(body.replace(/\s+/g, " ").slice(-220), 220);
  }

  const parts = outline.sections.map((h, i) => `## ${h}\n\n${bodies[i]}`);
  if (input.credit && !bodies.some((b) => b.includes(input.credit!.url))) {
    parts[1] += `\n\nThis article was contributed by the team at [${input.credit.name}](${input.credit.url}).`;
  }
  const slugOf = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s-]/g, "").trim().replace(/\s+/g, "-");
  const oneLine = clip((input.brand.description.match(/^[\s\S]{20,200}?[.!?](?=\s|$)/)?.[0] ?? input.brand.description).trim(), 200);
  const markdown_body = [
    `${outline.summary}`,
    `**In this article**\n\n${outline.sections.map((h) => `- [${h}](#${slugOf(h)})`).join("\n")}`,
    ...parts,
    `---\n\n### About ${input.brand.domain}\n\n${oneLine ? `${oneLine} ` : ""}[Visit ${input.brand.domain}](https://${input.brand.domain}).`,
  ].join("\n\n");

  const used = (partner: boolean) => place.filter((l) => !!l.partner === partner && markdown_body.includes(`](${l.url})`)).map((l) => l.url);
  const slug = slugOf(outline.title).replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 80).replace(/-+$/, "");
  const tags = [...new Set(input.topic.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3))].slice(0, 5);
  return {
    title: outline.title,
    slug,
    meta_description: clip(outline.summary, 160),
    excerpt: clip(outline.summary, 240),
    tags: [clip(input.topic.toLowerCase(), 40), ...tags].filter((t, i, a) => a.indexOf(t) === i),
    markdown_body,
    used_internal_link_urls: [...used(false), ...(input.credit ? [input.credit.url] : [])],
    used_exchange_link_urls: used(true),
    inline_image_prompts: [],
  };
}
