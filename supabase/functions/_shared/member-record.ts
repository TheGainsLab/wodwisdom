/**
 * member-record — THE one reader of a member's data (founder, 2026-12-03:
 * "The only way anybody gets any information out of the database is through
 * the thing we're building.").
 *
 * What it is. One object holding everything we know about one member, in
 * named sections, read from the database once. Every section says whether it
 * was loaded, is empty (the member has none) or failed (it could not be
 * read). It saves nothing, and it works nothing out: a section here is what
 * the database holds.
 *
 * Why. The same member was read and packaged in several places: the bundle
 * (build-writer-payload.ts), the member's file (member-file.ts), the
 * planner's briefs, and the views the coach chat and the briefing built for
 * themselves. The profile row was read three times in one build and the
 * program's days three times in one file, and two packages could disagree
 * about the same member.
 *
 * Where this stands. This is the first step: the record exists, and the
 * member's file is made from it with the same text as before. The pulls
 * below are the ONLY code that reads these tables; the older fetch-and-
 * format functions other callers still use (training-history.ts,
 * training-program.ts, block-edit.ts, athlete-activities.ts, coach-notes.ts,
 * day-trained.ts, v3-workout-prose.ts) call these pulls and no longer read
 * for themselves. The sections only the bundle reads (competition, Engine,
 * evaluations, the movement list) are added next.
 *
 * Nothing here imports from a file that imports this one, except as a type.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import type { ActivityRow, BenchmarkRow } from "./athlete-activities.ts";
import type { CoachNote } from "./coach-notes.ts";
import type { DayLog } from "./day-trained.ts";
import type { EngineSessionRow, WorkoutLogBlockRow, WorkoutLogEntryRow, WorkoutLogRow } from "./training-history.ts";

// ── What a section is ────────────────────────────────────────────────────────

/** loaded: read, and it holds something. empty: read, and the member has
 *  none. failed: it could not be read; `data` is then the empty value. */
export type SectionStatus = "loaded" | "empty" | "failed";

export interface Section<T> {
  status: SectionStatus;
  data: T;
  /** Why it failed, when it did. */
  error?: string;
}

/** Run one pull. A pull that throws is a failed section, never a thrown
 *  record: the reader decides what a failed section means for it. */
async function section<T>(empty: T, isEmpty: (v: T) => boolean, load: () => Promise<T>): Promise<Section<T>> {
  try {
    const data = await load();
    return { status: isEmpty(data) ? "empty" : "loaded", data };
  } catch (e) {
    return { status: "failed", data: empty, error: e instanceof Error ? e.message : String(e) };
  }
}

/** A database error is a failed read, not an empty answer. */
function must<T>(res: { data: T | null; error: { message?: string } | null }, what: string): T | null {
  if (res.error) throw new Error(`${what}: ${res.error.message ?? "read failed"}`);
  return res.data;
}

// ── The pulls. Each reads one thing, once. ───────────────────────────────────

/** Every athlete_profiles column any reader uses. ONE list. */
export const MEMBER_PROFILE_COLUMNS = [
  "age", "height", "bodyweight", "gender", "units",
  "lifts", "skills", "conditioning", "equipment",
  "days_per_week", "session_length_minutes",
  "goal", "injuries_constraints", "injuries_structured", "injuries_constraints_hash",
  "injuries_avoidance_confirmed", "self_perception_level",
  "competition_athlete_id", "coaching_intake", "coaching_intake_raw", "updated_at",
  "engine_program_version", "engine_current_day", "engine_goal", "engine_ai_sequencing",
  "programs_archived_at",
] as const;

export type ProfileRow = Record<string, unknown>;

/** The member's profile row, or null when they have none. */
export async function pullProfileRow(supa: SupabaseClient, userId: string): Promise<ProfileRow | null> {
  const res = await supa.from("athlete_profiles").select(MEMBER_PROFILE_COLUMNS.join(", ")).eq("user_id", userId).maybeSingle();
  return must(res, "athlete_profiles") as ProfileRow | null;
}

/** Every saved request the member has, newest first. The reader decides which
 *  are in force (coach-notes.ts activeNotes). */
export async function pullCoachNotes(supa: SupabaseClient, userId: string, limit = 60): Promise<CoachNote[]> {
  const cols = "id, text, horizon, created_at, expires_at, week_num, consumed_engine_at, consumed_programming_at, program_id";
  const read = (c: string) => supa.from("coach_notes").select(c).eq("user_id", userId).order("created_at", { ascending: false }).limit(limit);
  // deno-lint-ignore no-explicit-any
  let { data, error }: { data: any; error: any } = await read(`${cols}, month_number`);
  // Before the month_number column exists, read without it.
  if (error && /month_number/.test(error.message ?? "")) ({ data, error } = await read(cols));
  if (error) throw new Error(`coach_notes: ${error.message ?? "read failed"}`);
  return (data ?? []) as CoachNote[];
}

