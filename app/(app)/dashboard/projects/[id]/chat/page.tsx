// Per-project AI chat inbox: recent conversations from the chat plugin, with
// their transcripts. Reply here or by SMS; both land in the visitor's window.
import { notFound } from "next/navigation";
import { requireProjectAccess } from "@/lib/lx/currentSite";
import { db } from "@/lib/chat/store";
import { ReplyForm } from "./reply-form";

export const dynamic = "force-dynamic";

type Conv = {
  id: string;
  code: string;
  operator_token: string;
  status: "ai" | "waiting" | "human" | "closed";
  page_url: string | null;
  visitor_name: string | null;
  visitor_contact: string | null;
  created_at: string;
  last_message_at: string;
};
type Msg = { id: number; conversation_id: string; role: string; body: string; provider: string | null; created_at: string };

const STATUS: Record<Conv["status"], string> = {
  ai: "AI",
  waiting: "Waiting for a human",
  human: "Human",
  closed: "Closed",
};

export default async function ChatInbox({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const access = await requireProjectAccess(id, { allowViewer: true });
  if (!access.ok) notFound();

  const sb = db();
  const { data: convs } = await sb
    .from("chat_conversations")
    .select("id, code, operator_token, status, page_url, visitor_name, visitor_contact, created_at, last_message_at")
    .eq("project_id", id)
    .order("last_message_at", { ascending: false })
    .limit(50);
  const list = (convs as Conv[] | null) ?? [];
  const { data: msgs } = list.length
    ? await sb
        .from("chat_messages")
        .select("id, conversation_id, role, body, provider, created_at")
        .in("conversation_id", list.map((c) => c.id))
        .order("id", { ascending: true })
        .limit(2000)
    : { data: [] };
  const byConv = new Map<string, Msg[]>();
  for (const m of (msgs as Msg[] | null) ?? []) {
    const arr = byConv.get(m.conversation_id) ?? [];
    arr.push(m);
    byConv.set(m.conversation_id, arr);
  }

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">AI chat conversations</h1>
        <p className="text-sm text-[var(--color-muted)]">
          The last 50 conversations from the chat bubble. Turn it on and set the human&apos;s phone under{" "}
          <a className="underline" href={`/dashboard/projects/${id}/stats`}>Stats</a>.
        </p>
      </div>
      {list.length === 0 && <p className="card p-4 text-sm">No conversations yet.</p>}
      {list.map((c) => (
        <details key={c.id} className="card p-4" open={c.status === "waiting"}>
          <summary className="cursor-pointer text-sm">
            <b>#{c.code}</b> · {STATUS[c.status]} · {new Date(c.last_message_at).toLocaleString()}
            {c.visitor_name || c.visitor_contact ? ` · ${[c.visitor_name, c.visitor_contact].filter(Boolean).join(", ")}` : ""}
          </summary>
          {c.page_url && <p className="mt-2 text-xs text-[var(--color-muted)] break-all">{c.page_url}</p>}
          <ol className="mt-3 space-y-2 text-sm">
            {(byConv.get(c.id) ?? []).map((m) => (
              <li key={m.id} className={m.role === "system" ? "text-xs text-[var(--color-muted)]" : ""}>
                <span className="font-semibold">
                  {m.role === "visitor" ? "Visitor" : m.role === "ai" ? `AI${m.provider ? ` (${m.provider})` : ""}` : m.role === "human" ? "You" : "System"}:
                </span>{" "}
                <span className="whitespace-pre-wrap">{m.body}</span>
              </li>
            ))}
          </ol>
          {!access.isViewer && (
            <p className="mt-3 text-sm">
              <a className="underline" href={`/chat/${c.operator_token}`} target="_blank" rel="noreferrer">
                Open chat link
              </a>{" "}
              <span className="text-xs text-[var(--color-muted)]">Private: anyone with this link can read and answer this chat.</span>
            </p>
          )}
          {!access.isViewer && c.status !== "closed" && <ReplyForm projectId={id} conversationId={c.id} />}
        </details>
      ))}
    </div>
  );
}
