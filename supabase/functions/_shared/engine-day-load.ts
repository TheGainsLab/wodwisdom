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
import { type BaselineLine, baselineLine, dayRows, type DayRowBlock, paceMap, partGoals, rowLines } from "./engine-day-rows.ts";
import { resetCutoff } from "./engine-reset.ts";
import { restartAtFor } from "./engine-restart.ts";
import { rollingCutoff, rollingRatio, type RollingSession } from "./engine-rolling.ts";
import { applyRocketB, dayTargets, type DayTargets, deliveredPaceFloor, previousFromSnapshot, type SegmentTarget } from "./engine-targets.ts";
import { type EngineDayRow, type EngineTrialRow, pullCurrentTimeTrials, pullEngineDayAt, pullEngineSessions, pullMachinePacing, pullPrecedingRocketA, pullProfileRow } from "./member-record.ts";

const SNAPSHOT_VERSION = 1;

export type { EngineDayRow as WorkoutRow, EngineTrialRow as TrialRow } from "./member-record.ts";
type WorkoutRow = EngineDayRow;
type TrialRow = EngineTrialRow;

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

  const { workout, position } = await pullEngineDayAt(supa, userId, body, version, currentDay);
  if (!workout) return { error: "no workout for that day", position };

  const trials = await pullCurrentTimeTrials(supa, userId);

  // Rocket Races B re-races the preceding A's intervals at A's actual pace
  // (the day page's rule). Find A the way the day page does: the nearest
  // preceding position whose effective type (override ?? catalogue) is A.
  const rocketA = workout.day_type === "rocket_races_b" && position != null
    ? await pullPrecedingRocketA(supa, userId, version, position, restartAtFor(profile?.engine_restarts, version))
    : null;

  const sessions = await pullEngineSessions(supa, userId) as RollingSession[];

  return { userId, profile, version, flag, workout, position, trials, rocketA, sessions };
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
  const { curveRows, prevSess, recent } = await pullMachinePacing(supa, userId, modality, units, workout.day_type, sinceReset, since28);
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
  const rows = dayRows(workout, { modality, units: units ?? "", paceOf: paceMap(targets, mode), trialPace });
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
