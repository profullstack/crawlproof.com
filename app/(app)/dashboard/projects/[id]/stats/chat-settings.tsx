"use client";

import { useState, useTransition } from "react";
import { saveChatSettings } from "@/app/actions/chat";

export type ChatSettingsValue = {
  enabled: boolean;
  title: string;
  greeting: string;
  about: string;
  humanPhone: string;
  accent: string;
  position: "right" | "left";
};

export function ChatSettings({ projectId, initial }: { projectId: string; initial: ChatSettingsValue }) {
  const [v, setV] = useState(initial);
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  function save(next: ChatSettingsValue) {
    setMsg(null);
    startTransition(async () => {
      const res = await saveChatSettings({ projectId, ...next });
      if (!res.ok) {
        setMsg({ ok: false, text: res.error });
        return;
      }
      setV(next);
      setMsg({ ok: true, text: "Saved." });
    });
  }

  const set = (k: keyof ChatSettingsValue) => (e: { target: { value: string } }) =>
    setV({ ...v, [k]: e.target.value });

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={pending}
          onClick={() => save({ ...v, enabled: !v.enabled })}
          className={`btn ${v.enabled ? "btn-secondary" : "btn-primary"}`}
        >
          {pending ? "…" : v.enabled ? "Turn off AI chat" : "Turn on AI chat"}
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => setOpen(!open)}>
          {open ? "Hide settings" : "Settings"}
        </button>
        <a className="btn btn-secondary" href={`/dashboard/projects/${projectId}/chat`}>
          Conversations
        </a>
      </div>
      {open && (
        <form
          className="grid gap-3 max-w-xl"
          onSubmit={(e) => {
            e.preventDefault();
            save(v);
          }}
        >
          <label className="text-sm">
            Human&apos;s phone (gets an SMS when a visitor taps &ldquo;Text a human&rdquo;; reply by text to answer)
            <input className="input mt-1 block w-full" value={v.humanPhone} onChange={set("humanPhone")} placeholder="+14085550100" inputMode="tel" />
          </label>
          <label className="text-sm">
            What the AI should know about this site (products, prices, policies, links)
            <textarea className="input mt-1 block w-full" rows={5} maxLength={4000} value={v.about} onChange={set("about")} />
          </label>
          <label className="text-sm">
            Title
            <input className="input mt-1 block w-full" maxLength={60} value={v.title} onChange={set("title")} placeholder="Chat with us" />
          </label>
          <label className="text-sm">
            Greeting
            <input className="input mt-1 block w-full" maxLength={400} value={v.greeting} onChange={set("greeting")} />
          </label>
          <div className="flex gap-3">
            <label className="text-sm flex-1">
              Accent color
              <input className="input mt-1 block w-full font-mono" value={v.accent} onChange={set("accent")} placeholder="#4f46e5" />
            </label>
            <label className="text-sm flex-1">
              Position
              <select className="input mt-1 block w-full" value={v.position} onChange={set("position")}>
                <option value="right">Bottom right</option>
                <option value="left">Bottom left</option>
              </select>
            </label>
          </div>
          <div>
            <button type="submit" className="btn btn-primary" disabled={pending}>
              {pending ? "Saving…" : "Save"}
            </button>
          </div>
        </form>
      )}
      {msg && <p className={`text-sm ${msg.ok ? "text-green-600" : "text-red-600"}`}>{msg.text}</p>}
    </div>
  );
}
