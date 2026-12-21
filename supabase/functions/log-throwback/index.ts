/**
 * log-throwback — saves a competition result a member logs by hand, whole.
 *
 * The browser sends the workout entry, the score, the date and a note, in one
 * call, and writes nothing itself. This function (rules in
 * _shared/logged-result.ts):
 *   1. reads the profile: gender decides the field, age the age band, body
 *      mass the power figures. A profile that cannot be read saves nothing,
 *   2. reads the workout entry from the competition service and refuses a
 *      result logged against the other field (D68). An entry that cannot be
 *      read saves nothing: the field check is never skipped,
 *   3. uses the member's own date when none is sent and refuses a later one,
 *   4. works out power where it can (empty when it cannot),
 *   5. fetches where the score would have placed and stores it in the same
 *      row (empty when the service does not say),
 *   6. returns the saved row and the placement.
 */

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/cors.ts";
import { hasCompetitionLogAccess } from "../_shared/athletedata-access.ts";
import { powerNote } from "../_shared/training-metcons-answer.ts";
import { computeWork } from "../_shared/work-calc.ts";
import { loadMemberProfile, pullMemberTimezone } from "../_shared/member-record.ts";
import { memberDay } from "../_shared/account-status.ts";
import {
  ageBandFor, fetchPlacement, fetchWorkoutEntry, fieldOfDivision, fieldOfGender, fieldRefusal,
  LOGGED_RESULT_REFUSALS, type LoggedResultRefusal, performedDate, placementColumns, SCORE_TYPES, type ScoreType, scoreSent,
} from "../_shared/logged-result.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

/** Convert a stored bodyweight to kilograms. */
function toKg(weight: unknown, units: unknown): number | null {
  if (typeof weight !== "number" || !Number.isFinite(weight) || weight <= 0) return null;
  return units === "lbs" ? weight * 0.45359237 : weight;
}

