/**
 * The member's Engine settings, saved by the server (stage 7a). Until
 * 2026-12-18 the browser wrote these rows itself, worked out where a program
 * switch lands, and stamped a restart with its own clock.
 *
 *   program_options  the programs a member may choose, as the screens list
 *                    them: which is theirs, which is recommended, sessions a
 *                    month, and the program behind each days-a-week choice.
 *   choose_program   first choice at setup: the program (named, or by days a
 *                    week), day 1 and, when the setup says so, the sequencer
 *                    on or off, in one write; then the Engine goal typed
 *                    with it, whose failure is reported and blocks nothing.
 *   sequencing       the sequencer on or off (Settings).
 *   switch_program   a change of program: the landing day is worked out here
 *                    (engine-switch.ts, founder 2026-11-12).
 *   restart_program  start the current program again from day 1.
 *   machine_units    the unit the member picked for a machine.
 *   session_effort   the effort rating on a saved session.
 *
 * Order of the writes in a switch and a restart: the things that must not
 * survive (sequencer days written for the old position, pacing calibration)
 * are cleared FIRST and the profile is changed LAST. A failure part way is
 * reported, nothing says "done", and sending it again finishes the job.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { translateSwitchPosition, type SwitchMappingRow } from "./engine-switch.ts";
import { type EngineProgramRow, loadMemberProfile, pullEngineProgramDays, pullEngineProgramIsActive, pullEnginePrograms, pullEngineSessions } from "./member-record.ts";
import { saveEngineGoal } from "./profile-save.ts";

export interface SettingsAnswer { status: number; body: Record<string, unknown> }
const ok = (extra: Record<string, unknown> = {}): SettingsAnswer => ({ status: 200, body: { ok: true, ...extra } });
const refuse = (error: string, status = 400): SettingsAnswer => ({ status, body: { ok: false, error } });

export const ENGINE_SETTINGS_WORDS = {
  unread: "Your Engine settings could not be read just now. Try again.",
  unsaved: "That could not be saved. Try again.",
  noProgram: "That Engine program is not available.",
  alreadyChosen: "You already have an Engine program. Change it from the Engine page.",
  notCurrent: "That is not the Engine program you are on.",
  noProgramYet: "Choose an Engine program first.",
  effort: "Effort is a whole number from 1 to 10.",
  noSession: "That session could not be found.",
  machine: "That machine or unit is not valid.",
};
const W = ENGINE_SETTINGS_WORDS;

const text = (v: unknown, max = 64): string | null => (typeof v === "string" && v.trim() !== "" && v.length <= max ? v : null);

/** The furthest completed position in a program, counting only sessions saved
 *  after its most recent restart. 0 when there is none. */
export function furthestCompleted(
  sessions: Array<Record<string, unknown>>,
  programId: string,
  restartAt: string | null,
): number {
  let max = 0;
  for (const s of sessions) {
    if (s.program_version !== programId) continue;
    const position = s.sequence_position;
    if (typeof position !== "number") continue;
    if (restartAt && !(typeof s.created_at === "string" && s.created_at > restartAt)) continue;
    if (position > max) max = position;
  }
  return max;
}

const mappingRows = (days: Awaited<ReturnType<typeof pullEngineProgramDays>>): SwitchMappingRow[] =>
  days.map((d) => ({ seq: d.program_sequence_order, month: d.month ?? 1, week: d.week_number ?? null }));

async function profileOf(supa: SupabaseClient, userId: string) {
  const read = await loadMemberProfile(supa, userId);
  if (read.status === "failed") return { failed: true as const, row: null };
  return { failed: false as const, row: (read.data ?? null) as Record<string, unknown> | null };
}

function check(res: { error: { message: string } | null }, what: string) {
  if (res.error) throw new Error(`${what}: ${res.error.message}`);
}

