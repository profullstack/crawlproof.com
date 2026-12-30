import { z } from "zod/v4";
import { env } from "../env";
import { generateBackendText } from "./backendAi";


const KeywordIntent = z.enum([
  "informational",
  "commercial",
  "transactional",
  "navigational",
  "local",
]);

const ClusterType = z.enum([
  "direct_intent",
  "problem_aware",
  "alternative_solution",
  "comparison",
  "substitute",
  "diy_or_template",
  "objection_or_risk",
  "commercial_openness",
  "local_or_contextual",
  "ethical_pivot",
]);

export const BuyerJourneyKeywordOutput = z.object({
  seed_query: z.string(),
  assumed_solution: z.string(),
  underlying_problem: z.string(),
  searcher_stage: z.enum(["awareness", "consideration", "decision", "mixed"]),
  openness_signals: z.array(z.string()),
  keyword_clusters: z.array(
    z.object({
      cluster_name: z.string(),
      cluster_type: ClusterType,
      why_it_matters: z.string(),
      keywords: z.array(
        z.object({
          keyword: z.string(),
          intent: KeywordIntent,
          priority: z.number().int().min(1).max(5),
          content_angle: z.string(),
          soft_product_pivot: z.string(),
        }).strict(),
      ),
    }).strict(),
  ),
  recommended_content_assets: z.array(
    z.object({
      asset_type: z.enum([
        "blog_post",
        "comparison_page",
        "checklist",
        "template",
        "tool",
        "landing_page",
        "faq",
        "webinar",
        "case_study",
      ]),
      title: z.string(),
      target_keywords: z.array(z.string()),
      cta_style: z.enum([
        "educational",
        "soft_demo",
        "free_tool",
        "download",
        "consultation",
        "trial",
      ]),
    }).strict(),
  ),
  ethical_notes: z.array(z.string()),
}).strict();

export type BuyerJourneyKeywordOutput = z.infer<typeof BuyerJourneyKeywordOutput>;
export type BuyerJourneyKeywordIntent = z.infer<typeof KeywordIntent>;
export type BuyerJourneyClusterType = z.infer<typeof ClusterType>;

export type BuyerJourneyKeywordCandidate = {
  keyword: string;
  intent: BuyerJourneyKeywordIntent;
  priority: number;
  clusterType: BuyerJourneyClusterType;
  clusterName: string;
  contentAngle: string;
  softProductPivot: string;
};

export type BuyerJourneyKeywordInput = {
  seedQuery: string;
  additionalSeeds: string[];
  offer: string;
  audience: string;
  brand: string;
  geography: string;
  industry: string;
  competitors: string[];
  tone?: string | null;
};

export const BUYER_JOURNEY_KEYWORD_INSTRUCTIONS = `
You are an expert SEO strategist specializing in buyer-journey interruption keyword research.

Your task is to take a seed search query and generate relevant keyword opportunities that go beyond synonyms.

Do not merely expand the seed query. Infer:
1. What solution the searcher assumes they need.
2. What underlying problem, pain, job-to-be-done, or trigger likely caused the search.
3. What adjacent solutions, substitutes, workarounds, DIY paths, comparison paths, and education paths the user may also consider.
4. Which keywords indicate openness to alternatives, such as "pricing," "reviews," "competitors," "alternatives," "vs," "how to," "near me," "template," "checklist," or "why."
5. Which content angles can ethically introduce the provided product or service as one possible solution.

Important guardrails:
- Do not generate misleading, manipulative, or fear-based keywords.
- For health, legal, finance, career, or safety topics, avoid cure/guarantee claims and include a responsible disclaimer in the content angle.
- The product should not be forced into every keyword. Prioritize usefulness and search intent.
- Separate high-intent commercial keywords from educational/problem-aware keywords.
- Favor clusters that could become useful articles, comparison pages, checklists, tools, templates, or landing pages.
- Output only valid JSON matching the provided schema.
`.trim();

export const BUYER_JOURNEY_KEYWORD_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    seed_query: { type: "string" },
    assumed_solution: { type: "string" },
    underlying_problem: { type: "string" },
    searcher_stage: {
      type: "string",
      enum: ["awareness", "consideration", "decision", "mixed"],
    },
    openness_signals: {
      type: "array",
      items: { type: "string" },
    },
    keyword_clusters: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          cluster_name: { type: "string" },
          cluster_type: {
            type: "string",
            enum: [
              "direct_intent",
              "problem_aware",
              "alternative_solution",
              "comparison",
              "substitute",
              "diy_or_template",
              "objection_or_risk",
              "commercial_openness",
              "local_or_contextual",
              "ethical_pivot",
            ],
          },
          why_it_matters: { type: "string" },
          keywords: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              properties: {
                keyword: { type: "string" },
                intent: {
                  type: "string",
                  enum: [
                    "informational",
                    "commercial",
                    "transactional",
                    "navigational",
                    "local",
                  ],
                },
                priority: {
                  type: "integer",
                  minimum: 1,
                  maximum: 5,
                },
                content_angle: { type: "string" },
                soft_product_pivot: { type: "string" },
              },
              required: [
                "keyword",
                "intent",
                "priority",
                "content_angle",
                "soft_product_pivot",
              ],
            },
          },
        },
        required: ["cluster_name", "cluster_type", "why_it_matters", "keywords"],
      },
    },
    recommended_content_assets: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          asset_type: {
            type: "string",
            enum: [
              "blog_post",
              "comparison_page",
              "checklist",
              "template",
              "tool",
              "landing_page",
              "faq",
              "webinar",
              "case_study",
            ],
          },
          title: { type: "string" },
          target_keywords: {
            type: "array",
            items: { type: "string" },
          },
          cta_style: {
            type: "string",
            enum: [
              "educational",
              "soft_demo",
              "free_tool",
              "download",
              "consultation",
              "trial",
            ],
          },
        },
        required: ["asset_type", "title", "target_keywords", "cta_style"],
      },
    },
    ethical_notes: {
      type: "array",
      items: { type: "string" },
    },
  },
  required: [
    "seed_query",
    "assumed_solution",
    "underlying_problem",
    "searcher_stage",
    "openness_signals",
    "keyword_clusters",
    "recommended_content_assets",
    "ethical_notes",
  ],
} satisfies Record<string, unknown>;

