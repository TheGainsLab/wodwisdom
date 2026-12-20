/**
 * engine-session-save — a finished Engine session, scored and saved in one
 * place. The day page sends what the member typed (output, heart rate, effort)
 * and which day and machine; this works out the pace, the target the session
 * is scored against and the score, saves the session, records a time trial on
 * a time-trial day, and moves the member on to the next day. Until 2026-12-16
 * the browser did those sums and wrote those rows itself (founder: every
 * figure about a member is worked out in one place, the server).
 *
 * POST (member's own token):
 *   { position, workout_id?, modality, units, total_output,
 *     average_heart_rate?, peak_heart_rate?, perceived_exertion?,
 *     interval_scores?, elapsed_seconds?, confirmed?, check?, parts? }
 *
 *   check: true      → nothing is saved; answers { pace_text, work_seconds }
 *                      for the form's pace line.
 *   parts: true      → nothing is saved; answers { total, fade } from
 *                      interval_scores: the total of the parts typed and the
 *                      change from first to last.
 *   The session's date is the member's own date from their saved time zone;
 *   a date sent by the page is not used.
 *   otherwise        → { saved: false, problem, field }     a typed value is unusable
 *                      { saved: false, question }           the number looks like a slip; send again with confirmed: true
 *                      { saved: true, session, is_pr, current_day, work_seconds, target_output, percent_of_target, verdict, target_line, problems }
 *
 * Deploy: supabase functions deploy engine-session-save --no-verify-jwt
 */

import { targetLine } from "../_shared/engine-day-opened.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/cors.ts";
import { machineTargets, openEngineDay } from "../_shared/engine-day-load.ts";
import { dayRows } from "../_shared/engine-day-rows.ts";
import { SCORED_FROM_ROWS } from "../_shared/engine-rolling.ts";
import { memberDay, MemberZoneError } from "../_shared/account-status.ts";
import { pullEngineProgramDays, pullMemberTimezone } from "../_shared/member-record.ts";
import { partsSummary, readSessionInput, resultVerdict, scoreSession, sessionShape } from "../_shared/engine-session.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

