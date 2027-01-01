// Puts the stats tag on new projects without being asked: when one of the
// owner's connected GitHub repos is plainly this site's source, open the same
// install pull request the Stats page would. Nothing is merged, and a project
// with no clear match is left for the owner to install by hand.

import type { GhRepo } from "@/lib/github/app";

export type AutoInstallProject = { id: string; url: string };

export function siteHost(url: string | null | undefined): string | null {
  if (!url?.trim()) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`);
    return u.hostname.toLowerCase().replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

/**
 * The one repo that is this site, or null. A repo counts when its homepage is
 * the site's address or its name is the domain. Two that count are no match:
 * a pull request on the wrong repo is worse than none. Pure.
 */
export function matchRepo<
  R extends Pick<GhRepo, "name" | "full_name" | "homepage" | "archived" | "fork">,
>(projectUrl: string, repos: readonly R[]): R | null {
  const host = siteHost(projectUrl);
  if (!host) return null;
  // A project for one page of a site is not the site.
  try {
    if (new URL(projectUrl).pathname.replace(/\/+$/, "")) return null;
  } catch {
    return null;
  }
  const live = [...new Map(repos.filter((r) => !r.archived && !r.fork).map((r) => [r.full_name, r])).values()];
  const named = live.filter((r) => r.name.toLowerCase().replace(/^www\./, "") === host);
  if (named.length > 0) return named.length === 1 ? named[0]! : null;
  const home = live.filter((r) => siteHost(r.homepage) === host);
  return home.length === 1 ? home[0]! : null;
}

/** True only when the live page was read and has no stats.js, for any project. */
async function untagged(url: string): Promise<boolean> {
  const { smartFetch } = await import("@/lib/onion");
  const res = await smartFetch(url, {
    headers: { accept: "text/html" },
    signal: AbortSignal.timeout(8000),
  });
  return res.ok && !(await res.text()).includes("crawlproof.com/stats.js");
}

/** Best effort, for `after()`: never throws, one repo at a time. */
export async function autoInstallTracker(userId: string, projects: AutoInstallProject[]): Promise<void> {
  try {
    const { env } = await import("@/lib/env");
    if (!env.githubAppId || !env.githubAppPrivateKey || projects.length === 0) return;
    const { serviceClient } = await import("@/lib/supabase/service");
    const { getOrMintInstallationToken } = await import("@/lib/github/installations");
    const { listInstallationRepos } = await import("@/lib/github/app");
    const { installTracker } = await import("@/lib/github/install-tracker");
    const svc = serviceClient();

    const { data: installs } = await svc
      .from("github_installations")
      .select("installation_id")
      .eq("user_id", userId)
      .is("removed_at", null)
      .is("suspended_at", null);
    const repos: (GhRepo & { installationId: number })[] = [];
    for (const { installation_id: installationId } of (installs ?? []) as { installation_id: number }[]) {
      try {
        const token = await getOrMintInstallationToken(installationId);
        for (const r of await listInstallationRepos(token)) repos.push({ ...r, installationId });
      } catch (err) {
        console.warn("[tracker auto-install] cannot list repos of installation", installationId, err);
      }
    }
    if (repos.length === 0) return;

    for (const project of projects) {
      const repo = matchRepo(project.url, repos);
      if (!repo) continue;
      const [owner, name] = repo.full_name.split("/") as [string, string];
      let runId: string | undefined;
      const finish = (patch: Record<string, unknown>) =>
        svc.from("project_pr_runs").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", runId!);
      try {
        // An existing tag may belong to another project; installTracker would
        // re-point it here. That is the owner's call, not a default.
        if (!(await untagged(project.url))) continue;
        // One open install PR per repo, whichever project asked for it.
        const { data: open, error } = await svc
          .from("project_pr_runs")
          .select("id")
          .eq("kind", "install_tracker")
          .eq("repo_owner", owner)
          .eq("repo_name", name)
          .in("status", ["queued", "running", "opened"])
          .limit(1);
        if (error || open?.length) continue;

        const { data: run } = await svc
          .from("project_pr_runs")
          .insert({
            project_id: project.id,
            owner_id: userId,
            kind: "install_tracker",
            installation_id: repo.installationId,
            repo_owner: owner,
            repo_name: name,
            status: "running",
          })
          .select("id")
          .single();
        if (!run) continue;
        runId = run.id as string;

        const token = await getOrMintInstallationToken(repo.installationId);
        const res = await installTracker({ token, owner, repo: name, projectId: project.id });
        await finish({
          status: res.status,
          pr_url: res.prUrl ?? null,
          pr_number: res.prNumber ?? null,
          branch_name: res.branch ?? null,
        });
        await svc.from("project_repos").upsert(
          {
            project_id: project.id,
            installation_id: repo.installationId,
            repo_owner: owner,
            repo_name: name,
            default_branch: repo.default_branch ?? null,
            added_by: userId,
          },
          { onConflict: "project_id,repo_owner,repo_name" },
        );
      } catch (err) {
        console.warn("[tracker auto-install] failed for", project.id, err);
        if (runId) await finish({ status: "failed", error: err instanceof Error ? err.message : String(err) });
      }
    }
  } catch (err) {
    console.warn("[tracker auto-install] failed", err);
  }
}
