// Apply a CrawlProof audit fix as a GitHub pull request. Paused: the agent that
// explored a customer's repo and staged the change ran on a paid model, and a
// small open model is not trusted to write to other people's repos. What is
// left here is the prompt a user can read and copy, and the message they get.

interface FindingInput {
  check_key: string;
  title: string;
  detail: string | null;
  section: string;
  priority: number;
  evidence: unknown;
}

interface ApplyFixInput {
  token: string;
  owner: string;
  repo: string;
  finding: FindingInput;
  targetUrl: string;
  projectId?: string;
  auditId?: string;
  auditEngine?: string | null;
  /** Optional subdirectory hint (e.g. "apps/web") to start exploration in. */
  rootPath?: string;
  /** Full user-editable prompt for the fix agent. */
  prompt?: string;
  /** Legacy optional user guidance for this PR, such as brand naming rules. */
  userPrompt?: string;
  onProgress?: (message: string) => void | Promise<void>;
}

export interface ApplyFixResult {
  status: "opened" | "noop";
  prUrl?: string;
  prNumber?: number;
  branch?: string;
  changedPaths?: string[];
  detail: string;
}

/** Shown to the user, and nothing is charged: see the top of this file. */
export const APPLY_FIX_IS_PAUSED: boolean = true;
export const APPLY_FIX_PAUSED =
  "Automatic code fixes are paused. You were not charged. The finding still has the steps to fix it by hand.";

export const MAX_APPLY_FIX_PROMPT_LENGTH = 12_000;
export const MAX_LEGACY_FIX_PROMPT_LENGTH = 2_000;
export function buildApplyFixUserPrompt(input: {
  finding: FindingInput;
  targetUrl: string;
  defaultBranch?: string;
  projectId?: string;
  auditId?: string;
  auditEngine?: string | null;
  repoFullName?: string;
  rootPath?: string;
  /** Full edited prompt. When present, this is used exactly after trimming. */
  prompt?: string;
  /** Legacy short guidance folded into the generated default prompt. */
  userPrompt?: string;
}): string {
  const editedPrompt = input.prompt?.trim();
  if (editedPrompt) return editedPrompt;

  return buildDefaultApplyFixPrompt(input);
}

export function buildDefaultApplyFixPrompt(input: {
  finding: FindingInput;
  targetUrl: string;
  defaultBranch?: string;
  projectId?: string;
  auditId?: string;
  auditEngine?: string | null;
  repoFullName?: string;
  rootPath?: string;
  userPrompt?: string;
}): string {
  const evidence =
    input.finding.evidence == null
      ? "(none)"
      : JSON.stringify(input.finding.evidence, null, 2);
  const legacyGuidance = input.userPrompt?.trim();
  const contextLines = [
    `Target site: ${input.targetUrl}`,
    input.projectId ? `Project ID: ${input.projectId}` : null,
    input.auditId ? `Audit ID: ${input.auditId}` : null,
    input.auditEngine ? `Audit engine: ${input.auditEngine}` : null,
    input.repoFullName ? `Repository: ${input.repoFullName}` : null,
    input.defaultBranch ? `Default branch: ${input.defaultBranch}` : null,
    input.rootPath
      ? `Repository root hint: the site code likely lives under \`${input.rootPath}\`; start exploration there.`
      : null,
  ].filter(Boolean);

  return `You are CrawlProof's automated GitHub PR fixer for one approved AEO audit finding.

Goal:
Open one minimal, reviewable pull request that fixes the specific finding below for the target site. Make only the code changes required to address this finding. Preserve the application's existing framework conventions, formatting, naming, and architecture.

Context:
${contextLines.map((line) => `- ${line}`).join("\n")}

Audit finding to fix:
- Check key: ${input.finding.check_key}
- Section: ${input.finding.section}
- Priority: ${input.finding.priority}
- Title: ${input.finding.title}
- Detail: ${input.finding.detail ?? "(none)"}
- Evidence:
\`\`\`json
${evidence}
\`\`\`
${legacyGuidance ? `\nAdditional user guidance for this PR:\n${legacyGuidance}\n` : ""}
Instructions:
1. Explore the repository before editing. Identify the app framework, routing/layout files, metadata/schema helpers, config files, and any existing SEO/AEO patterns relevant to this finding.
2. Fix the root cause when it is represented in code. Do not paper over the issue with unrelated copy, broad refactors, or cosmetic changes.
3. Keep the patch surgical. Avoid touching generated files, vendored files, lockfiles, build outputs, unrelated tests, or unrelated formatting.
4. Prefer established project utilities and patterns over adding new dependencies or one-off abstractions.
5. If the finding requires content or metadata, use clear production-ready values inferred from the site and existing code. Do not invent unverifiable claims.
6. If the finding cannot be fixed from this repository, explain exactly why and change nothing.
7. When the fix is ready, open one pull request with a concise summary.`;
}

/** Always refuses, for as long as fixes are paused. */
export async function applyFix(_input: ApplyFixInput): Promise<ApplyFixResult> {
  throw new Error(APPLY_FIX_PAUSED);
}
