// Feedback survey intake for the /feedback.js widget.
//
//   GET  /api/tracker/v1/feedback?site=<uuid>
//     -> { ok, enabled, question } — whether to show the survey on this site,
//        plus one random question to render. Public, no session.
//   POST /api/tracker/v1/feedback  { site, questionId, answer, other?, path?, url?, company? }
//     -> { ok } — records the answer and emails the project owner.
//
// Writes with the service role because visitors have no session. Spam defences
// mirror /api/careers/apply: a hidden honeypot field and a per-source hourly
// cap counted off a salted hash of the client IP.

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { serviceClient } from "@/lib/supabase/service";
import { clientIpFromHeaders } from "@/lib/tracker/geo";
import { hashIp } from "@/lib/rateLimit";
import { canonicalAnswer, findQuestion, pickQuestion } from "@/lib/feedback/questions";
import { notifyNewFeedbackResponse } from "@/lib/feedback/notify";

export const runtime = "nodejs";

// Responses allowed from one source per hour. A real visitor answers once; this
// only stops a scripted flood.
export const FEEDBACK_HOURLY_CAP = 12;

function corsHeaders(request: Request) {
  const origin = request.headers.get("origin");
  return {
    "access-control-allow-origin": origin ?? "*",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers":
      request.headers.get("access-control-request-headers") ?? "content-type",
    "access-control-max-age": "86400",
    "cache-control": "no-store",
    vary: "Origin",
  } as Record<string, string>;
}

export async function OPTIONS(request: NextRequest) {
  return new NextResponse(null, { status: 204, headers: corsHeaders(request) });
}

function fail(request: Request, error: string, status = 400) {
  return NextResponse.json({ ok: false, error }, { status, headers: corsHeaders(request) });
}

const siteSchema = z.string().uuid();

/** Is the survey module live for this project? Both flags must be on. */
async function surveyEnabled(site: string): Promise<boolean> {
  const { data } = await serviceClient()
    .from("projects")
    .select("feedback_enabled, tracker_enabled")
    .eq("id", site)
    .maybeSingle();
  const p = data as { feedback_enabled?: boolean; tracker_enabled?: boolean } | null;
  return !!p && p.tracker_enabled === true && p.feedback_enabled !== false;
}

export async function GET(request: NextRequest) {
  const site = request.nextUrl.searchParams.get("site") ?? "";
  if (!siteSchema.safeParse(site).success) return fail(request, "Invalid site.");

  if (!(await surveyEnabled(site))) {
    return NextResponse.json({ ok: true, enabled: false }, { headers: corsHeaders(request) });
  }
  const q = pickQuestion();
  return NextResponse.json(
    { ok: true, enabled: true, question: { id: q.id, prompt: q.prompt, options: q.options } },
    { headers: corsHeaders(request) },
  );
}

const postSchema = z.object({
  site: z.string().uuid(),
  questionId: z.string().min(1).max(64),
  answer: z.string().min(1).max(200),
  other: z.string().max(2000).nullable().optional(),
  path: z.string().max(2048).nullable().optional(),
  url: z.string().max(2048).nullable().optional(),
  // Honeypot: named to look worth filling to a bot; humans never see it.
  company: z.string().max(200).nullable().optional(),
});

export async function POST(request: NextRequest) {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return fail(request, "Invalid request.");
  }
  const parsed = postSchema.safeParse(raw);
  if (!parsed.success) return fail(request, "Check the form and try again.");
  const body = parsed.data;

  // Honeypot tripped: answer as we would on success so the filler gets no
  // signal to adapt. Nothing is written.
  if (body.company && body.company.trim()) {
    return NextResponse.json({ ok: true }, { headers: corsHeaders(request) });
  }

  const question = findQuestion(body.questionId);
  if (!question) return fail(request, "Unknown question.");
  const canon = canonicalAnswer(body.questionId, body.answer, body.other);
  if (!canon) return fail(request, "Pick an answer.");

  const supabase = serviceClient();
  const ipHash = hashIp(clientIpFromHeaders(request.headers));

  // Per-source hourly cap, counted before the write path so a flood is cheap.
  const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const { count } = await supabase
    .from("feedback_responses")
    .select("id", { count: "exact", head: true })
    .eq("ip_hash", ipHash)
    .gte("created_at", since);
  if ((count ?? 0) >= FEEDBACK_HOURLY_CAP) {
    return fail(request, "Too many responses from here. Try again later.", 429);
  }

  // A stale widget must not keep posting to a project that turned the module off.
  if (!(await surveyEnabled(body.site))) {
    return fail(request, "Feedback is not being collected on this site.", 410);
  }

  const { error } = await supabase.from("feedback_responses").insert({
    project_id: body.site,
    question_id: body.questionId,
    question_prompt: question.prompt,
    answer: canon.answer,
    other_text: canon.other,
    path: body.path?.slice(0, 2048) ?? null,
    source_url: body.url?.slice(0, 2048) ?? null,
    referrer: request.headers.get("referer")?.slice(0, 2048) ?? null,
    user_agent: request.headers.get("user-agent")?.slice(0, 500) ?? null,
    ip_hash: ipHash,
  });
  if (error) {
    return fail(request, "Could not submit right now. Try again shortly.", 500);
  }

  // The visitor is done either way — a mail failure must not surface to them.
  await notifyNewFeedbackResponse({
    projectId: body.site,
    questionPrompt: question.prompt,
    answer: canon.answer,
    otherText: canon.other,
    path: body.path ?? body.url ?? null,
  });

  return NextResponse.json({ ok: true }, { headers: corsHeaders(request) });
}
