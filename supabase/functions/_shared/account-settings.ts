/**
 * The small things a member's account remembers, saved by the server (stage
 * 7d). Until 2026-12-18 the browser wrote each of these itself.
 *
 *   timezone            { timezone }       the device's zone (it follows the device)
 *   display_name        { full_name }
 *   leaderboard_anonymous { on }
 *   welcome_seen | tier3_intro_seen | program_intro_seen
 *                       stamped with the server's clock, not the device's
 *   bookmark            { message_id, on } one of the member's own chat answers
 *   bookmark_remove     { id }
 *   rate_message        { message_id, rating: 1 | -1 | null }
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { pullBookmarkIds, pullMessageIsMine } from "./member-record.ts";

export const ACCOUNT_WORDS = {
  unsaved: "That could not be saved. Try again.",
  timezone: "That time zone is not one we know.",
  name: "A name can be up to 120 characters.",
  notFound: "That could not be found.",
  rating: "A rating is thumbs up or thumbs down.",
};
const W = ACCOUNT_WORDS;

export interface AccountAnswer { status: number; body: Record<string, unknown> }
const refuse = (error: string, status = 400): AccountAnswer => ({ status, body: { ok: false, error } });
const idOf = (v: unknown): string | null => (typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v) ? v : null);

/** Pure: is this a time zone name the server's own clock library knows? */
export function knownTimezone(v: unknown): v is string {
  if (typeof v !== "string" || v === "" || v.length > 64) return false;
  try { new Intl.DateTimeFormat("en-US", { timeZone: v }); return true; } catch { return false; }
}

/** The intro stamps: which table and column each one is. */
const STAMPS: Record<string, { table: "profiles" | "athlete_profiles"; column: string }> = {
  welcome_seen: { table: "profiles", column: "welcome_seen_at" },
  tier3_intro_seen: { table: "athlete_profiles", column: "t3_intro_seen_at" },
  program_intro_seen: { table: "athlete_profiles", column: "program_intro_seen_at" },
};

export async function saveAccountSetting(supa: SupabaseClient, userId: string, body: Record<string, unknown>, now: Date): Promise<AccountAnswer> {
  const wrote = (what: string, res: { error: { message?: string } | null }, extra: Record<string, unknown> = {}): AccountAnswer => {
    if (res.error) { console.error(`[account-settings] ${what}:`, res.error.message); return refuse(W.unsaved, 500); }
    return { status: 200, body: { ok: true, ...extra } };
  };
  const action = typeof body.action === "string" ? body.action : "";

  if (action === "timezone") {
    if (!knownTimezone(body.timezone)) return refuse(W.timezone);
    const saved = await supa.from("profiles").update({ timezone: body.timezone }).eq("id", userId).neq("timezone", body.timezone);
    // The mark that the app saved this zone (D116): until it is set the
    // column's own "UTC" does not count as the member's zone. Before the
    // column exists (statement 20261219130000) this write fails and is logged;
    // the zone itself is saved all the same.
    if (!saved.error) {
      const marked = await supa.from("profiles").update({ timezone_set_at: new Date().toISOString() }).eq("id", userId).is("timezone_set_at", null);
      if (marked.error) console.error("[account-settings] timezone mark:", marked.error.message);
    }
    return wrote(action, saved);
  }

  if (action === "display_name") {
    if (typeof body.full_name !== "string" || body.full_name.length > 120) return refuse(W.name);
    return wrote(action, await supa.from("profiles").update({ full_name: body.full_name }).eq("id", userId));
  }

  if (action === "leaderboard_anonymous") {
    if (typeof body.on !== "boolean") return refuse(W.unsaved);
    return wrote(action, await supa.from("profiles").update({ leaderboard_anonymous: body.on }).eq("id", userId));
  }

  const stamp = STAMPS[action];
  if (stamp) {
    const at = now.toISOString();
    const res = stamp.table === "profiles"
      ? await supa.from("profiles").update({ [stamp.column]: at }).eq("id", userId)
      : await supa.from("athlete_profiles").upsert({ user_id: userId, [stamp.column]: at }, { onConflict: "user_id" });
    return wrote(action, res, { at });
  }

  if (action === "bookmark_remove") {
    const id = idOf(body.id);
    if (!id) return refuse(W.notFound, 404);
    const res = await supa.from("bookmarks").delete().eq("id", id).eq("user_id", userId).select("id");
    if (!res.error && ((res.data ?? []) as unknown[]).length === 0) return refuse(W.notFound, 404);
    return wrote(action, res);
  }

  if (action === "bookmark" || action === "rate_message") {
    const messageId = idOf(body.message_id);
    if (!messageId || !(await pullMessageIsMine(supa, userId, messageId))) return refuse(W.notFound, 404);
    if (action === "bookmark") {
      if (typeof body.on !== "boolean") return refuse(W.unsaved);
      if (!body.on) return wrote(action, await supa.from("bookmarks").delete().eq("user_id", userId).eq("message_id", messageId));
      // Already saved: nothing to add.
      if ((await pullBookmarkIds(supa, userId, messageId)).length > 0) return { status: 200, body: { ok: true } };
      return wrote(action, await supa.from("bookmarks").insert({ user_id: userId, message_id: messageId }));
    }
    if (body.rating === null) return wrote(action, await supa.from("chat_message_ratings").delete().eq("user_id", userId).eq("message_id", messageId));
    if (body.rating !== 1 && body.rating !== -1) return refuse(W.rating);
    return wrote(action, await supa.from("chat_message_ratings")
      .upsert({ user_id: userId, message_id: messageId, rating: body.rating }, { onConflict: "message_id,user_id" }));
  }

  return refuse(W.unsaved);
}