export interface ProgramHeader { id: string; name: string; program_version?: string | null }
export interface ProgramDayRow {
  id: string;
  week_num: number;
  day_num: number;
  workout_text: string | null;
  sort_order: number;
  status?: string | null;
  month_number?: number | null;
}
export interface ProgramRows {
  /** The member's newest program that is not archived, or null. */
  program: ProgramHeader | null;
  /** Every day of it, written or outline, in sort order. */
  days: ProgramDayRow[];
}

/** The member's current program and all of its days. */
export async function pullProgram(supa: SupabaseClient, userId: string): Promise<ProgramRows> {
  const program = must(
    await supa
      .from("programs")
      .select("id, name, program_version")
      .eq("user_id", userId)
      .is("archived_at", null)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    "programs",
  ) as ProgramHeader | null;
  if (!program) return { program: null, days: [] };
  const days = must(
    await supa
      .from("program_workouts")
      .select("id, week_num, day_num, workout_text, sort_order, status, month_number")
      .eq("program_id", program.id)
      .order("sort_order"),
    "program_workouts",
  ) as ProgramDayRow[] | null;
  return { program, days: days ?? [] };
}

export interface TrainedRows {
  /** The in-progress and completed logs that point at the given days. */
  logs: DayLog[];
  /** The ids of those logs that have at least one saved block. */
  logIdsWithBlocks: string[];
}

/** The logs that can make these program days "trained" (day-trained.ts has
 *  the rule). */
export async function pullTrainedRows(supa: SupabaseClient, userId: string, workoutIds: string[]): Promise<TrainedRows> {
  if (workoutIds.length === 0) return { logs: [], logIdsWithBlocks: [] };
  const logs = (must(
    await supa
      .from("workout_logs")
      .select("id, source_id, workout_date, status")
      .eq("user_id", userId)
      .eq("source_type", "program")
      .in("status", ["in_progress", "completed"])
      .in("source_id", workoutIds),
    "workout_logs",
  ) ?? []) as DayLog[];
  if (logs.length === 0) return { logs: [], logIdsWithBlocks: [] };
  const blocks = (must(
    await supa.from("workout_log_blocks").select("log_id").in("log_id", logs.map((l) => l.id)),
    "workout_log_blocks",
  ) ?? []) as Array<{ log_id: string }>;
  return { logs, logIdsWithBlocks: blocks.map((b) => b.log_id) };
}

/** One month's stored plan, as program_month_skeletons holds it. */
export interface MonthPlanRow {
  id: string;
  month_number: number;
  skeleton: unknown;
  composed_metcons: unknown[] | null;
  written_weeks: unknown[] | null;
  replan_count: number | null;
  built_from: unknown;
}

/** The stored plans of the given months of one program. */
export async function pullMonthPlans(supa: SupabaseClient, programId: string, months: number[]): Promise<MonthPlanRow[]> {
  const wanted = [...new Set(months.filter((m) => Number.isInteger(m) && m >= 1))];
  if (wanted.length === 0) return [];
  const rows = must(
    await supa
      .from("program_month_skeletons")
      .select("id, month_number, skeleton, composed_metcons, written_weeks, replan_count, built_from")
      .eq("program_id", programId)
      .in("month_number", wanted),
    "program_month_skeletons",
  ) as MonthPlanRow[] | null;
  return rows ?? [];
}

/** The written blocks of some program days and their movements, as saved.
 *  `blockColumns` and `movementColumns` are v3-workout-prose.ts's lists. */
export interface DayBlockRows {
  // deno-lint-ignore no-explicit-any
  blocks: any[];
  // deno-lint-ignore no-explicit-any
  movements: any[];
}

export async function pullDayBlocks(
  supa: SupabaseClient,
  workoutIds: string[],
  blockColumns: string,
  movementColumns: string,
): Promise<DayBlockRows> {
  if (workoutIds.length === 0) return { blocks: [], movements: [] };
  const blocks = (must(
    await supa.from("program_blocks_v2").select(blockColumns).in("program_workout_id", workoutIds).order("sort_order"),
    "program_blocks_v2",
  ) ?? []) as unknown as Array<{ id: string }>;
  if (blocks.length === 0) return { blocks: [], movements: [] };
  const movements = must(
    await supa.from("program_movements_v2").select(movementColumns).in("block_id", blocks.map((b) => b.id)).order("sort_order"),
    "program_movements_v2",
  ) as unknown[] | null;
  return { blocks, movements: movements ?? [] };
}

