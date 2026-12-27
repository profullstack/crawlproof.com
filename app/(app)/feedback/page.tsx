import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { QUESTIONS, OTHER } from "@/lib/feedback/questions";

// Cross-property feedback-survey rollup: every property's answers, per
// question, plus a grand total across all of them. The per-property breakdown
// lives on each project's Stats → Feedback page; this is the one place to read
// the whole account at a glance.
export const metadata = { title: "Feedback — all properties" };
export const dynamic = "force-dynamic";

// Feedback can pile up across many sites; cap the pull and say so if we hit it,
// same contract as the per-project page (which caps at 2,000 for one site).
const CAP = 5000;

type ResponseRow = {
  project_id: string;
  question_id: string;
  answer: string;
};

type Tally = { total: number; counts: Record<string, number> };

function emptyTally(): Tally {
  return { total: 0, counts: {} };
}

function addToTally(map: Map<string, Tally>, questionId: string, answer: string) {
  const t = map.get(questionId) ?? emptyTally();
  t.total += 1;
  t.counts[answer] = (t.counts[answer] ?? 0) + 1;
  map.set(questionId, t);
}

// Questions with at least one answer, most-answered first, keeping each
// question's configured option order from the pool for a stable layout.
function answeredQuestions(byQuestion: Map<string, Tally>) {
  return QUESTIONS.map((q) => ({ q, tally: byQuestion.get(q.id) }))
    .filter((x): x is { q: (typeof QUESTIONS)[number]; tally: Tally } => !!x.tally && x.tally.total > 0)
    .sort((a, b) => b.tally.total - a.tally.total);
}

