// Notification for a new feedback-survey answer.
//
// Without it, answers pile up in the dashboard silently. Best-effort
// throughout: a mail failure must never turn a successfully-recorded answer
// into an error for the visitor.

import { env } from "@/lib/env";
import { sendFeedbackResponseEmail } from "@/lib/email";
import { serviceClient } from "@/lib/supabase/service";

export interface FeedbackNotice {
  projectId: string;
  questionPrompt: string;
  answer: string;
  otherText: string | null;
  path: string | null;
}

/**
 * Email the project owner that a visitor answered the survey. Resolves the
 * recipient from the owner's profile; returns quietly if mail isn't configured,
 * the owner has no address, or the send fails — the row is already written.
 */
export async function notifyNewFeedbackResponse(notice: FeedbackNotice): Promise<void> {
  try {
    const supabase = serviceClient();
    const { data: project } = await supabase
      .from("projects")
      .select("name, owner_id")
      .eq("id", notice.projectId)
      .maybeSingle();
    const ownerId = (project as { owner_id?: string } | null)?.owner_id;
    if (!ownerId) return;

    const { data: profile } = await supabase
      .from("profiles")
      .select("email")
      .eq("id", ownerId)
      .maybeSingle();
    const to = (profile as { email?: string | null } | null)?.email;
    if (!to) return;

    await sendFeedbackResponseEmail({
      to,
      projectName: (project as { name?: string } | null)?.name ?? "your site",
      question: notice.questionPrompt,
      answer: notice.answer,
      otherText: notice.otherText,
      path: notice.path,
      inboxUrl: `${env.siteUrl.replace(/\/+$/, "")}/dashboard/projects/${notice.projectId}/stats`,
    });
  } catch {
    // Swallowed on purpose — see the module comment.
  }
}
