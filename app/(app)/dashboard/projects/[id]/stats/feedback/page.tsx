import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { QUESTIONS, OTHER, findQuestion } from "@/lib/feedback/questions";
import { StatsSubnav } from "../stats-subnav";
import { FeedbackToggle } from "../feedback-toggle";

type ResponseRow = {
  question_id: string;
  answer: string;
  other_text: string | null;
  path: string | null;
  created_at: string;
};

type Tally = { total: number; counts: Record<string, number> };

function timeAgo(iso: string): string {
  const d = Date.now() - new Date(iso).getTime();
  const m = Math.round(d / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

export default async function FeedbackPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const supabase = await createClient();

  const { data: project } = await supabase
    .from("projects")
    .select("id, name, tracker_enabled, feedback_enabled")
    .eq("id", id)
    .maybeSingle();
  if (!project) notFound();

  const p = project as {
    id: string;
    name: string;
    tracker_enabled?: boolean;
    feedback_enabled?: boolean;
  };
  const trackerEnabled = !!p.tracker_enabled;
  const feedbackEnabled = p.feedback_enabled !== false;

  const { data } = await supabase
    .from("feedback_responses")
    .select("question_id, answer, other_text, path, created_at")
    .eq("project_id", id)
    .order("created_at", { ascending: false })
    .limit(2000);
  const rows = (data ?? []) as ResponseRow[];

  // Aggregate: per question, total + count per answer; collect recent "Other" notes.
  const byQuestion = new Map<string, Tally>();
  const otherNotes: { prompt: string; text: string; path: string | null; created_at: string }[] = [];
  for (const r of rows) {
    const t = byQuestion.get(r.question_id) ?? { total: 0, counts: {} };
    t.total += 1;
    t.counts[r.answer] = (t.counts[r.answer] ?? 0) + 1;
    byQuestion.set(r.question_id, t);
    if (r.answer === OTHER && r.other_text && otherNotes.length < 50) {
      otherNotes.push({
        prompt: findQuestion(r.question_id)?.prompt ?? r.question_id,
        text: r.other_text,
        path: r.path,
        created_at: r.created_at,
      });
    }
  }

  // Questions that have at least one response, most answered first. Keep each
  // question's configured option order from the pool for a stable layout.
  const answered = QUESTIONS.map((q) => ({ q, tally: byQuestion.get(q.id) }))
    .filter((x): x is { q: (typeof QUESTIONS)[number]; tally: Tally } => !!x.tally && x.tally.total > 0)
    .sort((a, b) => b.tally.total - a.tally.total);

  const totalAnswers = rows.length;

  return (
    <div className="space-y-6">
      <StatsSubnav projectId={id} />

      <section className="card p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h1 className="text-lg font-semibold">Feedback survey</h1>
            <p className="text-sm text-[var(--color-muted)]">
              {feedbackEnabled
                ? "On — visitors on your site see one quick question at a time; answers land here and in your email."
                : "Off — turn it on to start collecting answers through the snippet you already installed."}
              {!trackerEnabled && " Install the stats tracker first — the survey loads through it."}
            </p>
          </div>
          <FeedbackToggle projectId={id} initialEnabled={feedbackEnabled} />
        </div>
      </section>

      {totalAnswers === 0 ? (
        <div className="card p-6 text-center">
          <p className="text-sm text-[var(--color-muted)]">
            No answers yet. Once the survey is live on your site, responses show up here —
            counts per question plus any “Other” notes people type.
          </p>
        </div>
      ) : (
        <>
          <p className="text-sm text-[var(--color-muted)]">
            {totalAnswers.toLocaleString()} answer{totalAnswers === 1 ? "" : "s"} collected
            {rows.length === 2000 ? " (showing the most recent 2,000)" : ""}.
          </p>

          {answered.map(({ q, tally }) => {
            const rowsForQ = [
              ...q.options.map((opt) => ({ label: opt, n: tally.counts[opt] ?? 0 })),
              { label: "Other", n: tally.counts[OTHER] ?? 0 },
            ].filter((r) => r.n > 0 || q.options.includes(r.label));
            return (
              <section key={q.id} className="card p-4 space-y-3">
                <div className="flex items-baseline justify-between gap-2">
                  <h2 className="font-semibold">{q.prompt}</h2>
                  <span className="text-xs text-[var(--color-muted)]">{tally.total} answered</span>
                </div>
                <div className="space-y-2">
                  {rowsForQ.map((r) => {
                    const pct = tally.total ? Math.round((r.n / tally.total) * 100) : 0;
                    return (
                      <div key={r.label} className="text-sm">
                        <div className="flex justify-between gap-2">
                          <span>{r.label}</span>
                          <span className="text-[var(--color-muted)]">
                            {r.n} · {pct}%
                          </span>
                        </div>
                        <div className="mt-1 h-2 rounded bg-[var(--color-bg)]">
                          <div
                            className="h-2 rounded bg-indigo-500"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}

          {otherNotes.length > 0 && (
            <section className="card p-4 space-y-3">
              <h2 className="font-semibold">“Other” responses</h2>
              <ul className="space-y-2">
                {otherNotes.map((o, i) => (
                  <li key={i} className="text-sm border-b border-[var(--color-border)] pb-2 last:border-0">
                    <p>{o.text}</p>
                    <p className="mt-0.5 text-xs text-[var(--color-muted)]">
                      {o.prompt}
                      {o.path ? ` · ${o.path}` : ""} · {timeAgo(o.created_at)}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
