import { describe, expect, it } from "vitest";
import { POST } from "@/app/mcp/route";
import { POST as legacy } from "@/app/api/mcp/route";
import { protectedResourceMetadata, siteOrigin } from "@/lib/mcp-oauth";

const init = () => ({
  method: "POST",
  headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
});

describe("the MCP server is at /mcp, and /api/mcp still answers", () => {
  it.each([["/mcp", POST], ["/api/mcp", legacy]] as const)("%s starts sign-in as its own resource", async (path, handler) => {
    const res = await handler(new Request(`${siteOrigin()}${path}`, init()));
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(`${siteOrigin()}/.well-known/oauth-protected-resource${path}"`);
    expect(protectedResourceMetadata(undefined, path).resource).toBe(`${siteOrigin()}${path}`);
  });
});
