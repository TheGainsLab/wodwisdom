/**
 * competition-link.ts — the one place a member's competition link is saved
 * and removed.
 *
 * Owner, 2026-12-18 (stage 6a): the server saves the link. Until then the
 * page wrote the athlete's id, name, photo and best finish straight into the
 * profile, and nothing checked them: two athletes were each linked to two
 * members.
 *
 * The rules:
 *  - The page sends the athlete's id and nothing else. The name, photo and
 *    best finish stored with the link are the competition service's own.
 *  - An athlete another member already holds is refused (D63).
 *  - A member with a link cannot swap it for another; an admin removes a link.
 *  - An athlete the service cannot show is refused: no link is saved blind.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { fetchTier4Bundle } from "./fetch-tier4-bundle.ts";
import { pullCompetitionLinkHolders, pullProfileRow } from "./member-record.ts";

export interface LinkAnswer {
  status: number;
  body: { ok: true; competition_athlete_id: string | null; label: string | null } | { ok: false; code: string; error: string };
}

export const LINK_REFUSALS = {
  MISSING_ID: "Choose an athlete to link.",
  ALREADY_LINKED: "Your account is already linked to a competition athlete. Contact us to change it.",
  HELD_BY_ANOTHER: "That athlete is already linked to another account. If this is you, contact us and we will sort it out.",
  NOT_FOUND: "We couldn't load competition data for that athlete. Nothing was linked. Try again.",
  ADMIN_ONLY: "Only an admin can remove a competition link.",
} as const;
export type LinkRefusal = keyof typeof LINK_REFUSALS;

/** Pure: may this member be linked to this athlete? null = yes. */
export function linkRefusal(
  userId: string,
  wantedId: string,
  currentId: string | null,
  holders: readonly string[],
): LinkRefusal | null {
  if (!wantedId) return "MISSING_ID";
  // A link already saved stays (D63: existing links are left until the owner
  // decides them), so saving the same one again is not refused.
  if (currentId === wantedId) return null;
  if (currentId) return "ALREADY_LINKED";
  if (holders.some((h) => h !== userId)) return "HELD_BY_ANOTHER";
  return null;
}

const refuse = (status: number, code: LinkRefusal): LinkAnswer => ({ status, body: { ok: false, code, error: LINK_REFUSALS[code] } });

/** The athlete's photo and best finish, as the service's search gives them.
 *  Nothing reads them yet; a failed lookup stores none rather than a guess. */
async function searchDetails(name: string, athleteId: string): Promise<{ photo_url: string | null; best_finish: string | null }> {
  const none = { photo_url: null, best_finish: null };
  const baseUrl = Deno.env.get("COMPETITION_SERVICE_BASE_URL");
  const serviceKey = Deno.env.get("COMPETITION_SERVICE_KEY");
  if (!baseUrl || !serviceKey || name.trim().length < 3) return none;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5_000);
  try {
    const url = `${baseUrl.replace(/\/$/, "")}/athlete-search?${new URLSearchParams({ q: name.trim(), limit: "50" })}`;
    const resp = await fetch(url, { method: "GET", headers: { "X-Service-Key": serviceKey }, signal: controller.signal });
    if (!resp.ok) return none;
    const results = ((await resp.json()) as { results?: Array<Record<string, unknown>> } | null)?.results ?? [];
    const hit = results.find((r) => String(r.competitor_id ?? "") === athleteId);
    if (!hit) return none;
    return {
      photo_url: typeof hit.photo_url === "string" && hit.photo_url ? hit.photo_url : null,
      best_finish: typeof hit.best_finish === "string" && hit.best_finish ? hit.best_finish : null,
    };
  } catch {
    return none;
  } finally {
    clearTimeout(timer);
  }
}

/** Link the member to the athlete. Refused, with the reason, or saved whole. */
export async function saveCompetitionLink(supa: SupabaseClient, userId: string, wanted: unknown, now = new Date()): Promise<LinkAnswer> {
  const wantedId = typeof wanted === "string" ? wanted.trim() : "";
  if (!wantedId) return refuse(400, "MISSING_ID");

  const profile = await pullProfileRow(supa, userId);
  const currentId = typeof profile?.competition_athlete_id === "string" && profile.competition_athlete_id ? profile.competition_athlete_id : null;
  const holders = await pullCompetitionLinkHolders(supa, wantedId);
  const no = linkRefusal(userId, wantedId, currentId, holders);
  if (no === "ALREADY_LINKED") return refuse(409, no);
  if (no === "HELD_BY_ANOTHER") {
    console.log(JSON.stringify({ tag: "competition_link_refused", reason: "held_by_another", user: userId, athlete: wantedId }));
    return refuse(409, no);
  }

  // The athlete as the service knows them. No answer, no link.
  const bundle = await fetchTier4Bundle(wantedId);
  const name = bundle?.identity?.name;
  if (!bundle || typeof name !== "string" || !name.trim()) return refuse(404, "NOT_FOUND");
  const details = await searchDetails(name, wantedId);

  const { error } = await supa.from("athlete_profiles").upsert({
    user_id: userId,
    competition_athlete_id: wantedId,
    competition_athlete_label: name.trim(),
    competition_athlete_photo_url: details.photo_url,
    competition_athlete_best_finish: details.best_finish,
    updated_at: now.toISOString(),
  }, { onConflict: "user_id" });
  // The database allows one member per athlete: another member's save landed
  // between the check above and this write.
  if ((error as { code?: string } | null)?.code === "23505") return refuse(409, "HELD_BY_ANOTHER");
  if (error) throw new Error(`athlete_profiles: ${error.message}`);
  return { status: 200, body: { ok: true, competition_athlete_id: wantedId, label: name.trim() } };
}

/** Remove the member's link. An admin's action: a member's link is not theirs to swap. */
export async function clearCompetitionLink(supa: SupabaseClient, userId: string, isAdmin: boolean, now = new Date()): Promise<LinkAnswer> {
  if (!isAdmin) return refuse(403, "ADMIN_ONLY");
  const { error } = await supa.from("athlete_profiles").upsert({
    user_id: userId,
    competition_athlete_id: null,
    competition_athlete_label: null,
    competition_athlete_photo_url: null,
    competition_athlete_best_finish: null,
    updated_at: now.toISOString(),
  }, { onConflict: "user_id" });
  if (error) throw new Error(`athlete_profiles: ${error.message}`);
  return { status: 200, body: { ok: true, competition_athlete_id: null, label: null } };
}
