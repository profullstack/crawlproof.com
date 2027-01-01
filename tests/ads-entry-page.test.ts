import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { ENTRY_PAGE_SNIPPET } from "@/lib/ads/entryPage";

const state = vi.hoisted(() => ({ innerOnly: true, served: 0 }));
vi.mock("@/lib/supabase/service", () => ({
  serviceClient: () => {
    const q = {
      select: () => q,
      eq: () => q,
      maybeSingle: async () => ({ data: { inner_pages_only: state.innerOnly } }),
    };
    return { from: () => q };
  },
}));
vi.mock("@/lib/ads/serve", () => ({
  isAdFormat: () => true,
  serveAd: async () => {
    state.served++;
    return { impressionId: "i", html: "<a>", clickUrl: "c", creative: { format: "text_link" }, media: "static" };
  },
}));
vi.mock("@/lib/tracker/geo", () => ({ clientIpFromHeaders: () => null, lookupGeo: async () => null }));

const isEntryPage = new Function(`${ENTRY_PAGE_SNIPPET}; return isEntryPage;`)() as (p: string, s: string) => boolean;

describe("isEntryPage", () => {
  it.each([["/", ""], ["", ""], ["/", "?utm_source=x&ref=y"], ["/pricing", ""], ["/Pricing/", "?plan=pro"], ["/premium", ""], ["/featured/", ""]])(
    "%s%s is home or pricing", (p, s) => expect(isEntryPage(p, s)).toBe(true));
  it.each([["/blog/pricing", ""], ["/pricing-guide", ""], ["/a", ""], ["/premium/x", ""], ["/", "?restaurant=12"]])(
    "%s%s is a content page", (p, s) => expect(isEntryPage(p, s)).toBe(false));
});

describe("/api/ads/serve", () => {
  const call = async (q: string) => {
    const { GET } = await import("@/app/api/ads/serve/route");
    return (await GET(new NextRequest(`https://crawlproof.com/api/ads/serve?slot=s&format=text_link${q}`))).json();
  };
  beforeEach(() => Object.assign(state, { innerOnly: true, served: 0 }));
  it("serves nothing, and meters nothing, on an entry page of an inner-only slot", async () => {
    expect(await call("&entry=1")).toEqual({ ok: false });
    expect(state.served).toBe(0);
  });
  it("serves inner pages, and other publishers' home pages", async () => {
    expect((await call("")).ok).toBe(true);
    state.innerOnly = false;
    expect((await call("&entry=1")).ok).toBe(true);
  });
});
