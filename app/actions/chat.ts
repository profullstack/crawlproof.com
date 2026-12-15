"use server";

import { revalidatePath } from "next/cache";
import { requireProjectAccess } from "@/lib/lx/currentSite";
import { normalizePhone } from "@/lib/chat/sms";

type Result = { ok: true } | { ok: false; error: string };

export type ChatSettingsInput = {
  projectId: string;
  enabled: boolean;
  title: string;
  greeting: string;
  about: string;
  humanPhone: string;
  accent: string;
  position: "right" | "left";
};

// Save the AI chat plugin. Like careers and WebMCP it rides on the stats
// tracker, so turning it on without the tracker would do nothing; we say so.
export async function saveChatSettings(input: ChatSettingsInput): Promise<Result> {
  const access = await requireProjectAccess(input.projectId);
  if (!access.ok) return { ok: false, error: access.error };

  const { data: project } = await access.supabase
    .from("projects")
    .select("tracker_enabled, chat_enabled")
    .eq("id", input.projectId)
    .maybeSingle();
  if (input.enabled && !project?.tracker_enabled) {
    return { ok: false, error: "Enable the stats tracker first. The chat plugin loads through it." };
  }

  let phone: string | null = null;
  if (input.humanPhone.trim()) {
    phone = normalizePhone(input.humanPhone);
    if (!phone) return { ok: false, error: "The human's phone must be a full number, e.g. +14085550100." };
  }
  const accent = input.accent.trim();
  if (accent && !/^#[0-9a-f]{3,8}$/i.test(accent)) {
    return { ok: false, error: "Accent must be a hex color like #4f46e5." };
  }

  const patch: Record<string, unknown> = {
    chat_enabled: input.enabled,
    chat_config: {
      title: input.title.trim().slice(0, 60),
      greeting: input.greeting.trim().slice(0, 400),
      accent,
      position: input.position === "left" ? "left" : "right",
    },
    chat_about: input.about.trim().slice(0, 4000) || null,
    chat_human_phone: phone,
  };
  if (input.enabled && !project?.chat_enabled) patch.chat_enabled_at = new Date().toISOString();

  const { error } = await access.supabase.from("projects").update(patch).eq("id", input.projectId);
  if (error) return { ok: false, error: error.message };

  revalidatePath(`/dashboard/projects/${input.projectId}/stats`);
  revalidatePath(`/dashboard/projects/${input.projectId}/chat`);
  return { ok: true };
}

/** Reply to a visitor from the dashboard inbox (same effect as an SMS reply). */
export async function replyToChat(input: { projectId: string; conversationId: string; body: string }): Promise<Result> {
  const access = await requireProjectAccess(input.projectId);
  if (!access.ok) return { ok: false, error: access.error };
  const body = input.body.trim();
  if (!body) return { ok: false, error: "Type a reply." };
  const { db, addMessage, setStatus } = await import("@/lib/chat/store");
  const { data: c } = await db()
    .from("chat_conversations")
    .select("id, status")
    .eq("id", input.conversationId)
    .eq("project_id", input.projectId)
    .maybeSingle();
  if (!c) return { ok: false, error: "Conversation not found." };
  if (c.status === "closed") return { ok: false, error: "That conversation is closed." };
  if (c.status !== "human") await setStatus(c.id, { status: "human" });
  await addMessage(c.id, "human", body, "dashboard");
  revalidatePath(`/dashboard/projects/${input.projectId}/chat`);
  return { ok: true };
}
