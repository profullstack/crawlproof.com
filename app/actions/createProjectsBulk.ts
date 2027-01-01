"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { chunk, selectAll } from "@/lib/supabase/inChunks";
import { isAllowedTargetUrl } from "@/lib/rateLimit";
import { getOrCreateDefaultOrg } from "@/lib/orgs";
import { autoInstallTracker } from "@/lib/tracker/autoInstall";
import {
  BULK_MAX,
  BULK_MAX_CHARS,
  isBulkSchedule,
  parseSiteList,
  siteKey,
  siteName,
  staggeredRun,
  type BulkSchedule,
} from "@/lib/projects/bulkList";

export type BulkCreateResult =
  | {
      ok: true;
      created: { id: string; name: string; url: string }[];
      /** Already a project of this account; left as it was. */
      existing: string[];
      rejected: { site: string; reason: string }[];
    }
  | { ok: false; error: string };

/**
 * Create one project per site in a pasted list. Sites the account already has
 * are skipped, so sending the same list twice is safe. Logos are left to the
 * dashboard, which fetches a few per visit.
 */
export async function createProjectsBulk(input: {
  text: string;
  schedule: BulkSchedule;
}): Promise<BulkCreateResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not authenticated." };

  if (typeof input.text !== "string" || !isBulkSchedule(input.schedule)) {
    return { ok: false, error: "Invalid request." };
  }
  if (input.text.length > BULK_MAX_CHARS) return { ok: false, error: "That list is too long." };
  const { sites, unreadable } = parseSiteList(input.text);
  if (sites.length === 0) return { ok: false, error: "No domains or URLs found in that list." };
  if (sites.length > BULK_MAX) {
    return {
      ok: false,
      error: `That list has ${sites.length} sites. Submit up to ${BULK_MAX} at a time.`,
    };
  }

  const org = await getOrCreateDefaultOrg({ userId: user.id, email: user.email });

  const { data: mine, error: mineError } = await selectAll<{ id: string; url: string }>(
    (after, limit) => {
      let q = supabase.from("projects").select("id,url").eq("owner_id", user.id);
      if (after) q = q.gt("id", after);
      return q.order("id").limit(limit);
    },
  );
  if (mineError || !mine) {
    return { ok: false, error: "Could not read your existing projects. Nothing was created." };
  }
  const have = new Set(mine.map((p) => siteKey(p.url)));

  const existing: string[] = [];
  const rejected = unreadable.map((site) => ({ site, reason: "No domain or URL on this line." }));
  const wanted: string[] = [];
  for (const site of sites) {
    const check = isAllowedTargetUrl(site);
    if (!check.ok) {
      rejected.push({ site, reason: check.reason });
      continue;
    }
    // Again on the cleaned URL: tracking parameters are gone from it.
    const key = siteKey(check.url);
    if (have.has(key)) {
      existing.push(site);
      continue;
    }
    have.add(key);
    wanted.push(check.url);
  }

  const now = Date.now();
  const rows = wanted.map((url, i) => ({
    owner_id: user.id,
    ...(org.id ? { organization_id: org.id } : {}),
    name: siteName(url),
    url,
    schedule: input.schedule,
    next_run_at: staggeredRun(input.schedule, i, wanted.length, now),
  }));

  const created: { id: string; name: string; url: string }[] = [];
  for (const part of chunk(rows, 100)) {
    const { data, error } = await supabase.from("projects").insert(part).select("id,name,url");
    if (error || !data) {
      // An insert is all or nothing, so this part has none of its sites.
      console.error("[bulk projects] insert failed:", error?.message);
      for (const r of part) rejected.push({ site: r.url, reason: "Could not be saved. Try again." });
      continue;
    }
    created.push(...data);
  }

  if (created.length > 0) {
    revalidatePath("/dashboard");
    after(() => autoInstallTracker(user.id, created));
  }
  return { ok: true, created, existing, rejected };
}
