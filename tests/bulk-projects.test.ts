import { beforeEach, describe, expect, it, vi } from "vitest";
import { BULK_MAX, parseSiteList, siteKey, siteName, staggeredRun } from "@/lib/projects/bulkList";

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({
  user: { id: "u1", email: "a@example.com" } as { id: string; email: string } | null,
  projects: [] as Record<string, unknown>[],
  inserts: [] as Record<string, unknown>[][],
  failInsert: -1,
  failRead: false,
}));

vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/orgs", () => ({ getOrCreateDefaultOrg: async () => ({ id: "org1" }) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: db.user } }) },
    from: () => {
      let after = "";
      let limit = 1000;
      let owner: unknown;
      const q = {
        select: () => q,
        eq: (_c: string, v: unknown) => ((owner = v), q),
        gt: (_c: string, v: string) => ((after = v), q),
        order: () => q,
        limit: (n: number) => ((limit = n), q),
        insert: (rows: Row[]) => ({
          select: async () => {
            db.inserts.push(rows);
            if (db.inserts.length - 1 === db.failInsert) return { data: null, error: { message: "boom" } };
            return { data: rows.map((r, i) => ({ id: `n${i}`, name: r.name, url: r.url })), error: null };
          },
        }),
        then: (ok: (v: unknown) => unknown) =>
          ok(
            db.failRead
              ? { data: null, error: { message: "down" } }
              : {
                  data: db.projects
                    .filter((p) => p.owner_id === owner && (p.id as string) > after)
                    .slice(0, limit),
                  error: null,
                },
          ),
      };
      return q;
    },
  }),
}));

const { createProjectsBulk } = await import("@/app/actions/createProjectsBulk");

describe("parseSiteList", () => {
  it("reads lines, commas, spaces, semicolons and Windows line ends", () => {
    expect(parseSiteList("a.com\r\nhttps://b.org/x, c.net;d.io\te.dev  f.co.uk").sites).toEqual([
      "a.com", "https://b.org/x", "c.net", "d.io", "e.dev", "f.co.uk",
    ]);
  });

  it("drops repeats: scheme, www, case, trailing slash and fragment do not count", () => {
    const r = parseSiteList("a.com\nhttps://www.A.com/\nhttp://a.com/#top\na.com/pricing");
    expect(r.sites).toEqual(["a.com", "a.com/pricing"]);
    expect(r.duplicates).toBe(2);
  });

  it("reads a CSV's first site per row, past its header and other columns", () => {
    const csv = '\uFEFFDomain,Company,Email,Score,LinkedIn\n"a.com","Acme, Inc.",x@mail.com,3.5,linkedin.com/acme\nb.com,Bee,,2,';
    const r = parseSiteList(csv, { firstPerLine: true });
    expect(r).toEqual({ sites: ["a.com", "b.com"], unreadable: [], duplicates: 0 });
  });

  it("reports lines with no site, not comments or blanks", () => {
    const r = parseSiteList("a.com\n\n# note\nnot a site\nme@mail.com\n3.5");
    expect(r.sites).toEqual(["a.com"]);
    expect(r.unreadable).toEqual(["not a site", "me@mail.com", "3.5"]);
  });

  it("accepts international names and ports", () => {
    expect(parseSiteList("münchen.de xn--e1afmkfd.xn--p1ai a.com:8443/x").sites).toHaveLength(3);
  });

  it("stays fast on a hostile line", () => {
    const start = Date.now();
    parseSiteList("a-".repeat(90_000) + "!");
    parseSiteList("a.".repeat(90_000) + "!");
    expect(Date.now() - start).toBeLessThan(1000);
  });
});

describe("names and keys", () => {
  it("names a project by domain, and by page when there is a path", () => {
    expect(siteName("https://www.a.com/")).toBe("a.com");
    expect(siteName("https://a.com/blog/")).toBe("a.com/blog");
    expect(siteKey("https://a.com/?p=1")).not.toBe(siteKey("https://a.com/?p=2"));
  });
});

describe("staggeredRun", () => {
  const H = 3600_000;
  it("keeps at most ten weekly sites due in any hour", () => {
    const at = Array.from({ length: 80 }, (_, i) => Date.parse(staggeredRun("weekly", i, 80, 0)!));
    expect(at[0]).toBe(7 * 24 * H);
    for (const t of at) expect(at.filter((x) => x >= t && x < t + H).length).toBeLessThanOrEqual(10);
  });
  it("fits a full daily list inside one day", () => {
    expect(Date.parse(staggeredRun("daily", BULK_MAX - 1, BULK_MAX, 0)!)).toBeLessThan(48 * H);
  });
  it("is null without a schedule", () => expect(staggeredRun("off", 3, 10)).toBeNull());
});

describe("createProjectsBulk", () => {
  beforeEach(() => {
    Object.assign(db, {
      user: { id: "u1", email: "a@example.com" }, projects: [], inserts: [], failInsert: -1, failRead: false,
    });
  });

  it("creates new sites in the org, skips ones already there, explains refusals", async () => {
    db.projects = [{ id: "p1", owner_id: "u1", url: "https://www.have.com/" }];
    const res = await createProjectsBulk({
      text: "new.com?utm_source=x\nhave.com\nhttp://localhost:3000\ngarbage",
      schedule: "off",
    });
    expect(res).toMatchObject({ ok: true, existing: ["have.com"] });
    if (!res.ok) return;
    expect(res.created.map((c) => c.name)).toEqual(["new.com"]);
    expect(res.rejected.map((r) => r.site).sort()).toEqual(["garbage", "http://localhost:3000"]);
    expect(db.inserts[0]![0]).toMatchObject({ owner_id: "u1", organization_id: "org1", next_run_at: null });
    expect(db.inserts[0]![0]!.url).not.toContain("utm_");
  });

  it("sees existing projects past the first page", async () => {
    db.projects = Array.from({ length: 700 }, (_, i) => ({
      id: String(i).padStart(4, "0"), owner_id: "u1", url: `https://s${i}.com/`,
    }));
    const res = await createProjectsBulk({ text: "s699.com", schedule: "off" });
    expect(res).toMatchObject({ ok: true, created: [], existing: ["s699.com"] });
    expect(db.inserts).toHaveLength(0);
  });

  it("names the sites of a part that failed and keeps the rest", async () => {
    db.failInsert = 1;
    const text = Array.from({ length: 250 }, (_, i) => `s${i}.com`).join("\n");
    const res = await createProjectsBulk({ text, schedule: "weekly" });
    if (!res.ok) throw new Error(res.error);
    expect(res.created).toHaveLength(150);
    expect(res.rejected).toHaveLength(100);
  });

  it("creates nothing when signed out, over the limit, or unable to read projects", async () => {
    const over = Array.from({ length: BULK_MAX + 1 }, (_, i) => `s${i}.com`).join("\n");
    expect((await createProjectsBulk({ text: over, schedule: "off" })).ok).toBe(false);
    db.failRead = true;
    expect((await createProjectsBulk({ text: "a.com", schedule: "off" })).ok).toBe(false);
    db.user = null;
    expect((await createProjectsBulk({ text: "a.com", schedule: "off" })).ok).toBe(false);
    expect(db.inserts).toHaveLength(0);
  });
});
