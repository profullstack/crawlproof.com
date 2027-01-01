"use client";

import { useState, useTransition } from "react";
import { setConversionsEnabled } from "@/app/actions/conversions";

export function ConversionsToggle({ projectId, initialEnabled }: { projectId: string; initialEnabled: boolean }) {
  const [enabled, setEnabled] = useState(initialEnabled);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <div className="space-y-2">
      <button type="button" disabled={pending} className={`btn ${enabled ? "btn-secondary" : "btn-primary"}`}
        onClick={() => start(async () => {
          setError(null);
          const r = await setConversionsEnabled({ projectId, enabled: !enabled });
          if (r.ok) setEnabled(!enabled); else setError(r.error);
        })}>
        {pending ? "…" : enabled ? "Turn off conversions" : "Turn on conversions"}
      </button>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    </div>
  );
}
