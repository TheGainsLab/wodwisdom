/**
 * engine-day-load — an Engine day and its targets on a machine, read once for
 * everything that shows or quotes them: the engine-day-targets function (the
 * day page) and the chat (the Coach). Moved here from engine-day-targets so
 * the Coach reads the same answer the page draws (founder, 2026-12-16).
 *
 * Reads only. Writes nothing.
 */

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { type CatalogEngineDay, resolveSegments } from "./engine-block-resolve.ts";
import { type EngineCurve, type PdCurvePoint } from "./engine-continuum.ts";
import { CATALOG_PROGRAM } from "./engine-continuum-io.ts";
import { type BaselineLine, baselineLine, dayRows, type DayRowBlock, paceMap, partGoals, rowLines } from "./engine-day-rows.ts";
import { resetCutoff } from "./engine-reset.ts";
import { restartAtFor } from "./engine-restart.ts";
import { rollingCutoff, rollingRatio, type RollingSession } from "./engine-rolling.ts";
import { applyRocketB, dayTargets, type DayTargets, deliveredPaceFloor, previousFromSnapshot, type SegmentTarget } from "./engine-targets.ts";
import { pullEngineSessions, pullProfileRow } from "./member-record.ts";

const SNAPSHOT_VERSION = 1;

export interface WorkoutRow extends CatalogEngineDay { id: string; program_type: string }
export interface TrialRow { id: string; modality: string; units: string | null; calculated_rpm: number | null; total_output: number | null; date: string }

async function loadDay(supa: SupabaseClient, userId: string, body: { workout_id?: string; position?: number }, version: string, currentDay: number): Promise<{ workout: WorkoutRow | null; position: number | null }> {
  const SEL = "id, program_type, day_number, day_type, phase, month, block_count, set_rest_seconds, block_1_params, block_2_params, block_3_params, block_4_params";
  if (body.workout_id) {
    const { data } = await supa.from("engine_workouts").select(SEL).eq("id", body.workout_id).maybeSingle();
    return { workout: (data as WorkoutRow | null) ?? null, position: null };
  }
  const position = typeof body.position === "number" ? body.position : currentDay;
  const { data: ov } = await supa.from("engine_user_day_overrides").select("engine_workout_id").eq("user_id", userId).eq("program_version", version).eq("sequence_position", position)
    .is("archived_at", null) // a day retired by an Engine reset is history, never served (2026-11-21)
    .maybeSingle();
  if (ov?.engine_workout_id) {
    const { data } = await supa.from("engine_workouts").select(SEL).eq("id", ov.engine_workout_id).maybeSingle();
    if (data) return { workout: data as WorkoutRow, position };
  }
  const { data: map } = await supa.from("engine_program_mapping").select("engine_workout_day_number").eq("engine_program_id", version).eq("program_sequence_order", position).maybeSingle();
  if (!map) return { workout: null, position };
  // catalogue content is stored under main_5day for every program (variants map onto its day numbers)
  const { data } = await supa.from("engine_workouts").select(SEL).eq("program_type", CATALOG_PROGRAM).eq("day_number", map.engine_workout_day_number).maybeSingle();
  return { workout: (data as WorkoutRow | null) ?? null, position };
}

/** The preceding Rocket Races A session's actual pace, or null. A 30-position window, effective type per
 *  position = override ?? catalogue, nearest A wins. */
async function findPrecedingRocketA(supa: SupabaseClient, userId: string, version: string, position: number, restartAt: string | null): Promise<{ position: number; pace: number | null } | null> {
  const { data: map } = await supa.from("engine_program_mapping").select("engine_workout_day_number, program_sequence_order")
    .eq("engine_program_id", version).lt("program_sequence_order", position).order("program_sequence_order", { ascending: false }).limit(30);
  const window = (map ?? []) as Array<{ engine_workout_day_number: number; program_sequence_order: number }>;
  if (!window.length) return null;
  const positions = window.map((m) => m.program_sequence_order);
  const [{ data: ovs }, { data: cat }] = await Promise.all([
    supa.from("engine_user_day_overrides").select("sequence_position, engine_workouts(day_type)").eq("user_id", userId).eq("program_version", version).is("archived_at", null).in("sequence_position", positions),
    supa.from("engine_workouts").select("day_number, day_type").eq("program_type", CATALOG_PROGRAM).in("day_number", window.map((m) => m.engine_workout_day_number)),
  ]);
  const ovType = new Map<number, string>();
  for (const o of (ovs ?? []) as Array<{ sequence_position: number; engine_workouts: { day_type: string } | { day_type: string }[] | null }>) {
    const w = Array.isArray(o.engine_workouts) ? o.engine_workouts[0] : o.engine_workouts;
    if (w?.day_type) ovType.set(o.sequence_position, w.day_type);
  }
  const catType = new Map(((cat ?? []) as Array<{ day_number: number; day_type: string }>).map((w) => [w.day_number, w.day_type]));
  const a = window.find((m) => (ovType.get(m.program_sequence_order) ?? catType.get(m.engine_workout_day_number)) === "rocket_races_a");
  if (!a) return null;
  // Only an A raced since the athlete's last restart of this program (their
  // own restart, or an Engine reset) — the day page's rule (2026-11-21).
  const { data: sess } = await supa.from("engine_workout_sessions").select("actual_pace").eq("user_id", userId).eq("program_version", version)
    .eq("sequence_position", a.program_sequence_order).eq("completed", true).gt("created_at", restartAt ?? "1970-01-01T00:00:00Z")
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  const pace = sess?.actual_pace != null ? Number(sess.actual_pace) : null;
  // The A day is named whether or not it was raced: the B day's screen sends the member to it.
  return { position: a.program_sequence_order, pace: pace && pace > 0 ? pace : null };
}

