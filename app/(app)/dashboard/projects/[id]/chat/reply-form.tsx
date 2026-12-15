"use client";

import { useState, useTransition } from "react";
import { replyToChat } from "@/app/actions/chat";

export function ReplyForm({ projectId, conversationId }: { projectId: string; conversationId: string }) {
  const [text, setText] = useState("");
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="mt-3 flex gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        startTransition(async () => {
          const res = await replyToChat({ projectId, conversationId, body: text });
          if (!res.ok) setError(res.error);
          else setText("");
        });
      }}
    >
      <input className="input flex-1" value={text} onChange={(e) => setText(e.target.value)} placeholder="Reply as a person…" maxLength={2000} />
      <button className="btn btn-primary" disabled={pending || !text.trim()}>
        {pending ? "…" : "Send"}
      </button>
      {error && <p className="text-sm text-red-600">{error}</p>}
    </form>
  );
}
