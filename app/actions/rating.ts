"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { RatingError, addTrack, refreshTrack, removeTrack, setPrefs, updateTrack, type TrackPatch } from "@/lib/rating/store";

async function ownerId(): Promise<string> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login?redirect=/dashboard/rating");
  return user.id;
}

function back(params: Record<string, string>): never {
  revalidatePath("/dashboard/rating");
  redirect(`/dashboard/rating?${new URLSearchParams(params).toString()}`);
}

const message = (err: unknown, fallback: string) => (err instanceof RatingError ? err.message : fallback);
const str = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();

export async function addDomainAction(fd: FormData): Promise<void> {
  const owner = await ownerId();
  let domain: string;
  try {
    domain = (await addTrack(owner, str(fd, "domain"), { advanced: fd.get("advanced") === "on" })).domain;
  } catch (err) {
    back({ error: message(err, "Could not add that domain.") });
  }
  back({ domain, notice: `Tracking ${domain}. It updates every day.` });
}

export async function refreshDomainAction(fd: FormData): Promise<void> {
  const owner = await ownerId();
  const domain = str(fd, "domain");
  try {
    const r = await refreshTrack(owner, domain);
    back({ domain, notice: r.measured ? `${domain} updated.` : `${domain} was updated less than an hour ago.` });
  } catch (err) {
    back({ domain, error: message(err, "Could not update that domain.") });
  }
}

export async function updateDomainAction(fd: FormData): Promise<void> {
  const owner = await ownerId();
  const domain = str(fd, "domain");
  const patch: TrackPatch = {};
  if (fd.has("tier")) patch.tier = str(fd, "tier");
  if (fd.has("goal")) patch.goal = str(fd, "goal") || null;
  if (fd.has("notify")) patch.notify = str(fd, "notify");
  if (fd.has("listed")) patch.listed = str(fd, "listed");
  try {
    await updateTrack(owner, domain, patch);
  } catch (err) {
    back({ domain, error: message(err, "Could not save that change.") });
  }
  back({ domain, notice: "Saved." });
}

export async function removeDomainAction(fd: FormData): Promise<void> {
  const owner = await ownerId();
  const domain = str(fd, "domain");
  try {
    await removeTrack(owner, domain);
  } catch (err) {
    back({ error: message(err, "Could not remove that domain.") });
  }
  back({ notice: `Stopped tracking ${domain}.` });
}

export async function setRecapAction(fd: FormData): Promise<void> {
  const owner = await ownerId();
  await setPrefs(owner, str(fd, "weekly_recap"));
  back({ notice: "Saved." });
}
