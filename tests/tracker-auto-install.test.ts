import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { matchRepo } from "@/lib/tracker/autoInstall";

const repo = (full_name: string, extra: Record<string, unknown> = {}) => ({
  name: full_name.split("/")[1]!, full_name, ...extra,
});

describe("matchRepo", () => {
  it("matches a repo named after the domain, or whose homepage is the site", () => {
    expect(matchRepo("https://www.acme.com/", [repo("o/acme.com"), repo("o/x")])?.full_name).toBe("o/acme.com");
    expect(matchRepo("https://acme.com", [repo("o/web", { homepage: "https://acme.com/" })])?.full_name).toBe("o/web");
  });
  it("prefers the name over a homepage many repos share", () => {
    const repos = [repo("o/acme.com"), repo("o/cli", { homepage: "https://acme.com" })];
    expect(matchRepo("https://acme.com", repos)?.full_name).toBe("o/acme.com");
  });
  it("does not guess", () => {
    const home = { homepage: "acme.com" };
    expect(matchRepo("https://acme.com", [repo("o/a", home), repo("o/b", home)])).toBeNull();
    expect(matchRepo("https://acme.com", [repo("a/acme.com"), repo("b/acme.com")])).toBeNull();
    expect(matchRepo("https://acme.com", [repo("o/acme"), repo("o/c", { homepage: "" })])).toBeNull();
    expect(matchRepo("https://acme.com/blog", [repo("o/acme.com")])).toBeNull();
    expect(matchRepo("https://acme.com", [repo("o/acme.com", { fork: true })])).toBeNull();
    expect(matchRepo("https://acme.com", [repo("o/acme.com", { archived: true })])).toBeNull();
  });
  it("counts a repo seen through two installations once", () => {
    expect(matchRepo("https://acme.com", [repo("o/acme.com"), repo("o/acme.com")])).not.toBeNull();
  });
});

it("turns stats on by default without undoing an owner's choice", () => {
  const sql = readFileSync("supabase/migrations/20270101150000_tracker_on_by_default.sql", "utf8");
  expect(sql).toMatch(/tracker_enabled set default true/);
  expect(sql).toMatch(/where not tracker_enabled\s+and tracker_enabled_at is null/);
});
