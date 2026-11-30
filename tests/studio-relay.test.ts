import { describe, expect, it } from "vitest";
import { relayStudio, studioCookies, upstreamUrl } from "@/lib/studio-relay";

describe("studio relay", () => {
  it("keeps only the studio's cookies", () => {
    expect(studioCookies("sb-access=secret; myna_studio=mst_1; other=x; myna_studio_oauth=s.m")).toBe("myna_studio=mst_1; myna_studio_oauth=s.m");
    expect(studioCookies(null)).toBe("");
  });

  it("maps /studio paths onto the studio and drops dot segments", () => {
    expect(upstreamUrl("https://mynaposter.com/", [], "")).toBe("https://mynaposter.com/studio/");
    expect(upstreamUrl("https://mynaposter.com", ["api", "auth", "callback"], "?code=a&state=b")).toBe("https://mynaposter.com/studio/api/auth/callback?code=a&state=b");
    expect(upstreamUrl("https://mynaposter.com", ["..", "api", "v1", "accounts"], "")).toBe("https://mynaposter.com/studio/api/v1/accounts");
  });

  it("names crawlproof.com as the origin, forwards the write header, and returns Set-Cookie and Location", async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const fake = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      const h = new Headers({ "content-type": "application/json", location: "https://c0mpute.com/oauth/authorize?x=1", "x-secret-internal": "no" });
      h.append("set-cookie", "myna_studio_oauth=abc; Path=/studio; HttpOnly");
      return new Response(null, { status: 302, headers: h });
    }) as unknown as typeof fetch;
    const req = new Request("https://crawlproof.com/studio/api/auth/start?invite=msi_x", {
      headers: { cookie: "sb=1; myna_studio=mst_1", "x-studio": "1", accept: "application/json" },
    });
    const res = await relayStudio(req, ["api", "auth", "start"], fake);
    expect(seen!.url).toBe("https://mynaposter.com/studio/api/auth/start?invite=msi_x");
    const sent = new Headers(seen!.init.headers);
    expect(sent.get("x-studio-origin")).toBe("https://crawlproof.com");
    expect(sent.get("x-studio")).toBe("1");
    expect(sent.get("cookie")).toBe("myna_studio=mst_1");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("c0mpute.com");
    expect(res.headers.get("set-cookie")).toContain("myna_studio_oauth=abc");
    expect(res.headers.get("x-secret-internal")).toBeNull();
  });

  it("says so when the studio is down", async () => {
    const down = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    const res = await relayStudio(new Request("https://crawlproof.com/studio"), [], down);
    expect(res.status).toBe(502);
  });
});
