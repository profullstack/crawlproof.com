// The feedback-survey question pool, shared by the injected widget (/feedback.js
// picks one at random to show) and the intake API (which validates the answer
// against the same pool, so a stale or forged widget can't write arbitrary text
// into the fixed-choice column — only a configured option, or free-text under
// "Other").
//
// Questions are deliberately generic and conversion-focused: the survey rides
// the stats tracker on each project's own site, so the answers tell that site's
// owner why visitors hesitate, don't sign up, or don't pay. Keep them short,
// single-choice, and answerable in one tap.

export const OTHER = "Other";

export interface SurveyQuestion {
  /** Stable id stored with each response (so answers group even if copy changes). */
  id: string;
  /** The prompt shown to the visitor. */
  prompt: string;
  /** 2–8 fixed single-choice answers. */
  options: string[];
}

export const QUESTIONS: SurveyQuestion[] = [
  {
    id: "not-upgrading",
    prompt: "What's the main reason you haven't upgraded to a paid plan?",
    options: [
      "It's too expensive",
      "The free plan is enough for me",
      "It's missing a feature I need",
      "I'm not sure it's worth it yet",
      "I'm planning to soon",
    ],
  },
  {
    id: "almost-stopped",
    prompt: "What almost stopped you from signing up today?",
    options: [
      "The price",
      "Not sure it's right for me",
      "Still comparing other options",
      "Couldn't find what I needed",
      "Nothing — I signed up",
    ],
  },
  {
    id: "more-likely-to-pay",
    prompt: "What would make you more likely to pay?",
    options: [
      "A lower price",
      "A free trial",
      "More features",
      "Clearer pricing",
      "Better support",
    ],
  },
  {
    id: "holding-back",
    prompt: "What's holding you back right now?",
    options: [
      "Price",
      "I don't trust it yet",
      "A missing feature",
      "I need more information",
      "Nothing",
    ],
  },
  {
    id: "hoping-to-find",
    prompt: "What were you hoping to find here?",
    options: [
      "Pricing",
      "A specific feature",
      "How it works",
      "Reviews or proof it works",
      "Something else",
    ],
  },
  {
    id: "how-heard",
    prompt: "How did you hear about us?",
    options: [
      "A search engine",
      "Social media",
      "A friend or colleague",
      "An ad",
      "Somewhere else",
    ],
  },
];

/** Look up a question by id. */
export function findQuestion(id: string): SurveyQuestion | undefined {
  return QUESTIONS.find((q) => q.id === id);
}

/** One question at random. `rnd` is injectable for deterministic tests. */
export function pickQuestion(rnd: number = Math.random()): SurveyQuestion {
  const i = Math.min(QUESTIONS.length - 1, Math.max(0, Math.floor(rnd * QUESTIONS.length)));
  return QUESTIONS[i];
}

/**
 * Validate a submitted answer against a question. Returns the canonical answer
 * to store ("Other" for a free-text answer), or null when the pair is invalid.
 * `other` is required and only kept when the answer is the "Other" option.
 */
export function canonicalAnswer(
  questionId: string,
  answer: string,
  other?: string | null,
): { answer: string; other: string | null } | null {
  const q = findQuestion(questionId);
  if (!q) return null;
  const a = (answer ?? "").trim();
  if (a === OTHER) {
    const text = (other ?? "").trim();
    if (!text) return null; // "Other" needs text
    return { answer: OTHER, other: text.slice(0, 2000) };
  }
  if (!q.options.includes(a)) return null;
  return { answer: a, other: null };
}
