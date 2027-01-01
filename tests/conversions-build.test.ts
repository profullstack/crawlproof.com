import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { ASSET_CODE, ASSET_HASH } from "@/lib/conversions/asset.generated";
import { GET as statsJs } from "@/app/stats.js/route";
import { GET as asset } from "@/app/stats/conversions/[file]/route";
import { COVERAGE_COLUMNS, DISPOSITIONS, manifestProblems, mayEnrol, toCsv, type ManifestHost } from "@/lib/conversions/coverage";

const listed = readFileSync("ops/conversions/hosts.txt", "utf8").trim().split("\n");
const manifest = JSON.parse(readFileSync("ops/conversions/hosts.json", "utf8")) as ManifestHost[];
const offers = JSON.parse(readFileSync("ops/conversions/offers.json", "utf8")) as { id: string; hosts: string[]; routes: string[]; action_url: string }[];

describe("the browser files", () => {
  it("the committed module is what the source builds", () => {
    const out = execFileSync("node", ["--input-type=module", "-e", "import {buildAsset} from './packages/conversions/build.mjs'; process.stdout.write((await buildAsset()).hash)"], { encoding: "utf8" });
    expect(out, "run: node packages/conversions/build.mjs --asset-only").toBe(ASSET_HASH);
  }, 30_000);
  it("stay inside their size budgets", async () => {
    expect(gzipSync(ASSET_CODE).length).toBeLessThanOrEqual(20 * 1024);
    const all = await (await statsJs()).text();
    const a = all.indexOf("// Conversions plugin"), b = all.indexOf("function pageUrl()");
    expect(a).toBeGreaterThan(0);
    const without = all.slice(0, a) + all.slice(b);
    expect(gzipSync(all).length - gzipSync(without).length).toBeLessThanOrEqual(2 * 1024);
  });
  it("carry no eval, HTML sink, secret or third-party address", async () => {
    const all = ASSET_CODE + (await (await statsJs()).text());
    for (const bad of ["eval(", "new Function", "service_role", "CONVERSIONS_SECRET", "cdn.", "unpkg"]) expect(all, bad).not.toContain(bad);
    for (const bad of ["innerHTML", "insertAdjacentHTML", "document.write", "document.cookie"]) expect(ASSET_CODE, bad).not.toContain(bad);
  });
  it("the loader parses, and the module is served for a year under its own hash only", async () => {
    expect(() => new Function(ASSET_CODE)).not.toThrow();
    const text = await (await statsJs()).text();
    expect(() => new Function(text)).not.toThrow();
    const get = (file: string) => asset(new Request("https://c.test"), { params: Promise.resolve({ file }) });
    expect((await get(`v1.${ASSET_HASH}.js`)).headers.get("cache-control")).toContain("immutable");
    expect((await get("v1.000000000000.js")).headers.get("cache-control")).toBe("public, max-age=300");
    expect((await get("../../etc/passwd")).status).toBe(404);
  });
});

describe("the portfolio manifest", () => {
  it("classifies every listed host exactly once", () => {
    expect(listed).toHaveLength(242);
    expect(manifestProblems(listed, manifest)).toEqual([]);
  });
  it("notices a missing, doubled or new host", () => {
    expect(manifestProblems(listed, manifest.slice(1))).toHaveLength(1);
    expect(manifestProblems(listed, [...manifest, manifest[0]])).toHaveLength(1);
    expect(manifestProblems([...listed, "new.test"], manifest)).toEqual(["new.test: not classified in hosts.json"]);
  });
  it("never enrols private, sensitive, opted-out or alias hosts", () => {
    for (const host of ["webmail.pit.world", "talk.abortion.pit.world", "airdpx.com", "qrypt.chat", "specs.w3bs.org", "tleehealth.pwa.pit.world"]) expect(mayEnrol(manifest.find((h) => h.host === host)!), host).toBe(false);
  });
  it("offers only name reviewed hosts and routes that exist, and go to our own sites", () => {
    for (const o of offers) {
      for (const host of o.hosts) {
        const h = manifest.find((x) => x.host === host)!;
        expect(h.class).toBe("reviewed");
        for (const r of o.routes) expect(h.routes.map((x) => x.key)).toContain(r);
      }
      expect(listed).toContain(new URL(o.action_url).hostname);
    }
  });
  it("the coverage report has one row a host and only known dispositions", () => {
    const rows = readFileSync("ops/conversions/coverage.csv", "utf8").trim().split("\n").map((l) => [...l.matchAll(/("(?:[^"]|"")*"|[^,]*)(?:,|$)/g)].map((m) => m[1]));
    expect(rows[0].slice(0, COVERAGE_COLUMNS.length)).toEqual([...COVERAGE_COLUMNS]);
    expect(rows.slice(1).map((r) => r[0]).sort()).toEqual([...listed].sort());
    for (const r of rows.slice(1)) expect(DISPOSITIONS).toContain(r[COVERAGE_COLUMNS.indexOf("disposition")]);
  });
  it("a spreadsheet reads cells as text", () => expect(toCsv([{ host: "=1+1", repo: 'a"b,c' } as never])).toContain(`'=1+1,,,"a""b,c"`));
});
