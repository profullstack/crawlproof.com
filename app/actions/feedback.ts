"use server";

import { revalidatePath } from "next/cache";
import { requireProjectAccess } from "@/lib/lx/currentSite";

type Ok<T = undefined> = { ok: true } & (T extends undefined ? {} : T);
type Err = { ok: false; error: string };

// Flip the feedback-survey module on/off. It rides on the stats tracker, so
// enabling it without the tracker installed would show nothing — we say so
// rather than silently succeeding. Unlike careers, it defaults ON.
export async function setFeedbackEnabled(input: {
  projectId: string;
  enabled: boolean;
}): Promise<Ok<{ enabled: boolean }> | Err> {
  const access = await requireProjectAccess(input.projectId);
  if (!access.ok) return { ok: false, error: access.error };

  if (input.enabled) {
    const { data: project } = await access.supabase
      .from("projects")
      .select("tracker_enabled")
      .eq("id", input.projectId)
      .maybeSingle();
    if (!project?.tracker_enabled) {
      return {
        ok: false,
        error: "Enable the stats tracker first — the feedback survey loads through it.",
      };
    }
  }

  const patch: Record<string, unknown> = { feedback_enabled: input.enabled };
  if (input.enabled) patch.feedback_enabled_at = new Date().toISOString();

  const { error } = await access.supabase
    .from("projects")
    .update(patch)
    .eq("id", input.projectId);
  if (error) return { ok: false, error: error.message };

  revalidatePath(`/dashboard/projects/${input.projectId}/stats`);
  return { ok: true, enabled: input.enabled };
}