/** An Engine day as opened for one member: the day itself and what every machine's targets are worked out from. */
export interface OpenEngineDay {
  userId: string;
  profile: Record<string, unknown> | null;
  version: string;
  /** athlete_profiles.engine_targets_v2: which formula this member is on. */
  flag: boolean;
  workout: WorkoutRow;
  position: number | null;
  /** The member's current time trials, newest first. */
  trials: TrialRow[];
  /** Rocket Races B only: the preceding A, and the pace held in it (null when it has not been raced). */
  rocketA: { position: number; pace: number | null } | null;
  /** Every completed session of the member, newest first (the member record's one read of them). */
  sessions: RollingSession[];
}

/**
 * Open a day: by workout, by position, or the day the member is on. A read of
 * the member's profile that fails is an error here: it used to fall through
 * to the 5-day program at day 1, which could show targets for the wrong day.
 */
export async function openEngineDay(supa: SupabaseClient, userId: string, body: { workout_id?: string; position?: number }): Promise<OpenEngineDay | { error: string; position: number | null }> {
  const profile = await pullProfileRow(supa, userId) as Record<string, unknown> | null;
  // No program or no day stands in for a missing one (owner, 2026-12-19): a
  // member with no Engine program has no day, and "the day they are on" is
  // only known when it is stored.
  const version = typeof profile?.engine_program_version === "string" && profile.engine_program_version !== "" ? profile.engine_program_version : null;
  if (!version) return { error: "no Engine program is chosen", position: null };
  const storedDay = typeof profile?.engine_current_day === "number" ? profile.engine_current_day : null;
  if (!body.workout_id && typeof body.position !== "number" && storedDay == null) return { error: "the day they are on is not on file", position: null };
  const currentDay = storedDay ?? 0;
  const flag = profile?.engine_targets_v2 === true;

  const { workout, position } = await loadDay(supa, userId, body, version, currentDay);
  if (!workout) return { error: "no workout for that day", position };

  const { data: trials, error: trialsErr } = await supa.from("engine_time_trials").select("id, modality, units, calculated_rpm, total_output, date").eq("user_id", userId).eq("is_current", true).order("date", { ascending: false });
  if (trialsErr) throw new Error(`time trials could not be read: ${trialsErr.message}`);

  // Rocket Races B re-races the preceding A's intervals at A's actual pace
  // (the day page's rule). Find A the way the day page does: the nearest
  // preceding position whose effective type (override ?? catalogue) is A.
  const rocketA = workout.day_type === "rocket_races_b" && position != null
    ? await findPrecedingRocketA(supa, userId, version, position, restartAtFor(profile?.engine_restarts, version))
    : null;

  const sessions = await pullEngineSessions(supa, userId) as RollingSession[];

  return { userId, profile, version, flag, workout, position, trials: (trials ?? []) as TrialRow[], rocketA, sessions };
}

export interface MachineTargets {
  modality: string;
  units: string | null;
  mode: "curve" | "legacy";
  trial: { id: string; pace: number; date: string } | null;
  machineCurve: boolean;
  kEffort: number | null;
  deliveredFloor: number | null;
  recentSessions: number;
  athleteCurve: boolean;
  /** Both formulas for every work part. */
  targets: DayTargets;
  /** The shown targets in the shape the day page stores on the session at Start. */
  snapshot: {
    version: number;
    mode: "curve" | "legacy";
    trial: { id: string; pace: number; date: string } | null;
    machine: string;
    computed_at: string;
    blocks: Array<Array<SegmentTarget & { block_index: number; label: string; round_index: number; duration_seconds: number }>>;
  };
  /** The day's one target on this machine: the mean of the shown targets over the timed work that has one, weighted by time. Null on a day with none (time trial, max effort, no time trial on the machine). It is what a session is scored against. */
  averageTarget: number | null;
  /** The "Workout Details" rows for this machine, finished: what the page draws. */
  rows: DayRowBlock[];
  /** The same rows as text: what the Coach is given. */
  lines: string[];
  /** The time trial these targets come from, as the screen states it. Null with no time trial on this machine and unit. */
  baseline: BaselineLine | null;
  /** The goal the live timer shows during each part it plays, in the timer's order (engine-day-layout parts). */
  part_goals: Array<string | null>;
}

