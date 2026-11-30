import { describe, expect, it } from "vitest";
import { EXCHANGE, readExperts, readNodes } from "@/lib/exchange/catalog";

describe("exchange catalog", () => {
  const items = EXCHANGE.flatMap((s) => s.items);

  it("has unique section and item ids (they are page anchors)", () => {
    const ids = [...EXCHANGE.map((s) => s.id), ...items.map((i) => i.id)];
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("links only to c0mpute.com or a local page", () => {
    for (const i of items) expect(i.href).toMatch(/^(https:\/\/c0mpute\.com\/|\/)/);
  });

  it("sells traffic only as ad clicks, never raw visitors", () => {
    const traffic = EXCHANGE.find((s) => s.id === "traffic");
    expect(traffic?.items.every((i) => i.href === "/ads")).toBe(true);
    expect(traffic?.items.every((i) => i.price?.endsWith("/click"))).toBe(true);
  });

  it("covers the rent-a-* lineup", () => {
    for (const id of ["rent-a-desktop", "rent-a-shell", "rent-a-gpu", "rent-a-host", "rent-a-vps", "rent-an-ai", "rent-a-marketer", "storage"]) {
      expect(items.some((i) => i.id === id)).toBe(true);
    }
  });
});

describe("live readers", () => {
  it("reads the c0mpute nodes payload", () => {
    expect(readNodes({ workers_online: 10, nodes: [{ class: "cpu" }, { class: "gpu:amd" }] })).toEqual({ nodesOnline: 10, gpuNodes: 1 });
    expect(readNodes({ nodes: [{ class: "cpu" }] })).toEqual({ nodesOnline: 1, gpuNodes: 0 });
  });

  it("reads the experts payload", () => {
    expect(readExperts({ count: 5, pricing: { all_experts_usd: 29, trial_days: 90 } })).toEqual({
      expertsCount: 5,
      expertsBundleUsd: 29,
      expertsTrialDays: 90,
    });
  });

  it("returns nulls, not guesses, for a missing or odd body", () => {
    expect(readNodes(null)).toEqual({ nodesOnline: null, gpuNodes: null });
    expect(readExperts("nope")).toEqual({ expertsCount: null, expertsBundleUsd: null, expertsTrialDays: null });
  });
});