function QuestionTally({ q, tally }: { q: (typeof QUESTIONS)[number]; tally: Tally }) {
  const rows = [
    ...q.options.map((opt) => ({ label: opt, n: tally.counts[opt] ?? 0 })),
    { label: OTHER, n: tally.counts[OTHER] ?? 0 },
  ].filter((r) => r.n > 0 || q.options.includes(r.label));
  return (
    <section className="card space-y-3 p-4">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="font-semibold">{q.prompt}</h3>
        <span className="text-xs text-[var(--color-muted)]">{tally.total} answered</span>
      </div>
      <div className="space-y-2">
        {rows.map((r) => {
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
                <div className="h-2 rounded bg-indigo-500" style={{ width: `${pct}%` }} />
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

export default async function GlobalFeedbackPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  // All of the owner's properties, so a property with no answers still shows.
  const { data: projectData } = await supabase
    .from("projects")
    .select("id, name, feedback_enabled")
    .eq("owner_id", user.id)
    .order("name", { ascending: true });
  const projects = (projectData ?? []) as { id: string; name: string | null; feedback_enabled: boolean | null }[];

  // Answers across every property the user can see (RLS scopes this to their
  // own + member projects); grouped in JS so it's one round trip.
  const { data: responseData } = await supabase
    .from("feedback_responses")
    .select("project_id, question_id, answer")
    .order("created_at", { ascending: false })
    .limit(CAP);
  const rows = (responseData ?? []) as ResponseRow[];
  const truncated = rows.length === CAP;

  // Per-property and grand-total aggregation.
  const perProject = new Map<string, { total: number; byQuestion: Map<string, Tally> }>();
  const grand = new Map<string, Tally>();
  const projectName = new Map<string, string>();
  const surveyOff = new Set<string>();
  for (const p of projects) {
    projectName.set(p.id, p.name || "Untitled property");
    if (p.feedback_enabled === false) surveyOff.add(p.id);
  }

  for (const r of rows) {
    const bucket = perProject.get(r.project_id) ?? { total: 0, byQuestion: new Map<string, Tally>() };
    bucket.total += 1;
    addToTally(bucket.byQuestion, r.question_id, r.answer);
    perProject.set(r.project_id, bucket);
    addToTally(grand, r.question_id, r.answer);
    // A response may belong to a shared/member project not in the owner list.
    if (!projectName.has(r.project_id)) projectName.set(r.project_id, "Shared property");
  }

  const totalAnswers = rows.length;

  // Order properties: those with answers first (most answered), then the rest.
  const ownerIds = projects.map((p) => p.id);
  const extraIds = [...perProject.keys()].filter((id) => !ownerIds.includes(id));
  const orderedIds = [...ownerIds, ...extraIds].sort((a, b) => {
    const ta = perProject.get(a)?.total ?? 0;
    const tb = perProject.get(b)?.total ?? 0;
    return tb - ta;
  });

  const propertiesWithAnswers = orderedIds.filter((id) => (perProject.get(id)?.total ?? 0) > 0).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl font-extrabold">Feedback — all properties</h1>
          <p className="mt-1 max-w-2xl text-[var(--color-muted)]">
            Every answer your visitors gave to the on-site feedback survey, broken down per property and totalled across
            all of them. Turn the survey on or off per property on each one&apos;s{" "}
            <span className="whitespace-nowrap">Stats → Feedback</span> page.
          </p>
        </div>
        <span className="badge" title="Across every property">
          {totalAnswers.toLocaleString()} answer{totalAnswers === 1 ? "" : "s"} · {propertiesWithAnswers} active
        </span>
      </div>

      {truncated && (
        <p className="card p-3 text-sm text-[var(--color-muted)]">
          Showing the most recent {CAP.toLocaleString()} answers across all properties.
        </p>
      )}

      {totalAnswers === 0 ? (
        <div className="card p-8 text-center">
          <p className="text-sm text-[var(--color-muted)]">
            No feedback yet. The survey rides the stats tracker you already installed — once it&apos;s live on a property
            and visitors start answering, their replies show up here per property and in your email.
          </p>
          {projects.length > 0 && (
            <p className="mt-3 text-sm">
              <Link href={`/dashboard/projects/${projects[0].id}/stats/feedback`} className="underline">
                Check a property&apos;s feedback settings →
              </Link>
            </p>
          )}
        </div>
      ) : (
        <>
          {/* Per-property results */}
          <div className="space-y-8">
            {orderedIds.map((id) => {
              const bucket = perProject.get(id);
              const name = projectName.get(id) ?? "Untitled property";
              const total = bucket?.total ?? 0;
              return (
                <div key={id} className="space-y-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--color-border)] pb-2">
                    <h2 className="flex items-center gap-2 text-xl font-bold">
                      {name}
                      {surveyOff.has(id) && <span className="badge text-xs font-normal">survey off</span>}
                    </h2>
                    <div className="flex items-center gap-3 text-sm text-[var(--color-muted)]">
                      <span>
                        {total.toLocaleString()} answer{total === 1 ? "" : "s"}
                      </span>
                      <Link href={`/dashboard/projects/${id}/stats/feedback`} className="underline">
                        Details →
                      </Link>
                    </div>
                  </div>
                  {total === 0 ? (
                    <p className="text-sm text-[var(--color-muted)]">No answers yet.</p>
                  ) : (
                    <div className="grid gap-4 lg:grid-cols-2">
                      {answeredQuestions(bucket!.byQuestion).map(({ q, tally }) => (
                        <QuestionTally key={q.id} q={q} tally={tally} />
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Grand total across all properties */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b-2 border-[var(--color-accent)] pb-2">
              <h2 className="text-2xl font-extrabold">Total across all properties</h2>
              <span className="text-sm text-[var(--color-muted)]">
                {totalAnswers.toLocaleString()} answer{totalAnswers === 1 ? "" : "s"} · {propertiesWithAnswers} propert
                {propertiesWithAnswers === 1 ? "y" : "ies"}
              </span>
            </div>
            <div className="grid gap-4 lg:grid-cols-2">
              {answeredQuestions(grand).map(({ q, tally }) => (
                <QuestionTally key={q.id} q={q} tally={tally} />
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
