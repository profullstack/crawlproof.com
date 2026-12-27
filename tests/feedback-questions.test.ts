import { describe, expect, it } from "vitest";
import {
  QUESTIONS,
  OTHER,
  canonicalAnswer,
  findQuestion,
  pickQuestion,
} from "@/lib/feedback/questions";

describe("feedback question pool", () => {
  it("every question has a stable id and >= 2 single-choice options", () => {
    const ids = new Set<string>();
    for (const q of QUESTIONS) {
      expect(q.id).toMatch(/^[a-z0-9-]+$/);
      expect(ids.has(q.id)).toBe(false);
      ids.add(q.id);
      expect(q.options.length).toBeGreaterThanOrEqual(2);
      expect(q.prompt.length).toBeGreaterThan(0);
    }
  });
});

describe("pickQuestion", () => {
  it("picks the first at rnd=0 and the last near rnd=1, always in-pool", () => {
    expect(pickQuestion(0).id).toBe(QUESTIONS[0].id);
    expect(pickQuestion(0.999).id).toBe(QUESTIONS[QUESTIONS.length - 1].id);
    for (let i = 0; i < 50; i++) {
      expect(findQuestion(pickQuestion().id)).toBeDefined();
    }
  });
});

describe("canonicalAnswer", () => {
  const q = QUESTIONS[0];

  it("accepts a configured option", () => {
    expect(canonicalAnswer(q.id, q.options[1])).toEqual({ answer: q.options[1], other: null });
  });

  it("trims and matches options exactly", () => {
    expect(canonicalAnswer(q.id, `  ${q.options[0]}  `)).toEqual({ answer: q.options[0], other: null });
    expect(canonicalAnswer(q.id, "not a real option")).toBeNull();
  });

  it("keeps Other free-text and requires it", () => {
    expect(canonicalAnswer(q.id, OTHER, "it was the onboarding")).toEqual({
      answer: OTHER,
      other: "it was the onboarding",
    });
    expect(canonicalAnswer(q.id, OTHER, "   ")).toBeNull();
    expect(canonicalAnswer(q.id, OTHER)).toBeNull();
  });

  it("rejects an unknown question id", () => {
    expect(canonicalAnswer("no-such-question", q.options[0])).toBeNull();
  });
});
