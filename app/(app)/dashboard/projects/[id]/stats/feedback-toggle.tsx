"use client";

import { useState, useTransition } from "react";
import { setFeedbackEnabled } from "@/app/actions/feedback";

interface FeedbackToggleProps {
  projectId: string;
  initialEnabled: boolean;
}

export function FeedbackToggle({ projectId, initialEnabled }: FeedbackToggleProps) {
  const [enabled, setEnabled] = useState(initialEnabled);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function flip() {
    const next = !enabled;
    setError(null);
    startTransition(async () => {
      const res = await setFeedbackEnabled({ projectId, enabled: next });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setEnabled(res.enabled);
    });
  }

  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={flip}
        disabled={pending}
        className={`btn ${enabled ? "btn-secondary" : "btn-primary"}`}
      >
        {pending ? "…" : enabled ? "Turn off survey" : "Turn on survey"}
      </button>
      {error && <p className="text-sm text-red-600">{error}</p>}
    </div>
  );
}