/** The program behind each days-a-week choice when the Engine builds the days. */
export const PROGRAM_BY_DAYS: Record<number, string> = { 3: "main_3day", 4: "main_4day", 5: "main_5day" };

export interface ProgramOption extends EngineProgramRow {
  /** Sessions in a month of the program. Null when the program's length in months is not stored. */
  sessions_per_month: number | null;
  /** The program the member is on. */
  current: boolean;
  /** Marked "Recommended": the first program listed, for a member who has not chosen one yet. */
  recommended: boolean;
}

/** The programs as the setup and the program list show them (pure). */
export function programOptions(programs: EngineProgramRow[], current: string | null): { programs: ProgramOption[]; cadences: Array<{ days: number; program_id: string; sessions_per_month: number | null }> } {
  const options = programs.map((p) => ({
    ...p,
    sessions_per_month: typeof p.total_months === "number" && p.total_months > 0 ? Math.round(p.total_days / p.total_months) : null,
    current: current != null && p.id === current,
    recommended: current == null && p.sort_order === 1,
  }));
  const cadences = Object.keys(PROGRAM_BY_DAYS).map(Number).sort((a, b) => a - b).flatMap((days) => {
    const program = options.find((o) => o.id === PROGRAM_BY_DAYS[days]);
    return program ? [{ days, program_id: program.id, sessions_per_month: program.sessions_per_month }] : [];
  });
  return { programs: options, cadences };
}