function compactLine(label: string, value: string | string[] | null | undefined): string {
  const rendered = Array.isArray(value)
    ? value.filter(Boolean).join(", ")
    : (value ?? "").trim();
  return `${label}: ${rendered || "not specified"}`;
}

export function buildBuyerJourneyKeywordPrompt(input: BuyerJourneyKeywordInput): string {
  return [
    compactLine("Seed query", input.seedQuery),
    compactLine("Additional seed queries", input.additionalSeeds),
    compactLine("Product or service to promote", input.offer),
    compactLine("Target audience", input.audience),
    compactLine("Website or brand", input.brand),
    compactLine("Geography, if relevant", input.geography),
    compactLine("Industry or category", input.industry),
    compactLine("Known competitors or substitutes, if any", input.competitors),
    compactLine("Tone", input.tone || "helpful, educational, non-pushy"),
    "",
    "Generate buyer-journey interruption keyword opportunities.",
  ].join("\n");
}

function normalizeKeyword(keyword: string): string {
  return keyword
    .trim()
    .replace(/\s+/g, " ")
    .replace(/^["']|["']$/g, "")
    .toLowerCase();
}

export function flattenBuyerJourneyKeywords(
  output: BuyerJourneyKeywordOutput,
  limit = 160,
): BuyerJourneyKeywordCandidate[] {
  const candidates: Array<BuyerJourneyKeywordCandidate & { order: number }> = [];
  let order = 0;

  for (const cluster of output.keyword_clusters) {
    for (const item of cluster.keywords) {
      const keyword = normalizeKeyword(item.keyword);
      if (keyword.length < 2 || keyword.length > 80) continue;
      if (/https?:\/\//i.test(keyword)) continue;
      candidates.push({
        keyword,
        intent: item.intent,
        priority: item.priority,
        clusterType: cluster.cluster_type,
        clusterName: cluster.cluster_name,
        contentAngle: item.content_angle,
        softProductPivot: item.soft_product_pivot,
        order: order++,
      });
    }
  }

  const seen = new Set<string>();
  return candidates
    .sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      return a.order - b.order;
    })
    .filter((candidate) => {
      if (seen.has(candidate.keyword)) return false;
      seen.add(candidate.keyword);
      return true;
    })
    .slice(0, limit)
    .map(({ order: _order, ...candidate }) => candidate);
}

export async function generateBuyerJourneyKeywordOpportunities(
  input: BuyerJourneyKeywordInput,
): Promise<{
  output: BuyerJourneyKeywordOutput;
  candidates: BuyerJourneyKeywordCandidate[];
}> {
  // One line per keyword. The full JSON report took a small model many minutes
  // and held both c0mpute slots while articles waited.
  const text = await generateBackendText({
    name: "buyer_journey_keyword_research",
    system: "You are an SEO strategist. You find searches people make on the way to a purchase: the problem, the comparison, the how-to, not only synonyms. Nothing misleading or fear-based. Answer only with lines in the form asked for.",
    user: `${buildBuyerJourneyKeywordPrompt(input)}\n\nWrite 24 different search phrases of 3 to 8 words, one per line, best first, each in exactly this form:\nkind | intent | phrase\nkind is one of: ${ClusterType.options.join(", ")}\nintent is one of: ${KeywordIntent.options.join(", ")}`,
    maxTokens: 900,
  });
  const output = parseKeywordLines(text, input);
  if (output.keyword_clusters.length === 0) throw new Error("no usable keyword lines in the answer");
  return { output, candidates: flattenBuyerJourneyKeywords(output) };
}

/** "kind | intent | phrase" lines to the report shape the ranking code reads. Earlier lines rank higher. */
export function parseKeywordLines(text: string, input: Pick<BuyerJourneyKeywordInput, "seedQuery" | "offer">): BuyerJourneyKeywordOutput {
  const clusters = new Map<BuyerJourneyClusterType, BuyerJourneyKeywordOutput["keyword_clusters"][number]>();
  let n = 0;
  for (const line of text.split("\n")) {
    const cells = line.replace(/^\s*(?:[-*]|\d+[.)])\s*/, "").split("|").map((c) => c.trim().replace(/^[`"*]+|[`"*]+$/g, ""));
    if (cells.length < 3) continue;
    const kind = ClusterType.safeParse(cells[0]!.toLowerCase());
    const intent = KeywordIntent.safeParse(cells[1]!.toLowerCase());
    const keyword = normalizeKeyword(cells[2]!);
    const count = keyword.split(" ").length;
    if (!kind.success || !intent.success || count < 2 || count > 12) continue;
    const cluster = clusters.get(kind.data) ?? { cluster_name: kind.data, cluster_type: kind.data, why_it_matters: "", keywords: [] };
    cluster.keywords.push({ keyword, intent: intent.data, priority: Math.max(1, 5 - Math.floor(n++ / 6)), content_angle: "", soft_product_pivot: "" });
    clusters.set(kind.data, cluster);
  }
  return { seed_query: input.seedQuery, assumed_solution: input.offer, underlying_problem: "", searcher_stage: "mixed", openness_signals: [], keyword_clusters: [...clusters.values()], recommended_content_assets: [], ethical_notes: [] };
}
