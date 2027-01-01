"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { serviceClient } from "@/lib/supabase/service";
import { requireProjectAccess } from "@/lib/lx/currentSite";
import { forgetProject } from "@/lib/conversions/http";
import { resetSnapshot } from "@/lib/conversions/config";

type Result = { ok: true } | { ok: false; error: string };
const fail = (error: string): Result => ({ ok: false, error });

/** The project's own switch. Off stops offers and optional counting, not sales already made. */
export async function setConversionsEnabled(input: { projectId: string; enabled: boolean }): Promise<Result> {
  const a = await requireProjectAccess(input.projectId);
  if (!a.ok) return fail(a.error);
  const { error } = await a.supabase.from("projects")
    .update({ conversions_enabled: input.enabled, ...(input.enabled ? { conversions_enabled_at: new Date().toISOString() } : {}) })
    .eq("id", input.projectId);
  if (error) return fail(error.message);
  forgetProject(input.projectId);
  revalidatePath(`/dashboard/projects/${input.projectId}/stats/conversions`);
  return { ok: true };
}

async function operator(): Promise<string | null> {
  const db = await createClient();
  const { data: { user } } = await db.auth.getUser();
  if (!user) return null;
  const { data } = await db.from("profiles").select("is_admin").eq("id", user.id).maybeSingle();
  return data?.is_admin ? user.id : null;
}
async function audit(actor: string, action: string, target: string, before: unknown, after: unknown, reason: string) {
  const { error } = await serviceClient().from("cv_audit").insert({ actor, action, target, before, after, reason });
  if (error) throw new Error(error.message);
}
const why = z.string().trim().min(3, "Say why, in a few words.").max(300);
const done = (): Result => { resetSnapshot(); revalidatePath("/dashboard/admin/conversions"); return { ok: true }; };

const pauseInput = z.object({ scope: z.enum(["global", "host", "offer", "partner", "program", "rail"]), key: z.string().trim().min(1).max(200), paused: z.boolean(), reason: why });
/** Stops new offers and referrals for one thing, or everything. Promises already made are kept. */
export async function setPaused(input: z.input<typeof pauseInput>): Promise<Result> {
  const actor = await operator();
  if (!actor) return fail("Admin only.");
  const p = pauseInput.safeParse(input);
  if (!p.success) return fail(p.error.issues[0].message);
  const { scope, key, paused, reason } = p.data, db = serviceClient(), k = scope === "global" ? "*" : key;
  const { data: before } = await db.from("cv_controls").select("paused, reason").eq("scope", scope).eq("key", k).maybeSingle();
  await audit(actor, paused ? "pause" : "resume", `${scope}:${k}`, before, { paused }, reason);
  const { error } = await db.from("cv_controls").upsert({ scope, key: k, paused, reason, updated_by: actor, updated_at: new Date().toISOString() });
  return error ? fail(error.message) : done();
}

const hostInput = z.object({ host: z.string().max(253), mode: z.enum(["off", "observe", "pilot", "expand"]), reason: why });
export async function setHostMode(input: z.input<typeof hostInput>): Promise<Result> {
  const actor = await operator();
  if (!actor) return fail("Admin only.");
  const p = hostInput.safeParse(input);
  if (!p.success) return fail(p.error.issues[0].message);
  const db = serviceClient();
  const { data: h } = await db.from("cv_hosts").select("mode, sensitive, enrolled, verified_at").eq("host", p.data.host).maybeSingle();
  if (!h) return fail("No such host.");
  if (p.data.mode !== "off" && p.data.mode !== "observe" && (h.sensitive || !h.enrolled || !h.verified_at)) return fail("Only an enrolled, verified host that is not marked sensitive can show offers.");
  await audit(actor, "host.mode", p.data.host, { mode: h.mode }, { mode: p.data.mode }, p.data.reason);
  const { error } = await db.from("cv_hosts").update({ mode: p.data.mode, updated_at: new Date().toISOString() }).eq("host", p.data.host);
  return error ? fail(error.message) : done();
}

const cents = z.number().int().min(0).max(10_000_000);
const programInput = z.object({
  id: z.string().max(60), status: z.enum(["draft", "active", "paused", "ended"]),
  budget_cents: cents, daily_cents: cents, monthly_cents: cents, per_referrer_cents: cents, reason: why,
});
/** The budget is the sign-off: a program with none promises nothing. */
export async function setProgram(input: z.input<typeof programInput>): Promise<Result> {
  const actor = await operator();
  if (!actor) return fail("Admin only.");
  const p = programInput.safeParse(input);
  if (!p.success) return fail(p.error.issues[0].message);
  const { id, reason, ...next } = p.data, db = serviceClient();
  const { data: before } = await db.from("cv_programs").select("status, budget_cents, daily_cents, monthly_cents, per_referrer_cents, reward_cents").eq("id", id).maybeSingle();
  if (!before) return fail("No such program.");
  if (next.status === "active" && Math.min(next.budget_cents, next.daily_cents, next.monthly_cents, next.per_referrer_cents) < (before.reward_cents as number))
    return fail("Every cap must cover at least one reward before the program can be active.");
  await audit(actor, "program", id, before, next, reason);
  const { error } = await db.from("cv_programs").update({ ...next, updated_at: new Date().toISOString() }).eq("id", id);
  return error ? fail(error.message) : done();
}

const reviewInput = z.object({ kind: z.enum(["reward", "cashback"]), id: z.guid(), approve: z.boolean(), reason: why });
export async function review(input: z.input<typeof reviewInput>): Promise<Result> {
  const actor = await operator();
  if (!actor) return fail("Admin only.");
  const p = reviewInput.safeParse(input);
  if (!p.success) return fail(p.error.issues[0].message);
  const { data, error } = await serviceClient().rpc(p.data.kind === "reward" ? "cv_review_reward" : "cv_aff_review", {
    [p.data.kind === "reward" ? "p_reward" : "p_claim"]: p.data.id, p_approve: p.data.approve, p_actor: actor, p_reason: p.data.reason,
  });
  if (error) return fail(error.message);
  return data ? done() : fail("That one is no longer waiting for a decision.");
}
