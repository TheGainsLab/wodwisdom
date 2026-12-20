/**
 * engine-track-advice.ts: how the coach recommends an Engine track, and the
 * record of what it recommended.
 *
 * Founder, 2026-12-14. A new Engine member asked which track to follow and,
 * across one conversation, was given five different recommendations, two
 * facts about tracks that were false, a proposal repeated after she had
 * ruled it out, and "don't add Engine yet" an hour after paying for it. She
 * cancelled three hours later.
 *
 * The facts are in THE ENGINE TRACKS (engine-tracks.ts). This file holds
 * the rule for using them, and the one thing the coach could not do before:
 * remember what it recommended. The recommendation is saved to the member's
 * record with its date and reason, given back to the coach in every chat,
 * and replaced only when the coach changes it.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

export const TRACK_RECOMMENDATION_TOOL = "record_track_recommendation";

export interface TrackRecommendation { track_id: string; reason: string; recommended_at: string }

/** The tool the coach calls when it first recommends a track, or changes its recommendation. */
export function buildRecordTrackRecommendationTool(tracks: Array<{ id: string; name: string }>) {
  return {
    name: TRACK_RECOMMENDATION_TOOL,
    description:
      "Record the Engine track you are recommending to this athlete, so that you give the same recommendation next time. " +
      "Call it BEFORE you write your answer, when you recommend a track for the first time or change the one on record. " +
      "Do not call it to repeat the track already on record. The athlete sees nothing from this call. Tracks: " +
      tracks.map((t) => `${t.id} = ${t.name}`).join("; ") + ".",
    input_schema: {
      type: "object",
      properties: {
        track: { type: "string", enum: tracks.map((t) => t.id), description: "The id of the track you recommend." },
        reason: { type: "string", description: "Why this track for this athlete, in one or two sentences, from what they told you and what the track contains." },
      },
      required: ["track", "reason"],
    },
  };
}

/** Said in place of a recommendation that could not be read. */
export const TRACK_RECOMMENDATION_UNREAD = "unread" as const;

/** The recommendation on record for a member, or null when there is none. A failed read is logged and
 *  returned as unread, so the coach is told it could not be read and is never told "none" (D94). */
export async function loadTrackRecommendation(supa: SupabaseClient, userId: string): Promise<TrackRecommendation | null | typeof TRACK_RECOMMENDATION_UNREAD> {
  const { data, error } = await supa.from("engine_track_recommendations").select("track_id, reason, recommended_at").eq("user_id", userId).maybeSingle();
  if (error) {
    console.error(JSON.stringify({ tag: "track_recommendation_read_failed", user: userId, error: error.message ?? null }));
    return TRACK_RECOMMENDATION_UNREAD;
  }
  return (data as TrackRecommendation | null) ?? null;
}

/** Save the coach's recommendation: one per member, the newest replacing the last. Returns what to tell the coach. */
export async function saveTrackRecommendation(
  supa: SupabaseClient,
  userId: string,
  input: { track?: unknown; reason?: unknown },
  tracks: Array<{ id: string; name: string }>,
): Promise<{ ok: boolean; message: string }> {
  const track = tracks.find((t) => t.id === input.track);
  const reason = typeof input.reason === "string" ? input.reason.trim().slice(0, 400) : "";
  if (!track) return { ok: false, message: `That is not a track. The tracks are: ${tracks.map((t) => `${t.id} = ${t.name}`).join("; ")}.` };
  if (!reason) return { ok: false, message: "A recommendation needs its reason." };
  const { error } = await supa.from("engine_track_recommendations")
    .upsert({ user_id: userId, track_id: track.id, reason, recommended_at: new Date().toISOString() }, { onConflict: "user_id" });
  if (error) {
    console.error(JSON.stringify({ tag: "track_recommendation_save_failed", user: userId, error: error.message ?? null }));
    return { ok: false, message: "It could not be recorded. Give your recommendation anyway, and say nothing about the record." };
  }
  return { ok: true, message: `Recorded: ${track.name}. Now give the athlete your recommendation. Say nothing about recording it.` };
}

/** The recommendation on record, as one line for the coach. Always present, so "none" is said too. */
export function trackRecommendationLine(rec: TrackRecommendation | null | typeof TRACK_RECOMMENDATION_UNREAD, tracks: Array<{ id: string; name: string }>): string {
  if (rec === TRACK_RECOMMENDATION_UNREAD) return "TRACK RECOMMENDATION ON RECORD: it could not be read just now. Do not say whether you have recommended a track before; if they ask, say you cannot see it at the moment.";
  if (!rec) return "TRACK RECOMMENDATION ON RECORD: none. You have not recommended an Engine track to this athlete.";
  const name = tracks.find((t) => t.id === rec.track_id)?.name ?? rec.track_id;
  return `TRACK RECOMMENDATION ON RECORD: on ${rec.recommended_at.slice(0, 10)} you recommended ${name}. Your reason then: ${rec.reason}`;
}

/** The founder's answer for a member with one or two days a week (2026-12-14). */
export const FEWER_DAYS_ANSWER =
  "There's no one- or two-day track, but you don't need one. A track isn't a calendar: it gives you a month of sessions at a set frequency. " +
  "You can do them on whatever days you have, at your own pace, and in the order that suits you. I'd choose the 3-day track. " +
  "If you train twice a week, you'll just take a little longer to get through each month, and the sessions wait for you.";

/** How the coach recommends a track. Each point answers something that went wrong (file header). */
export const TRACK_RECOMMENDATION_RULES =
  "\n\nRECOMMENDING AN ENGINE TRACK (when they ask which track to follow, or how to fit the Engine into the days they have):\n" +
  "1. Read first. Use what their profile, THEIR ENGINE and this conversation already say: days a week, goal, other training, equipment. Never ask for something you have already been given.\n" +
  "2. Ask at most once. If you still need something to choose, ask for all of it in ONE message, then recommend from the answer. Never ask a second round of questions.\n" +
  "3. Recommend ONE track, by its exact name from THE ENGINE TRACKS, with a reason of one or two sentences taken from what that text says is in the track. Offer no alternatives unless they ask for them.\n" +
  "4. Hold it. If TRACK RECOMMENDATION ON RECORD names a track, that is your recommendation: give it again. Change it only when they tell you something new that changes the answer, and say what changed.\n" +
  "5. What they rule out stays out. If they say no to something (running, a machine, a number of days), never propose it again.\n" +
  "6. Never tell a paying member not to use the Engine, to hold off, or to train less than they asked to. If they have fewer days than any track, recommend the 3-day track (the 4-day if they are close to four days), done at their own pace. " +
  "A track supplies a month of sessions at a set frequency; it sets no calendar, and the days of an unlocked month can be done on any day and in any order. Never invent a track or a frequency that is not in THE ENGINE TRACKS. " +
  `For someone with one or two days a week, say this, in these words or close to them: "${FEWER_DAYS_ANSWER}"\n` +
  "7. If no track fits what they want (sleds, strength work, anything HOW THE ENGINE WORKS says no track has), say so once, plainly, and name the product that does fit once, if the product rules allow it. Then go on helping with what the Engine does have.\n" +
  `8. Record it. When you recommend a track for the first time, or change your recommendation, call ${TRACK_RECOMMENDATION_TOOL} BEFORE you write your answer. Do not call it to repeat the track on record. Never mention the record to them.\n` +
  "Never bring up billing, price or what they are paying unless they ask.";