export interface RecentTrainingRows {
  /** The member's time zone ("UTC" when none is saved). */
  timezone: string;
  /** How many days back this was read over. */
  days: number;
  /** Workout logs in the window, newest first. */
  logs: Array<WorkoutLogRow & { source_id?: string | null }>;
  blocks: WorkoutLogBlockRow[];
  entries: WorkoutLogEntryRow[];
  /** Completed Engine sessions in the window, newest first. */
  engineSessions: EngineSessionRow[];
  /** Which of the logs' program days belong to an archived program. */
  archivedDayIds: string[];
}

/** What the member logged in the last `days` days: program and manual logs
 *  with their blocks and entries, and completed Engine sessions. */
export async function pullRecentTraining(supa: SupabaseClient, userId: string, days: number): Promise<RecentTrainingRows> {
  const profileRow = must(
    await supa.from("profiles").select("timezone").eq("id", userId).maybeSingle(),
    "profiles",
  ) as { timezone?: string | null } | null;
  const timezone: string = profileRow?.timezone || "UTC";
  const cutoffStr = new Date(Date.now() - days * 86400000).toLocaleDateString("en-CA", { timeZone: timezone });

  const [logsRes, engineRes] = await Promise.all([
    supa
      .from("workout_logs")
      .select("id, workout_date, workout_text, workout_type, source_id")
      .eq("user_id", userId)
      .gte("workout_date", cutoffStr)
      .order("workout_date", { ascending: false }),
    supa
      .from("engine_workout_sessions")
      .select("id, date, day_type, modality, units, target_pace, actual_pace, total_output, performance_ratio, average_heart_rate, peak_heart_rate, perceived_exertion, workout_data")
      .eq("user_id", userId)
      .eq("completed", true)
      .gte("date", cutoffStr)
      .order("date", { ascending: false }),
  ]);
  const logs = (must(logsRes, "workout_logs") ?? []) as Array<WorkoutLogRow & { source_id?: string | null }>;
  const engineSessions = (must(engineRes, "engine_workout_sessions") ?? []) as EngineSessionRow[];

  // Which of these logs point at a day of an archived program.
  const dayIds = [...new Set(logs.map((l) => l.source_id).filter((id): id is string => typeof id === "string" && id !== ""))];
  let archivedDayIds: string[] = [];
  if (dayIds.length > 0) {
    const archived = must(
      await supa.from("program_workouts").select("id, programs!inner(archived_at)").in("id", dayIds).not("programs.archived_at", "is", null),
      "program_workouts (archived)",
    ) as Array<{ id: string }> | null;
    archivedDayIds = (archived ?? []).map((r) => r.id);
  }

  let blocks: WorkoutLogBlockRow[] = [];
  let entries: WorkoutLogEntryRow[] = [];
  const logIds = logs.map((l) => l.id);
  if (logIds.length > 0) {
    const [blocksRes, entriesRes] = await Promise.all([
      supa
        .from("workout_log_blocks")
        .select("id, log_id, block_type, block_label, block_text, score, rx, rpe, capped, capped_reps, notes, sort_order")
        .in("log_id", logIds),
      supa
        .from("workout_log_entries")
        .select("log_id, movement, sets, reps, weight, weight_unit, rpe, scaling_note, sort_order, block_id, block_label, set_number, reps_completed, hold_seconds, distance, distance_unit, calories, quality, variation, faults_observed, completed, skip_reason")
        .in("log_id", logIds),
    ]);
    blocks = (must(blocksRes, "workout_log_blocks") ?? []) as WorkoutLogBlockRow[];
    entries = (must(entriesRes, "workout_log_entries") ?? []) as WorkoutLogEntryRow[];
  }
  return { timezone, days, logs, blocks, entries, engineSessions, archivedDayIds };
}

export interface OutsideTrainingRows {
  /** Activities the member logged outside their programs, newest first. */
  activities: ActivityRow[];
  /** Their observed benchmark results, newest first. */
  benchmarks: BenchmarkRow[];
}

/** Training logged outside the program, and observed benchmarks. */
export async function pullOutsideTraining(supa: SupabaseClient, userId: string): Promise<OutsideTrainingRows> {
  const [acts, bms] = await Promise.all([
    supa
      .from("athlete_activities")
      .select("date, raw_text, workout_type, activity_type, duration_minutes, distance, distance_unit, calories, score, rpe, avg_hr, peak_hr, parsed, is_benchmark")
      .eq("user_id", userId)
      .order("date", { ascending: false })
      .limit(1000),
    supa
      .from("athlete_benchmarks")
      .select("name, value, unit, date, is_current")
      .eq("user_id", userId)
      .order("date", { ascending: false })
      .limit(100),
  ]);
  return {
    activities: (must(acts, "athlete_activities") ?? []) as ActivityRow[],
    benchmarks: (must(bms, "athlete_benchmarks") ?? []) as BenchmarkRow[],
  };
}