Deno.serve(async (req) => {
  const cors = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "Unauthorized" }, 401);
    const supa = createClient(SUPABASE_URL, SERVICE_KEY);
    const { data: { user }, error: authErr } = await supa.auth.getUser(authHeader.replace(/^Bearer\s+/i, ""));
    if (authErr || !user) return json({ error: "Unauthorized" }, 401);

    const body = await req.json().catch(() => ({})) as Record<string, unknown>;
    const position = typeof body.position === "number" && Number.isInteger(body.position) && body.position > 0 ? body.position : null;
    const modality = typeof body.modality === "string" && body.modality ? body.modality : null;
    const units = typeof body.units === "string" && body.units ? body.units : null;
    // The scores typed for the separate parts: their total and the change from
    // first to last, worked out here as they are typed. Reads nothing, saves nothing.
    if (body.parts === true && units) return json(partsSummary(body.interval_scores, units));
    if (position == null || !modality || !units) return json({ error: "position, modality and units are required" }, 400);

    const day = await openEngineDay(supa, user.id, { position });
    if ("error" in day) return json({ error: day.error, position }, 404);
    const { workout } = day;
    // The page names the workout it showed: a day rewritten since it was opened is not scored as the old one.
    if (typeof body.workout_id === "string" && body.workout_id !== workout.id) return json({ error: "This day has changed since you opened it. Reload the page.", code: "day_changed" }, 409);

    const read = readSessionInput(body, units);
    if ("problem" in read) return json({ saved: false, problem: read.problem, field: read.field });
    const { input } = read;

    const machine = await machineTargets(supa, day, modality, units);
    const elapsed = typeof body.elapsed_seconds === "number" && Number.isFinite(body.elapsed_seconds) && body.elapsed_seconds > 0 ? body.elapsed_seconds : 0;
    const score = scoreSession(workout, modality, units, input.output, machine.averageTarget, machine.trial?.pace ?? null, elapsed);

    if (body.check === true) return json({ pace_text: score.pace_text, work_seconds: score.work_seconds });
    if (!(score.pace > 0)) return json({ saved: false, problem: "This session has no work time to score against.", field: "output" });
    if (score.question && body.confirmed !== true) return json({ saved: false, question: score.question });

    const isTrial = workout.day_type === "time_trial";
    // The program's days, in order (the member record's read of them): which catalogue day this position serves, and where the program ends.
    const programDays = await pullEngineProgramDays(supa, day.version);
    const programDay = programDays.find((d) => d.program_sequence_order === position)?.engine_workout_day_number ?? position;

    // The session's date is today's date where the member is, from their saved
    // time zone (owner, 2026-12-16, D96). A date sent by the page is not used:
    // it was the phone's own date. With no zone on file nothing is saved.
    const zoneRead = await pullMemberTimezone(supa, user.id);
    if (!zoneRead.ok) {
      console.error(JSON.stringify({ tag: "timezone_read_failed", fn: "engine-session-save", user: user.id, error: zoneRead.error }));
      return json({ error: new MemberZoneError().message });
    }

    const { data: session, error: saveErr } = await supa.from("engine_workout_sessions").insert({
      user_id: user.id,
      date: memberDay(zoneRead.timezone).date,
      program_day: programDay,
      program_day_number: programDay,
      sequence_position: position,
      // The targets as shown, part by part, kept with every session (D111): a
      // past session is read from here and never worked out again.
      targets: machine.snapshot,
      day_type: workout.day_type,
      modality,
      units,
      target_pace: score.target_pace,
      actual_pace: score.pace,
      total_output: input.output,
      performance_ratio: score.performance_ratio,
      calculated_rpm: score.pace,
      average_heart_rate: input.average_heart_rate,
      peak_heart_rate: input.peak_heart_rate,
      perceived_exertion: input.perceived_exertion,
      workout_data: {
        ...sessionShape(dayRows(workout, null), workout.set_rest_seconds),
        ...(input.interval_scores ? { interval_scores: input.interval_scores } : {}),
        scored_from: SCORED_FROM_ROWS,
        // Which stored workout this session was: saved here, where it is
        // known, so no reader has to work it out afterwards (D95).
        workout_id: workout.id,
      },
      completed: true,
      program_version: day.version,
    }).select().single();
    if (saveErr || !session) throw new Error(`the session could not be saved: ${saveErr?.message ?? "no row"}`);

    // What follows the save. The session is on file whatever happens here, so a
    // failure is reported beside it rather than hiding it.
    const problems: string[] = [];

    if (isTrial) {
      // A trial in calories and one in watts on the same machine are two baselines: only this unit's is retired.
      const { error: retireErr } = await supa.from("engine_time_trials").update({ is_current: false }).eq("user_id", user.id).eq("modality", modality).eq("units", units).eq("is_current", true);
      const { error: trialErr } = retireErr ? { error: retireErr } : await supa.from("engine_time_trials").insert({ user_id: user.id, modality, total_output: input.output, calculated_rpm: score.pace, units, is_current: true });
      if (trialErr) { console.error("[engine-session-save] time trial:", trialErr); problems.push("time_trial"); }
    }

    // Personal best: the best pace ever on this session type, machine and unit. Time trials are not ranked.
    let isPr = false;
    if (!isTrial) {
      const earlier = day.sessions.filter((x) => x.day_type === workout.day_type && x.modality === modality && (x as { units?: unknown }).units === units)
        .map((x) => Number(x.actual_pace)).filter((x) => Number.isFinite(x));
      isPr = earlier.length === 0 || score.pace > Math.max(...earlier);
    }

    // The member moves on when they trained at or past the day they were on, never past the program's last day.
    // No day stands in for one that is not stored: with none on file the member is placed after the day just trained.
    let currentDay = typeof day.profile?.engine_current_day === "number" ? day.profile.engine_current_day : null;
    if (currentDay == null || position >= currentDay) {
      const next = programDays.length > 0 ? Math.min(position + 1, programDays.length) : position + 1;
      const { error: moveErr } = await supa.from("athlete_profiles").update({ engine_current_day: next }).eq("user_id", user.id);
      if (moveErr) { console.error("[engine-session-save] next day:", moveErr); problems.push("next_day"); }
      else currentDay = next;
    }

    return json({ saved: true, session, is_pr: isPr, current_day: currentDay, work_seconds: score.work_seconds, target_output: score.target_output, percent_of_target: score.performance_ratio == null ? null : Math.round(score.performance_ratio * 100), verdict: resultVerdict(score.performance_ratio), target_line: targetLine(score.performance_ratio), problems });
  } catch (e) {
    console.error("[engine-session-save]", e);
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