Deno.serve(async (req) => {
  const cors = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...cors, "Content-Type": "application/json" },
    });

  try {
    if (req.method !== "POST") return json({ error: "METHOD_NOT_ALLOWED" }, 405);

    // Auth.
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "UNAUTHORIZED" }, 401);
    const supa = createClient(SUPABASE_URL!, SUPABASE_SERVICE_KEY!);
    const token = authHeader.replace("Bearer ", "");
    const { data: { user }, error: authErr } = await supa.auth.getUser(token);
    if (authErr || !user) return json({ error: "UNAUTHORIZED" }, 401);

    // Paid-action gate.
    if (!(await hasCompetitionLogAccess(supa, user.id))) {
      return json({ error: "FORBIDDEN" }, 403);
    }

    const refuse = (code: LoggedResultRefusal) => {
      const r = LOGGED_RESULT_REFUSALS[code];
      return json({ error: r.error, code }, r.status);
    };

    // What the member sent: the entry, the score, the date, a note.
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const competitionWorkoutId = typeof body.competition_workout_id === "string"
      ? body.competition_workout_id.trim()
      : "";
    const scoreType = typeof body.score_type === "string" ? body.score_type : "";
    // The score as the number saved: a time is added up here from the
    // minutes and seconds typed (build 20).
    const sent = scoreSent(body);
    const finished = typeof body.finished === "boolean" ? body.finished : null;
    const notes = typeof body.notes === "string" && body.notes.trim() ? body.notes.trim() : null;

    if (!competitionWorkoutId) return refuse("MISSING_WORKOUT_ID");
    if (!SCORE_TYPES.includes(scoreType as ScoreType)) return refuse("INVALID_SCORE_TYPE");
    if ("refusal" in sent) {
      return sent.refusal === "TIME_NOT_UNDER_CAP" ? json({ error: sent.error, code: sent.refusal }, 400) : refuse(sent.refusal);
    }
    const scoreValue = sent.value;

    // The profile, from the member record: gender is the field, age the age
    // band, body mass the power figures. Without it the field cannot be
    // checked, so nothing is saved.
    const [profileRead, zone] = await Promise.all([loadMemberProfile(supa, user.id), pullMemberTimezone(supa, user.id)]);
    if (profileRead.status === "failed" || !zone.ok) {
      console.error(JSON.stringify({ tag: "profile_read_failed", fn: "log-throwback", user: user.id, effect: "nothing saved", error: profileRead.error ?? (zone.ok ? null : zone.error) }));
      return refuse("PROFILE_UNREADABLE");
    }
    const apr = profileRead.data as { bodyweight?: number; units?: string; gender?: string; age?: number } | null;
    const bodyMassKg = toKg(apr?.bodyweight, apr?.units);
    const gender = fieldOfGender(apr?.gender);
    if (!gender) return refuse("GENDER_NOT_SET");

    // The date: the member's own, never a later one.
    const dated = performedDate(body.performed_at, memberDay(zone.timezone).date);
    if ("refusal" in dated) return refuse(dated.refusal);
    const performedAt = dated.date;

    // The workout entry, from the competition service (not from the browser):
    // its field, its catalog id and its name, movements and time domain.
    const meta = await fetchWorkoutEntry(competitionWorkoutId);
    if (!meta) return refuse("WORKOUT_UNREADABLE");
    const wrongField = fieldRefusal(gender, fieldOfDivision(meta.division));
    if (wrongField) return refuse(wrongField);
    const workoutCatalogId = meta.workout_catalog_id;

    // Best-effort power compute via the cataloged work-calc path. Needs the
    // catalog id + a known gender (to pick the division's loads). Watts come
    // back only for for-time scores (time_seconds passed); reps/load/distance
    // save with joules-or-null but null watts.
    let joules: number | null = null;
    let watts: number | null = null;
    let wPerKg: number | null = null;
    let bodyMassKgUsed: number | null = null;
    // The line the member is shown when no power is stored for want of a
    // bodyweight (the wording is training-metcons-answer.ts, one for both).
    let powerNoteSaid: string | null = null;
    if (workoutCatalogId && bodyMassKg == null) {
      // Owner, 2026-12-20: with no bodyweight on file no power is stored.
      // The service is not asked: it would answer at its standard 84/64 kg.
      powerNoteSaid = powerNote("no_bodyweight");
    } else if (workoutCatalogId && bodyMassKg != null) {
      const result = await computeWork(
        { workout_catalog_id: workoutCatalogId },
        {
          gender,
          body_mass_kg: bodyMassKg,
          time_seconds: scoreType === "time" ? scoreValue : undefined,
          score_reps: scoreType === "reps" ? scoreValue : undefined,
        },
      );
      if (result) {
        // Store power only when total_joules is the athlete's real, COMPLETE
        // effort — gate on BOTH compute_status and fully_modeled:
        //   - compute_status "computed" → total_joules is the athlete's total
        //     (for-time, or a decomposed AMRAP). The amrap_* statuses mean a
        //     per-round figure — not the athlete's total.
        //   - fully_modeled → no un-modeled movement. compute_status alone is
        //     not enough: an un-modeled movement still reports "computed" but
        //     with an understated total_joules (its work silently dropped).
        // And only when the service confirms the bodyweight sent is the one
        // it used: its flag says so, or the mass it reports is the one sent.
        // Fail any check → leave the power columns null.
        const used = result.body_mass_kg_used;
        const sameMass = used == null || Math.abs(used - bodyMassKg) < 0.001;
        const confirmed = result.body_mass_was_default !== true && sameMass && (result.body_mass_was_default === false || used != null);
        const usable = result.compute_status === "computed" && result.fully_modeled && confirmed;
        if (usable) {
          joules = result.total_joules;
          watts = result.watts;
          wPerKg = result.w_per_kg;
          bodyMassKgUsed = bodyMassKg;
        }
      }
    } else {
      console.warn(
        "[log-throwback] skipping power compute (no workout_catalog_id)",
      );
    }

    // Where the score would have placed, in the member's field and age band.
    // Stored in this same save; empty when the service does not say.
    const placement = await fetchPlacement(competitionWorkoutId, {
      score_value: scoreValue, score_type: scoreType as ScoreType, finished, age_band: ageBandFor(apr?.age),
    });

    // Insert the throwback row. Service role → RLS bypassed; this function is
    // the authority for competition_log writes.
    const { data: row, error: insErr } = await supa
      .from("competition_workout_results")
      .insert({
        user_id: user.id,
        competition_workout_id: competitionWorkoutId,
        score_type: scoreType,
        score_value: scoreValue,
        finished,
        performed_at: performedAt,
        source: "throwback",
        scaling_level: "rx",
        // Nobody is asked whether standards were met, so none is stored (D69).
        standards_met: null,
        ...placementColumns(placement),
        notes,
        joules,
        avg_power_watts: watts,
        avg_w_per_kg: wPerKg,
        body_mass_kg: bodyMassKgUsed,
        workout_name: meta.workout_name,
        movements: meta.movements,
        time_domain: meta.time_domain,
        classification: meta.classification,
      })
      .select()
      .single();

    if (insErr) {
      console.error("[log-throwback] insert failed:", insErr.message);
      return json({ error: "INSERT_FAILED" }, 500);
    }

    return json({ result: row, placement, power_note: powerNoteSaid }, 200);
  } catch (err) {
    console.error("[log-throwback] unexpected error:", err);
    return json({ error: "INTERNAL" }, 500);
  }
});