// ── The record ───────────────────────────────────────────────────────────────

/** How far back the logs are read: this month and last. Shorter windows are
 *  cut from this one read. */
export const MEMBER_RECORD_LOG_DAYS = 62;

export interface MemberRecordSettings {
  /** The block and movement column lists (v3-workout-prose.ts). Passed in so
   *  this file imports nothing that reads through it. */
  blockColumns: string;
  movementColumns: string;
}

export interface MemberRecord {
  userId: string;
  /** When it was read. */
  readAt: string;
  sections: {
    /** The profile row: basics, lifts, skills, conditioning, equipment, days,
     *  session length, goal, injury note, sign-up answers, Engine settings,
     *  competition link, archive date. */
    profile: Section<ProfileRow | null>;
    /** Every saved request to the coach. */
    saved_requests: Section<CoachNote[]>;
    /** The current program and all of its days. */
    program: Section<ProgramRows>;
    /** The logs that make the program's written days trained. */
    trained: Section<TrainedRows>;
    /** The stored plan of the current month and of the month before. */
    month_plans: Section<MonthPlanRow[]>;
    /** The written blocks and movements of the current month and the month before. */
    day_blocks: Section<DayBlockRows>;
    /** What the member logged, this month and last. */
    recent_training: Section<RecentTrainingRows>;
    /** Training outside the program, and observed benchmarks. */
    outside_training: Section<OutsideTrainingRows>;
  };
}

/** The current month of a program: the newest month any of its days is in. */
export function currentMonthOf(days: ProgramDayRow[]): number {
  return Math.max(1, ...days.map((d) => d.month_number ?? 1));
}

/** Read the member's record. Never throws: a section that cannot be read is
 *  marked failed and the rest is still returned. */
export async function loadMemberRecord(
  supa: SupabaseClient,
  userId: string,
  settings: MemberRecordSettings,
): Promise<MemberRecord> {
  const [profile, saved_requests, program, recent_training, outside_training] = await Promise.all([
    section<ProfileRow | null>(null, (v) => v == null, () => pullProfileRow(supa, userId)),
    section<CoachNote[]>([], (v) => v.length === 0, () => pullCoachNotes(supa, userId)),
    section<ProgramRows>({ program: null, days: [] }, (v) => v.program == null, () => pullProgram(supa, userId)),
    section<RecentTrainingRows>(
      { timezone: "UTC", days: MEMBER_RECORD_LOG_DAYS, logs: [], blocks: [], entries: [], engineSessions: [], archivedDayIds: [] },
      (v) => v.logs.length === 0 && v.engineSessions.length === 0,
      () => pullRecentTraining(supa, userId, MEMBER_RECORD_LOG_DAYS),
    ),
    section<OutsideTrainingRows>(
      { activities: [], benchmarks: [] },
      (v) => v.activities.length === 0 && v.benchmarks.length === 0,
      () => pullOutsideTraining(supa, userId),
    ),
  ]);

  // The rest hangs off the program: which days are trained, the stored plans,
  // and the written blocks of this month and last.
  const { program: header, days } = program.data;
  const written = days.filter((d) => d.status !== "outline");
  const month = currentMonthOf(days);
  const inTwoMonths = written.filter((d) => {
    const m = d.month_number ?? 1;
    return m === month || m === month - 1;
  });
  const [trained, month_plans, day_blocks] = await Promise.all([
    section<TrainedRows>({ logs: [], logIdsWithBlocks: [] }, (v) => v.logs.length === 0, () =>
      program.status === "failed"
        ? Promise.reject(new Error("the program could not be read"))
        : pullTrainedRows(supa, userId, written.map((d) => d.id))),
    section<MonthPlanRow[]>([], (v) => v.length === 0, () =>
      program.status === "failed"
        ? Promise.reject(new Error("the program could not be read"))
        : header ? pullMonthPlans(supa, header.id, [month, month - 1]) : Promise.resolve([])),
    section<DayBlockRows>({ blocks: [], movements: [] }, (v) => v.blocks.length === 0, () =>
      program.status === "failed"
        ? Promise.reject(new Error("the program could not be read"))
        : pullDayBlocks(supa, inTwoMonths.map((d) => d.id), settings.blockColumns, settings.movementColumns)),
  ]);

  return {
    userId,
    readAt: new Date().toISOString(),
    sections: { profile, saved_requests, program, trained, month_plans, day_blocks, recent_training, outside_training },
  };
}

/** The names of the sections that could not be read. */
export function failedSections(record: MemberRecord): string[] {
  return Object.entries(record.sections).filter(([, s]) => s.status === "failed").map(([k]) => k);
}