/** The day's targets on one machine and unit. */
export async function machineTargets(supa: SupabaseClient, day: OpenEngineDay, modality: string, units: string | null): Promise<MachineTargets> {
  const { userId, profile, workout } = day;
  const trial = day.trials.find((t) => t.modality === modality && (t.units ?? "") === (units ?? "") && t.calculated_rpm != null) ?? null;

  const since28 = new Date(Date.now() - 28 * 86400000).toISOString().slice(0, 10);
  // Engine reset (2026-11-21): pacing starts fresh after a reset, so the
  // two "recent sessions" reads below never reach back past it (someone who
  // returns within the month must not inherit their old delivered pace).
  const sinceReset = resetCutoff(profile?.engine_reset_at as string | null | undefined) ?? "1970-01-01T00:00:00Z";
  const [{ data: curveRows }, { data: prevSess }, { data: recent }] = await Promise.all([
    supa.from("engine_pd_curves").select("r, seconds, k_effort").eq("modality", modality).eq("units", units ?? ""),
    supa.from("engine_workout_sessions").select("targets, date").eq("user_id", userId).eq("modality", modality).eq("units", units ?? "")
      .not("targets", "is", null).gt("created_at", sinceReset).gte("date", new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10)).order("date", { ascending: false }).limit(1).maybeSingle(),
    // the delivered-pace floor: what the athlete has recently delivered on this day type and machine
    supa.from("engine_workout_sessions").select("actual_pace").eq("user_id", userId).eq("completed", true).eq("day_type", workout.day_type).eq("modality", modality).eq("units", units ?? "").gt("created_at", sinceReset).gte("date", since28),
  ]);
  // The rolling average is worked out from the member's scored sessions of this type on this machine (engine-rolling), not read from a stored copy.
  const rolling = rollingRatio(day.sessions, workout.day_type, modality, rollingCutoff(profile));
  const deliveredFloor = deliveredPaceFloor(((recent ?? []) as Array<{ actual_pace: number | null }>).map((r) => (r.actual_pace != null ? Number(r.actual_pace) : null)));
  const machineCurve: PdCurvePoint[] | null = curveRows && curveRows.length >= 2 ? (curveRows as Array<{ r: number; seconds: number }>).map((p) => ({ r: Number(p.r), seconds: Number(p.seconds) })) : null;
  const kEffort = curveRows?.[0] ? Number((curveRows[0] as { k_effort: number }).k_effort) : null;
  const athleteCurve = (profile?.engine_curve as EngineCurve | null) ?? null;
  const trialPace = trial?.calculated_rpm != null ? Number(trial.calculated_rpm) : null;

  // The share is derived per segment from the day's own pace fraction at its own
  // duration (decided 2026-11-17); only a block carrying its OWN intensityShare
  // (a sequenced day from rollout stage 3) overrides that. The envelope's
  // intensityShare on engine_day_types is the sequencer's choice range, not
  // merged here.
  let targets: DayTargets = dayTargets(workout, {
    trialPace,
    machineCurve,
    kEffort,
    athleteCurve,
    rollingRatio: rolling,
    isGenerated: String(workout.program_type).startsWith("gen:"),
    deliveredFloor,
  }, previousFromSnapshot((prevSess?.targets as Parameters<typeof previousFromSnapshot>[0]) ?? null));
  if (day.rocketA?.pace != null) targets = applyRocketB(targets, day.rocketA.pace, trialPace);

  const mode: "curve" | "legacy" = day.flag ? "curve" : "legacy";
  const shownTrial = trial ? { id: trial.id, pace: Number(trial.calculated_rpm), date: trial.date } : null;
  const snapshot = {
    version: SNAPSHOT_VERSION,
    mode,
    trial: shownTrial,
    machine: `${modality}|${units ?? ""}`,
    computed_at: new Date().toISOString(),
    blocks: targets.blocks.map((b) => b.segments.map((s) => ({ ...s[mode], block_index: b.block_index, label: s.label, round_index: s.round_index, duration_seconds: s.duration_seconds }))),
  };
  const rows = dayRows(workout, { modality, units: units ?? "", paceOf: paceMap(targets, mode) });
  let weight = 0, sum = 0;
  for (const block of snapshot.blocks) for (const seg of block) {
    if (seg.target_pace != null && seg.target_pace > 0) { weight += seg.duration_seconds; sum += seg.duration_seconds * seg.target_pace; }
  }
  return {
    modality, units, mode, trial: shownTrial,
    machineCurve: machineCurve != null, kEffort, deliveredFloor, recentSessions: (recent ?? []).length, athleteCurve: athleteCurve != null,
    targets, snapshot, averageTarget: weight > 0 ? sum / weight : null, rows, lines: rowLines(rows, workout.set_rest_seconds),
    baseline: trial ? baselineLine(trial, modality) : null,
    part_goals: partGoals(resolveSegments(workout), rows, units ?? ""),
  };
}