export async function saveEngineSetting(
  supa: SupabaseClient,
  userId: string,
  body: Record<string, unknown>,
  now: () => string = () => new Date().toISOString(),
): Promise<SettingsAnswer> {
  const action = body.action;

  if (action === "sequencing") {
    if (typeof body.on !== "boolean") return refuse(W.unsaved);
    check(await supa.from("athlete_profiles").upsert({ user_id: userId, engine_ai_sequencing: body.on }, { onConflict: "user_id" }), "sequencing");
    return ok({ engine_ai_sequencing: body.on });
  }

  if (action === "machine_units") {
    const modality = text(body.modality);
    const primary = body.primary_unit == null ? null : text(body.primary_unit);
    const secondary = body.secondary_unit == null ? null : text(body.secondary_unit);
    if (!modality || (body.primary_unit != null && !primary) || (body.secondary_unit != null && !secondary)) return refuse(W.machine);
    check(await supa.from("engine_user_modality_preferences").upsert(
      { user_id: userId, modality, primary_unit: primary, secondary_unit: secondary },
      { onConflict: "user_id,modality" },
    ), "machine units");
    return ok();
  }

  if (action === "session_effort") {
    const id = text(body.session_id);
    const effort = body.perceived_exertion;
    if (!id) return refuse(W.noSession);
    if (!(typeof effort === "number" && Number.isInteger(effort) && effort >= 1 && effort <= 10)) return refuse(W.effort);
    const res = await supa.from("engine_workout_sessions").update({ perceived_exertion: effort })
      .eq("id", id).eq("user_id", userId).select("id");
    check(res, "session effort");
    if (((res.data ?? []) as unknown[]).length === 0) return refuse(W.noSession, 404);
    return ok({ perceived_exertion: effort });
  }

  if (action === "program_options") {
    const profile = await profileOf(supa, userId);
    if (profile.failed) return refuse(W.unread, 503);
    const current = (profile.row?.engine_program_version as string | null | undefined) || null;
    const goal = profile.row?.engine_goal;
    return ok({
      ...programOptions(await pullEnginePrograms(supa), current),
      engine_program_version: current,
      engine_goal: typeof goal === "string" ? goal : "",
      engine_ai_sequencing: profile.row?.engine_ai_sequencing === true,
    });
  }

  if (action === "choose_program" || action === "switch_program" || action === "restart_program") {
    // At setup the member may answer with days a week: which program that is, is decided here.
    const byDays = action === "choose_program" && typeof body.days_per_week === "number" ? PROGRAM_BY_DAYS[body.days_per_week] ?? null : null;
    const programId = byDays ?? text(body.program_id);
    if (!programId) return refuse(W.noProgram);
    const profile = await profileOf(supa, userId);
    if (profile.failed) return refuse(W.unread, 503);
    const current = (profile.row?.engine_program_version as string | null | undefined) ?? null;

    if (action === "choose_program") {
      // Setting day 1 on a member who already has a program would erase their place.
      if (current) return refuse(W.alreadyChosen, 409);
      if (!(await pullEngineProgramIsActive(supa, programId))) return refuse(W.noProgram);
      const row: Record<string, unknown> = { user_id: userId, engine_program_version: programId, engine_current_day: 1 };
      if (typeof body.sequencing === "boolean") row.engine_ai_sequencing = body.sequencing;
      check(await supa.from("athlete_profiles").upsert(row, { onConflict: "user_id" }), "program choice");
      // The goal typed at setup rides along. The program is chosen whatever
      // happens to it; a goal that could not be saved is said, not hidden.
      let goalSaved: boolean | null = null, goalError: string | null = null;
      if (typeof body.engine_goal === "string") {
        const g = await saveEngineGoal(supa, userId, body.engine_goal, false).catch((e) => ({ status: 500, body: { ok: false, error: e instanceof Error ? e.message : String(e) } }));
        goalSaved = g.body.ok === true;
        if (!goalSaved) { goalError = "Your program is set. Your goal could not be saved: add it from the Engine page."; console.error(JSON.stringify({ tag: "engine_setup_goal_unsaved", user: userId, error: g.body.error ?? null })); }
      }
      return ok({ engine_program_version: programId, engine_current_day: 1, goal_saved: goalSaved, goal_error: goalError });
    }

    if (!current) return refuse(W.noProgramYet, 409);
    const restarts = { ...((profile.row?.engine_restarts ?? {}) as Record<string, string>) };

    if (action === "restart_program") {
      if (programId !== current) return refuse(W.notCurrent, 409);
      // Pacing calibration and the sequencer's days for the old position go
      // first; the restart itself is stamped last, on the server's clock.
      check(await supa.from("engine_user_performance_metrics").delete().eq("user_id", userId), "pacing metrics");
      check(await supa.from("engine_time_trials").update({ is_current: false }).eq("user_id", userId).eq("is_current", true), "time trials");
      check(await supa.from("engine_user_day_overrides").delete().eq("user_id", userId).eq("program_version", programId), "sequencer days");
      restarts[programId] = now();
      check(await supa.from("athlete_profiles").update({ engine_restarts: restarts, engine_current_day: 1 }).eq("user_id", userId), "restart");
      return ok({ engine_program_version: programId, engine_current_day: 1 });
    }

    // switch_program
    if (!(await pullEngineProgramIsActive(supa, programId))) return refuse(W.noProgram);
    const sessions = await pullEngineSessions(supa, userId);
    const [newDays, oldDays] = await Promise.all([
      pullEngineProgramDays(supa, programId),
      current !== programId ? pullEngineProgramDays(supa, current) : Promise.resolve([]),
    ]);
    const newMax = furthestCompleted(sessions, programId, restarts[programId] ?? null);
    const oldMax = current !== programId ? furthestCompleted(sessions, current, restarts[current] ?? null) : 0;
    const landing = translateSwitchPosition(mappingRows(oldDays), oldMax, mappingRows(newDays), newMax);
    // Sequencer days written for the program being joined were made for an
    // older position: they go before the member is moved onto it.
    check(await supa.from("engine_user_day_overrides").delete().eq("user_id", userId).eq("program_version", programId), "sequencer days");
    check(await supa.from("athlete_profiles").update({ engine_program_version: programId, engine_current_day: landing.position }).eq("user_id", userId), "program switch");
    return ok({ engine_program_version: programId, engine_current_day: landing.position });
  }

  return refuse("Unknown action");
}
