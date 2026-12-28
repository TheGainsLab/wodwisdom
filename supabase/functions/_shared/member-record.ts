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
 * (build-writer-payload.ts), the member's file (then member-file.ts), the
 * planner's briefs, and the views the coach chat and the briefing built for
 * themselves. The profile row was read three times in one build and the
 * program's days three times in one file, and two packages could disagree
 * about the same member.
 *
 * Where this stands. The record exists, and the member's text is written
 * from it in one place (member-record-text.ts), section by section. The pulls
 * below are the ONLY code that reads these tables; the older fetch-and-
 * format functions other callers still use (training-history.ts,
 * training-program.ts, block-edit.ts, athlete-activities.ts, coach-notes.ts,
 * day-trained.ts, v3-workout-prose.ts) call these pulls and no longer read
 * for themselves. The bundle (build-writer-payload.ts) is made from the
 * record too, with the same content as before. A program build
 * (generate-program-v3) reads the record once, at its first stage, keeps it
 * on the job, and writes the bundle and the member's text from that copy.
 *
 * Still to do: the windows. The same logs are read here four ways (62 days
 * for the file, 56 days for the training summary, the latest 200 for the
 * performance grid, 28 days of Engine for the Engine block) because each
 * reader was built with its own. They are kept as they were so nothing a
 * reader is shown changes in this step.
 *
 * Nothing here imports from a file that imports this one, except as a type.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import type { ActivityRow, BenchmarkRow } from "./athlete-activities.ts";
import { memberDay, MemberZoneError, validZone } from "./account-status.ts";
import type { CoachNote } from "./coach-notes.ts";
import type { DayLog, SavedBlock } from "./day-trained.ts";
import { trainedDayLogs } from "./day-trained-rule.ts";
import { memberMonthOf } from "./program-position-answer.ts";
import { retryTimesByMonth, WEEK_JOB_COLUMNS, WEEK_JOB_READ_LIMIT, weekJobRecords } from "./week-retry.ts";
import type { EngineSessionRow, WorkoutLogBlockRow, WorkoutLogEntryRow, WorkoutLogRow } from "./training-history.ts";
import type { CatalogEngineDay } from "./engine-block-resolve.ts";
import { fetchTier4Bundle, type Tier4Bundle } from "./fetch-tier4-bundle.ts";
import { type CatalogPowerWorkout, powerAnswer, powerForReaders } from "./competition-power.ts";
import { getCompetitionCatalog } from "./competition-catalog-cache.ts";
import { bodyweightKg } from "./units.ts";
import type { SavedEvaluation } from "./evaluation.ts";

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
  "goal", "injuries_constraints", "self_perception_level",
  "competition_athlete_id", "coaching_intake_raw", "updated_at",
  "engine_program_version", "engine_current_day", "engine_goal", "engine_ai_sequencing",
  "programs_archived_at", "programming_weekly",
  // The rest of the Engine's settings and the calorie override (2026-12-03),
  // so no reader has to read the profile row for itself to get them.
  "engine_curve", "engine_reset_at", "engine_restarts", "engine_months_unlocked", "engine_targets_v2",
  "tdee_override", "eval_credits_remaining",
  // When the member saved their athletic data: the "is the profile finished?"
  // check passes on it (tier-status.ts), so its readers need it (2026-12-06).
  "athletic_reviewed_at",
] as const;

export type ProfileRow = Record<string, unknown>;

/** The member's profile row, or null when they have none. */
export async function pullProfileRow(supa: SupabaseClient, userId: string): Promise<ProfileRow | null> {
  const res = await supa.from("athlete_profiles").select(MEMBER_PROFILE_COLUMNS.join(", ")).eq("user_id", userId).maybeSingle();
  return must(res, "athlete_profiles") as ProfileRow | null;
}

/** The members whose profile is linked to this competition athlete. A link
 *  belongs to one member (owner, 2026-12-18, D63), so the save asks first. */
export async function pullCompetitionLinkHolders(supa: SupabaseClient, athleteId: string): Promise<string[]> {
  const res = await supa.from("athlete_profiles").select("user_id").eq("competition_athlete_id", athleteId);
  return ((must(res, "athlete_profiles") ?? []) as Array<{ user_id: string }>).map((r) => r.user_id);
}

/** How many rows each limited read takes. A reader that is given as many
 *  rows as the limit says so in its text: older rows may exist (D94). */
export const COACH_NOTES_READ_LIMIT = 60;
export const COACH_CHANGES_READ_LIMIT = 100;
export const SCHEDULE_READ_LIMIT = 200;
export const LOGGED_COMPETITION_READ_LIMIT = 50;
export const TIME_TRIALS_READ_LIMIT = 500;

/** Every saved request the member has, newest first. The reader decides which
 *  are in force (coach-notes.ts activeNotes). */
export async function pullCoachNotes(supa: SupabaseClient, userId: string, limit = COACH_NOTES_READ_LIMIT): Promise<CoachNote[]> {
  const cols = "id, text, horizon, created_at, expires_at, week_num, consumed_engine_at, consumed_programming_at, program_id, source, month_number, used_month_number, used_week_num";
  // One read of the columns as they are. The retries without month_number and
  // the used-for-week columns are gone (D94): those columns exist (checked
  // 2026-12-19), and a read without them wrote every request with no month.
  const res = await supa.from("coach_notes").select(cols).eq("user_id", userId).order("created_at", { ascending: false }).limit(limit);
  return (must(res, "coach_notes") ?? []) as unknown as CoachNote[];
}

export interface ProgramHeader { id: string; name: string; program_version?: string | null; committed?: boolean | null }
export interface ProgramDayRow {
  id: string;
  week_num: number;
  day_num: number;
  workout_text: string | null;
  sort_order: number;
  status?: string | null;
  month_number?: number | null;
  day_type?: string | null;
  classified_archetype?: string | null;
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
      .select("id, name, program_version, committed")
      .eq("user_id", userId)
      // The program the pages show (pullPositionProgram): never one that was
      // brought in and not yet accepted.
      .neq("committed", false)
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
      .select("id, week_num, day_num, workout_text, sort_order, status, month_number, day_type, classified_archetype")
      .eq("program_id", program.id)
      .order("sort_order"),
    "program_workouts",
  ) as ProgramDayRow[] | null;
  return { program, days: days ?? [] };
}

/** The saved blocks and sets of the given logs, with the one column list
 *  each that any AI reader uses. Read ten logs at a time: one read returns at
 *  most 1,000 rows, and two months of a member who logs every set comes close
 *  to that (2026-12-06). */
export async function pullLogDetail(supa: SupabaseClient, logIds: string[]): Promise<{ blocks: WorkoutLogBlockRow[]; entries: WorkoutLogEntryRow[] }> {
  const LOGS_PER_READ = 10;
  const groups: string[][] = [];
  for (let i = 0; i < logIds.length; i += LOGS_PER_READ) groups.push(logIds.slice(i, i + LOGS_PER_READ));
  const read = await Promise.all(groups.map((ids) => Promise.all([
    supa
      .from("workout_log_blocks")
      .select("id, log_id, block_type, block_label, block_text, score, time_domain, rx, rpe, capped, capped_reps, notes, sort_order, performed_date")
      .in("log_id", ids),
    supa
      .from("workout_log_entries")
      .select("log_id, movement, sets, reps, weight, weight_unit, rpe, scaling_note, sort_order, block_id, block_label, set_number, reps_completed, hold_seconds, distance, distance_unit, calories, quality, variation, faults_observed, completed, skip_reason, prescribed_weight, prescribed_reps, counts_toward")
      .in("log_id", ids),
  ])));
  let blocks: WorkoutLogBlockRow[] = [];
  let entries: WorkoutLogEntryRow[] = [];
  for (const [blocksRes, entriesRes] of read) {
    blocks = blocks.concat((must(blocksRes, "workout_log_blocks") ?? []) as WorkoutLogBlockRow[]);
    entries = entries.concat((must(entriesRes, "workout_log_entries") ?? []) as WorkoutLogEntryRow[]);
  }
  return { blocks, entries };
}

export interface TrainedRows {
  /** The in-progress and completed logs that point at the given days. */
  logs: DayLog[];
  /** Every saved block of those logs: its kind, its result and how many of
   *  its sets were logged. day-trained.ts decides from these which logs make
   *  a day trained. */
  savedBlocks: SavedBlock[];
  /** The saved blocks and sets of the logs of `detailDayIds` (the current
   *  month and the one before): what was done on each trained day, however
   *  long ago it was logged. */
  blocks: WorkoutLogBlockRow[];
  entries: WorkoutLogEntryRow[];
}

/** The logs that can make these program days "trained" (day-trained.ts has
 *  the rule). */
export async function pullTrainedRows(supa: SupabaseClient, userId: string, workoutIds: string[], detailDayIds: string[] = []): Promise<TrainedRows> {
  if (workoutIds.length === 0) return { logs: [], savedBlocks: [], blocks: [], entries: [] };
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
  if (logs.length === 0) return { logs: [], savedBlocks: [], blocks: [], entries: [] };
  const savedBlocks = await pullSavedBlockCounts(supa, logs.map((l) => l.id));
  const wanted = new Set(detailDayIds);
  const detail = await pullLogDetail(supa, logs.filter((l) => wanted.has(l.source_id)).map((l) => l.id));
  return { logs, savedBlocks, ...detail };
}

/** One row per saved block of these logs, with a count of its logged sets (a
 *  set marked not done is left out of the count). A hundred logs a read: a
 *  log has a handful of blocks, and one read returns at most 1,000 rows. */
export async function pullSavedBlockCounts(supa: SupabaseClient, logIds: string[]): Promise<SavedBlock[]> {
  const LOGS_PER_READ = 100;
  const reads: string[][] = [];
  for (let i = 0; i < logIds.length; i += LOGS_PER_READ) reads.push(logIds.slice(i, i + LOGS_PER_READ));
  const savedBlocks: SavedBlock[] = [];
  for (const res of await Promise.all(reads.map((ids) =>
    supa
      .from("workout_log_blocks")
      .select("log_id, block_type, score, rx, rpe, workout_log_entries(count)")
      .or("completed.is.null,completed.eq.true", { referencedTable: "workout_log_entries" })
      .in("log_id", ids)
  ))) {
    for (const b of (must(res, "workout_log_blocks") ?? []) as Array<{ log_id: string; block_type: string | null; score: string | null; rx: boolean | null; rpe: number | null; workout_log_entries?: Array<{ count: number }> | null }>) {
      // The count comes with every row. A row without one is a failed read, never "no sets" (D94).
      const count = b.workout_log_entries?.[0]?.count;
      if (typeof count !== "number") throw new Error("workout_log_blocks: a saved block came back without its count of logged sets");
      savedBlocks.push({ log_id: b.log_id, block_type: b.block_type, score: b.score, sets_logged: count, rx: b.rx ?? null, rpe: b.rpe ?? null });
    }
  }
  return savedBlocks;
}

// ── The Training Log's calendar (training-calendar) ──────────────────────────

/** One read returns at most 1,000 rows, so a read that could be longer is
 *  taken a page at a time until a page comes back short. */
const ROWS_PER_READ = 1000;
async function everyRow<T>(what: string, page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message?: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += ROWS_PER_READ) {
    const rows = (must(await page(from, from + ROWS_PER_READ - 1) as { data: T[] | null; error: { message?: string } | null }, what) ?? []) as T[];
    out.push(...rows);
    if (rows.length < ROWS_PER_READ) return out;
  }
}
function inGroupsOf<T>(items: T[], size: number): T[][] {
  const groups: T[][] = [];
  for (let i = 0; i < items.length; i += size) groups.push(items.slice(i, i + size));
  return groups;
}

export interface CalendarRows {
  logs: Array<{ id: string; source_id: string | null; workout_date: string; status: string | null }>;
  blocks: Array<{ id: string; log_id: string; block_type: string | null; sort_order: number; score: string | null; rx: boolean | null; rpe: number | null; performed_date: string | null; sets_logged: number }>;
  /** The stored program days the logs point at. */
  days: Array<{ id: string; program_id: string; archived: boolean }>;
  written: Array<{ program_workout_id: string; block_type: string | null; sort_order: number; format: string | null; hidden: boolean | null }>;
  archivedProgramIds: string[];
  engineDates: string[];
  activityDates: string[];
  schedule: Array<{
    id: string; scheduled_date: string; archived: boolean | null;
    program: { program_workout_id: string; program_id: string; week_num: number; day_num: number; program_name: string | null } | null;
    engine: { engine_workout_id: string; day_type: string | null; day_number: number | null; program_type: string | null; engine_position: number | null; engine_program: string | null } | null;
  }>;
  engineSessions: Array<{ id: string; date: string; modality: string | null; units: string | null; actual_pace: number | null; total_output: number | null }>;
  timeTrials: Array<{ date: string; modality: string | null; units: string | null; calculated_rpm: number | null; total_output: number | null }>;
  /** The Engine program they are on, and its days. */
  engine: { track: string | null; days: EngineProgramDay[] };
  /** The logged sets of the newest RECENT_SESSIONS_READ sessions. */
  entries: Array<{ block_id: string; movement: string; sets: number | null; reps: number | null; reps_completed: number | null; hold_seconds: number | null; weight: number | null; weight_unit: string | null; sort_order: number }>;
  hasProgramming: boolean;
}
/** How many of the newest sessions have their sets read for the Recent
 *  workouts lines: the page lists the newest 200 sessions. */
export const RECENT_SESSIONS_READ = 200;

/** Everything the Training Log's calendar is worked out from: every log the
 *  member has, not a recent window. */
export async function pullCalendarRows(supa: SupabaseClient, userId: string): Promise<CalendarRows> {
  type Log = CalendarRows["logs"][number];
  type ScheduleRead = {
    id: string; scheduled_date: string; program_workout_id: string | null; engine_workout_id: string | null;
    engine_position: number | null; engine_program: string | null;
    program_workouts: { program_id: string; week_num: number; day_num: number; programs: { name: string | null } | null } | null;
    engine_workouts: { id: string; day_type: string | null; day_number: number | null; program_type: string | null } | null;
  };
  type EngineSessionRead = CalendarRows["engineSessions"][number];
  const [logs, programs, engine, activities, scheduleRows, timeTrials, profile, hasProgramming] = await Promise.all([
    everyRow<Log>("workout_logs", (from, to) =>
      supa.from("workout_logs").select("id, source_id, workout_date, status").eq("user_id", userId).order("id").range(from, to)),
    everyRow<{ id: string; archived_at: string | null }>("programs", (from, to) =>
      supa.from("programs").select("id, archived_at").eq("user_id", userId).order("id").range(from, to)),
    everyRow<EngineSessionRead>("engine_workout_sessions", (from, to) =>
      supa.from("engine_workout_sessions").select("id, date, modality, units, actual_pace, total_output").eq("user_id", userId).eq("completed", true).order("id").range(from, to)),
    everyRow<{ date: string }>("athlete_activities", (from, to) =>
      supa.from("athlete_activities").select("id, date").eq("user_id", userId).order("id").range(from, to)),
    everyRow<ScheduleRead>("training_schedule", (from, to) =>
      supa.from("training_schedule").select("id, scheduled_date, program_workout_id, engine_workout_id, engine_position, engine_program, program_workouts(program_id, week_num, day_num, programs(name)), engine_workouts(id, day_type, day_number, program_type)").eq("user_id", userId).order("id").range(from, to)),
    everyRow<CalendarRows["timeTrials"][number]>("engine_time_trials", (from, to) =>
      supa.from("engine_time_trials").select("id, date, modality, units, calculated_rpm, total_output").eq("user_id", userId).order("id").range(from, to)),
    pullProfileRow(supa, userId),
    pullEntitled(supa, userId, "programming"),
  ]);
  // The Engine program they are on, and its days: a scheduled Engine day's
  // number is read against it (schedule-text.ts scheduledEngineDay).
  const track = engineSettingsOf(profile).track;
  const engineDays = track ? await pullEngineProgramDays(supa, track) : [];
  const archivedProgramIds = programs.filter((p) => p.archived_at != null).map((p) => p.id);
  const archived = new Set(archivedProgramIds);
  const mine = new Set(programs.map((p) => p.id));

  const logIds = logs.map((l) => l.id);
  const dayIds = [...new Set(logs.map((l) => l.source_id).filter((id): id is string => !!id))];
  // Fifty logs or days a read, each read paged: a log or a day has a handful
  // of blocks.
  // Recent workouts shows one line per movement: the sets of the newest sessions.
  const recentIds = logs.slice().sort((a, b) => b.workout_date.localeCompare(a.workout_date) || b.id.localeCompare(a.id)).slice(0, RECENT_SESSIONS_READ).map((l) => l.id);
  const [blockReads, dayReads, writtenReads, entryReads] = await Promise.all([
    Promise.all(inGroupsOf(logIds, 50).map((ids) =>
      everyRow<{ id: string; log_id: string; block_type: string | null; sort_order: number; score: string | null; rx: boolean | null; rpe: number | null; performed_date: string | null; workout_log_entries?: Array<{ count: number }> | null }>("workout_log_blocks", (from, to) =>
        supa.from("workout_log_blocks")
          .select("id, log_id, block_type, sort_order, score, rx, rpe, performed_date, workout_log_entries(count)")
          .or("completed.is.null,completed.eq.true", { referencedTable: "workout_log_entries" })
          .in("log_id", ids).order("id").range(from, to)))),
    Promise.all(inGroupsOf(dayIds, 50).map((ids) =>
      everyRow<{ id: string; program_id: string }>("program_workouts", (from, to) =>
        supa.from("program_workouts").select("id, program_id").in("id", ids).order("id").range(from, to)))),
    Promise.all(inGroupsOf(dayIds, 50).map((ids) =>
      everyRow<{ program_workout_id: string; block_type: string | null; sort_order: number; hidden: boolean | null; scheme_format: { format?: string | null } | null }>("program_blocks_v2", (from, to) =>
        supa.from("program_blocks_v2").select("id, program_workout_id, block_type, sort_order, hidden, scheme_format").in("program_workout_id", ids).order("id").range(from, to)))),
    // A set marked not done is not logged work and is left out.
    Promise.all(inGroupsOf(recentIds, 50).map((ids) =>
      everyRow<CalendarRows["entries"][number] & { block_id: string | null }>("workout_log_entries", (from, to) =>
        supa.from("workout_log_entries").select("id, block_id, movement, sets, reps, reps_completed, hold_seconds, weight, weight_unit, sort_order")
          .or("completed.is.null,completed.eq.true").in("log_id", ids).order("id").range(from, to)))),
  ]);

  // A day counts as the member's only when its program is theirs.
  const days = dayReads.flat().filter((d) => mine.has(d.program_id)).map((d) => ({ id: d.id, program_id: d.program_id, archived: archived.has(d.program_id) }));
  const stored = new Set(days.map((d) => d.id));
  return {
    logs,
    blocks: blockReads.flat().map((b) => ({
      id: b.id, log_id: b.log_id, block_type: b.block_type, sort_order: b.sort_order, score: b.score, rx: b.rx ?? null, rpe: b.rpe ?? null,
      performed_date: b.performed_date, sets_logged: b.workout_log_entries?.[0]?.count ?? 0,
    })),
    days,
    written: writtenReads.flat().filter((w) => stored.has(w.program_workout_id)).map((w) => ({ program_workout_id: w.program_workout_id, block_type: w.block_type, sort_order: w.sort_order, hidden: w.hidden, format: typeof w.scheme_format?.format === "string" ? w.scheme_format.format : null })),
    archivedProgramIds,
    engineDates: engine.map((e) => e.date),
    activityDates: activities.map((a) => a.date),
    // The page shows a program row only with its day, and an Engine row only
    // with its workout: a row whose day or workout is gone is not shown.
    schedule: scheduleRows
      .filter((s) => (s.program_workout_id && s.program_workouts) || (s.engine_workout_id && s.engine_workouts))
      .map((s) => ({
        id: s.id, scheduled_date: s.scheduled_date,
        archived: s.program_workout_id && s.program_workouts ? archived.has(s.program_workouts.program_id) : null,
        program: s.program_workout_id && s.program_workouts
          ? { program_workout_id: s.program_workout_id, program_id: s.program_workouts.program_id, week_num: s.program_workouts.week_num, day_num: s.program_workouts.day_num, program_name: s.program_workouts.programs?.name?.trim() || null }
          : null,
        engine: s.engine_workout_id && s.engine_workouts
          ? { engine_workout_id: s.engine_workout_id, day_type: s.engine_workouts.day_type, day_number: s.engine_workouts.day_number, program_type: s.engine_workouts.program_type, engine_position: s.engine_position, engine_program: s.engine_program }
          : null,
      })),
    engineSessions: engine,
    timeTrials,
    engine: { track, days: engineDays },
    entries: entryReads.flat().filter((e): e is CalendarRows["entries"][number] => typeof e.block_id === "string"),
    hasProgramming,
  };
}

// ── The Training Log's Overview and add-training list (training-overview) ────

/** Every program of the member, with its name and when it was made. */
export async function pullProgramList(supa: SupabaseClient, userId: string): Promise<Array<{ id: string; name: string | null; created_at: string; archived_at: string | null }>> {
  return await everyRow("programs", (from, to) =>
    supa.from("programs").select("id, name, created_at, archived_at").eq("user_id", userId).order("id").range(from, to));
}

/** Every day row of these programs, with its month and whether it is written yet. */
export async function pullProgramDayMonths(supa: SupabaseClient, programIds: string[]): Promise<Array<{ program_id: string; month_number: number | null; status: string | null }>> {
  if (programIds.length === 0) return [];
  const reads = await Promise.all(inGroupsOf(programIds, 50).map((ids) =>
    everyRow<{ program_id: string; month_number: number | null; status: string | null }>("program_workouts", (from, to) =>
      supa.from("program_workouts").select("id, program_id, month_number, status").in("program_id", ids).order("id").range(from, to))));
  return reads.flat();
}

/** The logged sets of these blocks: a set marked not done is left out. */
export async function pullLoggedWeights(supa: SupabaseClient, blockIds: string[]): Promise<Array<{ block_id: string; movement: string; weight: number | null; weight_unit: string | null }>> {
  const reads = await Promise.all(inGroupsOf(blockIds, 50).map((ids) =>
    everyRow<{ block_id: string; movement: string; weight: number | null; weight_unit: string | null }>("workout_log_entries", (from, to) =>
      supa.from("workout_log_entries").select("id, block_id, movement, weight, weight_unit")
        .in("block_id", ids).or("completed.is.null,completed.eq.true").order("id").range(from, to))));
  return reads.flat().map((e) => ({ block_id: e.block_id, movement: e.movement, weight: e.weight, weight_unit: e.weight_unit }));
}

// ── The Training Log's Strength and Accessory tabs (training-lifts) ──────────

export interface LiftRows {
  logs: Array<{ id: string; workout_date: string; status: string | null }>;
  blocks: Array<{ id: string; log_id: string; performed_date: string | null; rpe: number | null }>;
  sets: Array<{
    id: string; log_id: string; block_id: string | null; movement: string; sets: number | null; reps: number | null;
    weight: number | null; weight_unit: string | null; rpe: number | null; set_number: number | null; reps_completed: number | null;
    hold_seconds: number | null; quality: string | null; faults_observed: string[] | null; sort_order: number | null; counts_toward: string | null;
    variation: string | null; scaling_note: string | null;
  }>;
}

/** Every session of the member, its saved blocks of one kind, and the logged
 *  sets of those blocks (a set marked not done is left out). */
export async function pullLiftRows(supa: SupabaseClient, userId: string, blockType: string): Promise<LiftRows> {
  const logs = await everyRow<LiftRows["logs"][number]>("workout_logs", (from, to) =>
    supa.from("workout_logs").select("id, workout_date, status").eq("user_id", userId).order("id").range(from, to));
  const blockReads = await Promise.all(inGroupsOf(logs.map((l) => l.id), 50).map((ids) =>
    everyRow<LiftRows["blocks"][number]>("workout_log_blocks", (from, to) =>
      supa.from("workout_log_blocks").select("id, log_id, performed_date, rpe").eq("block_type", blockType).in("log_id", ids).order("id").range(from, to))));
  const blocks = blockReads.flat();
  const setReads = await Promise.all(inGroupsOf(blocks.map((b) => b.id), 50).map((ids) =>
    everyRow<LiftRows["sets"][number]>("workout_log_entries", (from, to) =>
      supa.from("workout_log_entries")
        .select("id, log_id, block_id, movement, sets, reps, weight, weight_unit, rpe, set_number, reps_completed, hold_seconds, quality, faults_observed, sort_order, counts_toward, variation, scaling_note")
        .in("block_id", ids).or("completed.is.null,completed.eq.true").order("id").range(from, to))));
  return { logs, blocks, sets: setReads.flat() };
}

export interface CardioRows {
  logs: LiftRows["logs"];
  blocks: Array<{
    id: string; log_id: string; performed_date: string | null; cardio_modality: string | null; avg_power_watts: number | string | null;
    avg_w_per_kg: number | string | null; joules: number | string | null; work_seconds: number | string | null; time_domain: string | null;
  }>;
}

/** Every session of the member and its saved cardio blocks. */
export async function pullCardioRows(supa: SupabaseClient, userId: string): Promise<CardioRows> {
  const logs = await everyRow<CardioRows["logs"][number]>("workout_logs", (from, to) =>
    supa.from("workout_logs").select("id, workout_date, status").eq("user_id", userId).order("id").range(from, to));
  const reads = await Promise.all(inGroupsOf(logs.map((l) => l.id), 50).map((ids) =>
    everyRow<CardioRows["blocks"][number]>("workout_log_blocks", (from, to) =>
      supa.from("workout_log_blocks").select("id, log_id, performed_date, cardio_modality, avg_power_watts, avg_w_per_kg, joules, work_seconds, time_domain")
        .eq("block_type", "cardio").in("log_id", ids).order("id").range(from, to))));
  return { logs, blocks: reads.flat() };
}

export interface MetconRows {
  logs: LiftRows["logs"];
  blocks: Array<{
    id: string; log_id: string; block_label: string | null; block_text: string | null; score: string | null; rx: boolean | null;
    rpe: number | null; capped: boolean | null; time_domain: string | null;
    avg_power_watts: number | string | null; avg_w_per_kg: number | string | null; joules: number | string | null;
    work_seconds: number | string | null; notes: string | null; performed_date: string | null; sort_order: number | null;
    body_mass_was_default: boolean | null; power_skip_reason: string | null;
  }>;
  lines: Array<{ id: string; block_id: string | null; movement: string | null; faults_observed: string[] | null; sort_order: number | null }>;
}

/** Every session of the member, its saved metcon blocks and their movement
 *  lines (a line marked not done is left out). */
export async function pullMetconRows(supa: SupabaseClient, userId: string): Promise<MetconRows> {
  const logs = await everyRow<MetconRows["logs"][number]>("workout_logs", (from, to) =>
    supa.from("workout_logs").select("id, workout_date, status").eq("user_id", userId).order("id").range(from, to));
  const blockReads = await Promise.all(inGroupsOf(logs.map((l) => l.id), 50).map((ids) =>
    everyRow<MetconRows["blocks"][number]>("workout_log_blocks", (from, to) =>
      supa.from("workout_log_blocks")
        .select("id, log_id, block_label, block_text, score, rx, rpe, capped, time_domain, avg_power_watts, avg_w_per_kg, joules, work_seconds, notes, performed_date, sort_order, body_mass_was_default, power_skip_reason")
        .eq("block_type", "metcon").in("log_id", ids).order("id").range(from, to))));
  const blocks = blockReads.flat();
  const lineReads = await Promise.all(inGroupsOf(blocks.map((b) => b.id), 50).map((ids) =>
    everyRow<MetconRows["lines"][number]>("workout_log_entries", (from, to) =>
      supa.from("workout_log_entries").select("id, block_id, movement, faults_observed, sort_order")
        .in("block_id", ids).or("completed.is.null,completed.eq.true").order("id").range(from, to))));
  return { logs, blocks, lines: lineReads.flat() };
}

export interface PoolRows {
  days: Array<{ id: string; program_id: string; week_num: number; day_num: number; sort_order: number | null; status: string | null }>;
  written: Array<{ program_workout_id: string; block_type: string | null; block_label: string | null; block_scheme: string | null; sort_order: number; movements: Array<{ movement: string; sort_order: number }> }>;
  scheduledDayIds: string[];
  scheduledEngineIds: string[];
  engineDayNumbers: Array<number | null>;
  /** Their Engine program's days, the catalog days those serve, and the
   *  months unlocked for them as saved; null when they are on no Engine program. */
  engine: { days: EngineProgramDay[]; catalog: Array<{ id: string; day_number: number; day_type: string }>; monthsUnlocked: number | null } | null;
}

/** What the add-training list is worked out from, beside the member's logs:
 *  the days of these (live) programs and what is written on them, what is
 *  already on the calendar, and which Engine days have been done. */
export async function pullPoolRows(supa: SupabaseClient, userId: string, programIds: string[]): Promise<PoolRows> {
  type Day = PoolRows["days"][number];
  const [dayReads, schedule, engine, profile] = await Promise.all([
    Promise.all(inGroupsOf(programIds, 50).map((ids) =>
      everyRow<Day>("program_workouts", (from, to) =>
        supa.from("program_workouts").select("id, program_id, week_num, day_num, sort_order, status").in("program_id", ids).order("id").range(from, to)))),
    everyRow<{ program_workout_id: string | null; engine_workout_id: string | null }>("training_schedule", (from, to) =>
      supa.from("training_schedule").select("id, program_workout_id, engine_workout_id").eq("user_id", userId).order("id").range(from, to)),
    everyRow<{ program_day_number: number | null }>("engine_workout_sessions", (from, to) =>
      supa.from("engine_workout_sessions").select("id, program_day_number").eq("user_id", userId).eq("completed", true).order("id").range(from, to)),
    pullProfileRow(supa, userId),
  ]);
  const track = engineSettingsOf(profile).track;
  const engineDays = track ? await pullEngineProgramDays(supa, track) : [];
  const catalog = track
    ? (await pullEngineCatalogDays(supa, engineDays.map((d) => d.engine_workout_day_number).filter((n): n is number => n != null))) as unknown as Array<{ id: string; day_number: number; day_type: string }>
    : [];
  const months = (profile as Record<string, unknown> | null)?.engine_months_unlocked;
  const days = dayReads.flat();
  const writtenReads = await Promise.all(inGroupsOf(days.filter((d) => d.status !== "outline").map((d) => d.id), 50).map((ids) =>
    everyRow<{ program_workout_id: string; block_type: string | null; block_label: string | null; block_scheme: string | null; sort_order: number; program_movements_v2: Array<{ movement: string; sort_order: number }> | null }>("program_blocks_v2", (from, to) =>
      supa.from("program_blocks_v2").select("id, program_workout_id, block_type, block_label, block_scheme, sort_order, program_movements_v2(movement, sort_order)")
        .in("program_workout_id", ids).order("id").range(from, to))));
  return {
    days,
    written: writtenReads.flat().map((b) => ({ program_workout_id: b.program_workout_id, block_type: b.block_type, block_label: b.block_label, block_scheme: b.block_scheme, sort_order: b.sort_order, movements: b.program_movements_v2 ?? [] })),
    scheduledDayIds: schedule.map((s) => s.program_workout_id).filter((id): id is string => !!id),
    scheduledEngineIds: schedule.map((s) => s.engine_workout_id).filter((id): id is string => !!id),
    engineDayNumbers: engine.map((e) => e.program_day_number),
    engine: track ? { days: engineDays, catalog: catalog.map((w) => ({ id: w.id, day_number: w.day_number, day_type: w.day_type })), monthsUnlocked: typeof months === "number" && Number.isFinite(months) ? months : null } : null,
  };
}

// ── Where a member stands in a program (program-position) ────────────────────

export interface PositionProgram { id: string; name: string | null; program_version: string | null; generated_months: number | null; archived_at: string | null }
/** One program the member owns: the one named, or with no id their newest
 *  that is committed and not archived (the one Home shows). null with none. */
export async function pullPositionProgram(supa: SupabaseClient, userId: string, programId: string | null): Promise<PositionProgram | null> {
  const cols = "id, name, program_version, generated_months, archived_at";
  if (programId) {
    return must(await supa.from("programs").select(cols).eq("id", programId).eq("user_id", userId).maybeSingle(), "programs") as PositionProgram | null;
  }
  return must(
    await supa.from("programs").select(cols).eq("user_id", userId).neq("committed", false).is("archived_at", null)
      .order("created_at", { ascending: false }).limit(1).maybeSingle(),
    "programs",
  ) as PositionProgram | null;
}

/** The program a day belongs to. null when there is no such day. */
export async function pullDayProgramId(supa: SupabaseClient, workoutId: string): Promise<string | null> {
  const row = must(await supa.from("program_workouts").select("program_id").eq("id", workoutId).maybeSingle(), "program_workouts") as { program_id: string } | null;
  return row?.program_id ?? null;
}

export interface PositionDayRow { id: string; month_number: number | null; week_num: number; day_num: number; status: string | null }
/** Every day of a program, written or outline. */
export async function pullPositionDays(supa: SupabaseClient, programId: string): Promise<PositionDayRow[]> {
  return (must(
    await supa.from("program_workouts").select("id, month_number, week_num, day_num, status").eq("program_id", programId).order("sort_order"),
    "program_workouts",
  ) ?? []) as PositionDayRow[];
}

const IDS_PER_READ = 60;
const idGroups = (ids: string[]) => Array.from({ length: Math.ceil(ids.length / IDS_PER_READ) }, (_, i) => ids.slice(i * IDS_PER_READ, i * IDS_PER_READ + IDS_PER_READ));

export interface PositionLogRow { id: string; source_id: string | null; status: string | null; created_at: string | null }
/** Every log the member has on these program days, whatever its status. */
export async function pullPositionLogs(supa: SupabaseClient, userId: string, workoutIds: string[]): Promise<PositionLogRow[]> {
  const out: PositionLogRow[] = [];
  for (const res of await Promise.all(idGroups(workoutIds).map((ids) =>
    supa.from("workout_logs").select("id, source_id, status, created_at").eq("user_id", userId).in("source_id", ids)
  ))) out.push(...((must(res, "workout_logs") ?? []) as PositionLogRow[]));
  return out;
}

/** Every written block of these days: its kind, its place and whether the
 *  member had the coach hide it. */
export interface WrittenBlockKind { id: string; program_workout_id: string; block_type: string | null; sort_order: number; hidden: boolean | null }
export async function pullWrittenBlockKinds(supa: SupabaseClient, workoutIds: string[]): Promise<WrittenBlockKind[]> {
  const out: WrittenBlockKind[] = [];
  for (const res of await Promise.all(idGroups(workoutIds).map((ids) =>
    supa.from("program_blocks_v2").select("id, program_workout_id, block_type, sort_order, hidden").in("program_workout_id", ids)
  ))) out.push(...((must(res, "program_blocks_v2") ?? []) as WrittenBlockKind[]));
  return out;
}

/** The kinds of block the member has asked to have hidden in every week
 *  still to be written (hidden-blocks.ts). A read that fails is "none" and
 *  is logged: a week is then written with nothing hidden, which the member
 *  can see and ask the coach to put right; it never stops a week being
 *  written or a message being answered. */
export async function pullHiddenBlockTypes(supa: SupabaseClient, userId: string): Promise<string[]> {
  const { data, error } = await supa.from("member_hidden_block_types").select("block_types").eq("user_id", userId).maybeSingle();
  if (error) { console.error(JSON.stringify({ tag: "hidden_block_types_read_failed", user: userId, error: error.message })); return []; }
  const list = (data as { block_types?: unknown } | null)?.block_types;
  return Array.isArray(list) ? list.filter((t): t is string => typeof t === "string") : [];
}

/** When each month of a program was built, and, where its last attempt to
 *  write a week failed, when the weekly job tries again (week-retry.ts: the
 *  job's own rule, so the page states the time the job acts on). */
export async function pullMonthStarts(supa: SupabaseClient, programId: string): Promise<Array<{ month_number: number; created_at: string | null; retry_at: string | null }>> {
  const rows = (must(
    await supa.from("program_month_skeletons").select("month_number, created_at, last_fill_error, last_fill_attempt_at").eq("program_id", programId),
    "program_month_skeletons",
  ) ?? []) as Array<{ month_number: number; created_at: string | null; last_fill_error: string | null; last_fill_attempt_at: string | null }>;
  const retry = await pullWeekRetryTimes(supa, programId, rows);
  return rows.map((r) => ({ month_number: r.month_number, created_at: r.created_at, retry_at: retry.get(r.month_number) ?? null }));
}
/** The retry time of each month that is waiting after a failed attempt. */
async function pullWeekRetryTimes(
  supa: SupabaseClient, programId: string,
  months: Array<{ month_number: number; created_at?: string | null; last_fill_error?: string | null; last_fill_attempt_at?: string | null }>,
): Promise<Map<number, string>> {
  if (months.length === 0) return new Map();
  const jobs = (must(
    await supa.from("program_jobs").select(WEEK_JOB_COLUMNS).eq("program_id", programId).order("created_at", { ascending: false }).limit(WEEK_JOB_READ_LIMIT),
    "program_jobs",
  ) ?? []) as unknown as Array<{ status: string | null; created_at: string; month: unknown; fill: unknown }>;
  return retryTimesByMonth(months, weekJobRecords(jobs));
}

/** The member's newest program job still running (pending or processing,
 *  heard from since `sinceIso`), with the week it is writing if it is a week
 *  job. null with none. */
export async function pullJobInFlight(supa: SupabaseClient, userId: string, sinceIso: string): Promise<{ job_id: string; week: number | null; month: number | null } | null> {
  const row = must(
    await supa.from("program_jobs")
      .select("id, fill:resume_state->weeklyFill, month:resume_state->continuation->monthNumber")
      .eq("user_id", userId).in("status", ["pending", "processing"]).gte("updated_at", sinceIso)
      .order("created_at", { ascending: false }).limit(1).maybeSingle(),
    "program_jobs",
  ) as { id: string; fill: { weekNum?: unknown } | null; month: unknown } | null;
  if (!row?.id) return null;
  const week = Number(row.fill?.weekNum);
  const month = Number(row.month);
  return {
    job_id: row.id,
    week: Number.isInteger(week) && week > 0 ? week : null,
    month: Number.isInteger(month) && month > 0 ? month : null,
  };
}

/** The written blocks of one day, in order, each with its movements' names in order. */
export async function pullDayOutline(supa: SupabaseClient, workoutId: string): Promise<Array<{ block_type: string; block_scheme: string | null; movements: string[] }>> {
  const blocks = (must(
    await supa.from("program_blocks_v2").select("id, block_type, block_scheme, sort_order").eq("program_workout_id", workoutId).order("sort_order"),
    "program_blocks_v2",
  ) ?? []) as Array<{ id: string; block_type: string; block_scheme: string | null }>;
  if (blocks.length === 0) return [];
  const movements = (must(
    await supa.from("program_movements_v2").select("block_id, movement, sort_order").in("block_id", blocks.map((b) => b.id)).order("sort_order"),
    "program_movements_v2",
  ) ?? []) as Array<{ block_id: string; movement: string | null }>;
  return blocks.map((b) => ({
    block_type: b.block_type,
    block_scheme: b.block_scheme,
    movements: movements.filter((m) => m.block_id === b.id).map((m) => m.movement ?? "").filter(Boolean),
  }));
}

/** One month's stored plan, as program_month_skeletons holds it. */
export interface MonthPlanRow {
  id: string;
  /** When the weekly job next tries to write this month's week, after a failed attempt; null when it is not waiting. */
  retry_at?: string | null;
  month_number: number;
  skeleton: unknown;
  composed_metcons: unknown[] | null;
  written_weeks: unknown[] | null;
  replan_count: number | null;
  built_from: unknown;
  /** When the month was built. */
  created_at?: string | null;
}

/** The stored plans of the given months of one program. */
export async function pullMonthPlans(supa: SupabaseClient, programId: string, months: number[]): Promise<MonthPlanRow[]> {
  const wanted = [...new Set(months.filter((m) => Number.isInteger(m) && m >= 1))];
  if (wanted.length === 0) return [];
  const rows = must(
    await supa
      .from("program_month_skeletons")
      .select("id, month_number, skeleton, composed_metcons, written_weeks, replan_count, built_from, created_at, last_fill_error, last_fill_attempt_at")
      .eq("program_id", programId)
      .in("month_number", wanted),
    "program_month_skeletons",
  ) as Array<MonthPlanRow & { last_fill_error?: string | null; last_fill_attempt_at?: string | null }> | null;
  const retry = await pullWeekRetryTimes(supa, programId, rows ?? []);
  return (rows ?? []).map((r) => ({ ...r, retry_at: retry.get(r.month_number) ?? null }));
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
  /** The member's saved time zone. "" only in the empty value of a read that failed. */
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

/** A logged Engine session with what says which stored workout it was. */
export type EngineSessionLink = EngineSessionRow & {
  created_at: string;
  program_version: string | null;
  sequence_position: number | null;
  program_day_number: number | null;
};
/** A day the sequencer wrote for the member, at a position of their program. */
export interface EngineSequencedDayLink { program_version: string; sequence_position: number; engine_workout_id: string; created_at: string }

/** The workout a session was saved against, as the session itself says
 *  (workout_data.workout_id, written by engine-session-save). null on a
 *  session saved before it was kept. */
export function savedWorkoutIdOf(session: { workout_data?: unknown }): string | null {
  const id = (session.workout_data as { workout_id?: unknown } | null | undefined)?.workout_id;
  return typeof id === "string" && id !== "" ? id : null;
}

/**
 * The stored workout a logged Engine session was.
 *
 * A session saved since 2026-12-19 says which (workout_data.workout_id): that
 * is read back. An older session does not say. It saved the catalog day's
 * number, and the catalog day is read by that number: a saved fact. But where
 * the sequencer had written a day for that position by then, the session may
 * have been that day instead, and nothing saved says which: no workout is
 * given for it (D115, owner 2026-12-19: nothing is worked out after the fact).
 * Only a workout of the session's own type counts.
 */
export function engineWorkoutOfSession(
  session: EngineSessionLink,
  sequenced: EngineSequencedDayLink[],
  workoutsById: Map<string, CatalogEngineDay>,
  catalogByDay: Map<number, CatalogEngineDay>,
): CatalogEngineDay | null {
  // The session says which workout it was (saved with it since 2026-12-19,
  // D95): that is the answer, read back as saved. Nothing is worked out.
  const savedId = savedWorkoutIdOf(session);
  if (savedId) return workoutsById.get(savedId) ?? null;
  // A session saved before then does not say. Where a sequencer day stood at
  // its position by then, which of the two it was is not on file.
  const sequencerDayStood = sequenced.some((o) => o.program_version === session.program_version && o.sequence_position === session.sequence_position && o.created_at <= session.created_at);
  if (sequencerDayStood) return null;
  const workout = session.program_day_number != null ? catalogByDay.get(session.program_day_number) : undefined;
  return workout && workout.day_type === session.day_type ? workout : null;
}

/** Each session with its stored workout read and attached. */
async function withEngineWorkouts(supa: SupabaseClient, userId: string, sessions: EngineSessionLink[]): Promise<EngineSessionRow[]> {
  if (sessions.length === 0) return [];
  const sequenced = (must(
    await supa.from("engine_user_day_overrides").select("program_version, sequence_position, engine_workout_id, created_at").eq("user_id", userId),
    "engine_user_day_overrides",
  ) ?? []) as EngineSequencedDayLink[];
  const ids = [...new Set([...sequenced.map((o) => o.engine_workout_id), ...sessions.map(savedWorkoutIdOf).filter((id): id is string => !!id)])];
  const dayNumbers = [...new Set(sessions.map((s) => s.program_day_number).filter((n): n is number => typeof n === "number"))];
  const [writtenRes, catalogRes] = await Promise.all([
    supa.from("engine_workouts").select(SEQUENCED_DAY_COLUMNS).in("id", ids),
    supa.from("engine_workouts").select(SEQUENCED_DAY_COLUMNS).eq("program_type", "main_5day").in("day_number", dayNumbers),
  ]);
  const workoutsById = new Map(((must(writtenRes, "engine_workouts") ?? []) as unknown as Array<CatalogEngineDay & { id: string }>).map((w) => [w.id, w]));
  const catalogByDay = new Map(((must(catalogRes, "engine_workouts") ?? []) as unknown as CatalogEngineDay[]).map((w) => [w.day_number, w]));
  return sessions.map((s) => ({ ...s, workout: engineWorkoutOfSession(s, sequenced, workoutsById, catalogByDay) }));
}

/** What the member logged in the last `days` days: program and manual logs
 *  with their blocks and entries, and completed Engine sessions. */
export async function pullRecentTraining(supa: SupabaseClient, userId: string, days: number): Promise<RecentTrainingRows> {
  const profileRow = must(await profileWithZone(supa, userId, "timezone"), "profiles") as { timezone?: string | null } | null;
  // Their own zone and no other (D96). With none saved this read fails, and
  // every text written from it says it could not be read.
  const timezone = validZone(profileRow?.timezone ?? null);
  if (!timezone) {
    console.error("[member-record] the member's time zone is not saved or is not a real zone:", userId);
    throw new MemberZoneError();
  }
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
      .select("id, date, created_at, program_version, sequence_position, program_day_number, day_type, modality, units, target_pace, actual_pace, total_output, performance_ratio, average_heart_rate, peak_heart_rate, perceived_exertion, workout_data")
      .eq("user_id", userId)
      .eq("completed", true)
      .gte("date", cutoffStr)
      .order("date", { ascending: false }),
  ]);
  const logs = (must(logsRes, "workout_logs") ?? []) as Array<WorkoutLogRow & { source_id?: string | null }>;
  const sessionRows = (must(engineRes, "engine_workout_sessions") ?? []) as EngineSessionLink[];
  const engineSessions = await withEngineWorkouts(supa, userId, sessionRows);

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
  ({ blocks, entries } = await pullLogDetail(supa, logIds));
  return { timezone, days, logs, blocks, entries, engineSessions, archivedDayIds };
}

export interface OutsideTrainingRows {
  /** Activities the member logged outside their programs, newest first. */
  activities: ActivityRow[];
  /** Their observed benchmark results, newest first. */
  benchmarks: BenchmarkRow[];
}

/** The member's current benchmark results in one unit: what a new result of
 *  the same name replaces. */
export async function pullCurrentBenchmarks(supa: SupabaseClient, userId: string, unit: string): Promise<Array<{ id: string; name: string }>> {
  const res = await supa.from("athlete_benchmarks").select("id, name").eq("user_id", userId).eq("is_current", true).eq("unit", unit);
  return (must(res, "athlete_benchmarks") ?? []) as Array<{ id: string; name: string }>;
}

/** Training logged outside the program, and observed benchmarks. */
export async function pullOutsideTraining(supa: SupabaseClient, userId: string): Promise<OutsideTrainingRows> {
  // Every row, not the newest N: the totals written from these are said to be
  // exact, so nothing may be left unread (D94).
  const [acts, bms] = await Promise.all([
    everyRow<ActivityRow & { id: string }>("athlete_activities", (from, to) =>
      supa.from("athlete_activities")
        .select("id, date, raw_text, workout_type, activity_type, duration_minutes, distance, distance_unit, calories, score, rpe, avg_hr, peak_hr, parsed, is_benchmark")
        .eq("user_id", userId).order("id").range(from, to)),
    everyRow<BenchmarkRow & { id: string }>("athlete_benchmarks", (from, to) =>
      supa.from("athlete_benchmarks").select("id, name, value, unit, date, is_current").eq("user_id", userId).order("id").range(from, to)),
  ]);
  const newestFirst = <T extends { date: string }>(rows: T[]) => [...rows].sort((x, y) => y.date.localeCompare(x.date));
  return { activities: newestFirst(acts), benchmarks: newestFirst(bms) };
}

// ── The pulls the bundle was built from ──────────────────────────────────────

/** The member's official competition history, from the competition service
 *  (not our database). Null when they have not linked it. Throws when they
 *  have and the service did not answer. */
export const COMPETITION_INCLUDE = ["all_results", "competency", "signature", "power_profile"];
export async function pullLinkedCompetition(competitionAthleteId: unknown): Promise<Tier4Bundle | null> {
  if (!competitionAthleteId) return null;
  const bundle = await fetchTier4Bundle(competitionAthleteId as Parameters<typeof fetchTier4Bundle>[0], { include: COMPETITION_INCLUDE });
  // A linked member whose history did not come back is a failed read, never
  // "not linked" (owner, 2026-12-18, D64): every reader is told so.
  if (!bundle) throw new Error("the competition service did not answer for a linked member");
  return bundle;
}

/** The same, with competition power as the member's screens show it
 *  (competition-power.ts): the official results rescaled to the bodyweight
 *  on file, together with the workouts they logged themselves. Throws when
 *  anything those figures need cannot be read: no reader is given a partial
 *  set (D64). */
export async function pullLinkedCompetitionWithPower(
  supa: SupabaseClient,
  userId: string,
  profile: Section<ProfileRow | null>,
): Promise<Tier4Bundle | null> {
  const bundle = await pullLinkedCompetition(profile.data?.competition_athlete_id);
  if (!bundle) return null;
  if (profile.status === "failed") throw new Error("the profile could not be read");
  const logged = await pullLoggedCompetitionResults(supa, userId);
  let catalog: CatalogPowerWorkout[] = [];
  if (logged.length > 0) {
    const workouts = ((await getCompetitionCatalog()).payload as { workouts?: CatalogPowerWorkout[] } | null)?.workouts;
    if (!Array.isArray(workouts)) throw new Error("the competition workout list could not be read");
    catalog = workouts;
  }
  const memberKg = bodyweightKg(profile.data?.bodyweight, profile.data?.units);
  return { ...bundle, power_shown: powerForReaders(powerAnswer(bundle.all_results ?? [], logged, catalog, memberKg), bundle.power_profile ?? null) };
}

/** A member's logged program metcons that carry a percentile, newest first,
 *  each with the movements logged against it (by block, or for older rows
 *  with no block id, by the block's label). For the admin's view of a member. */
export async function pullScoredMetconBlocks(supa: SupabaseClient, userId: string): Promise<Array<{ workout_date: string; block_label: string | null; time_domain: string | null; percentile: number; movements: string[] }>> {
  const logs = await everyRow<{ id: string; workout_date: string }>("workout_logs", (from, to) =>
    supa.from("workout_logs").select("id, workout_date").eq("user_id", userId).order("id").range(from, to));
  if (logs.length === 0) return [];
  const dateOf = new Map(logs.map((l) => [l.id, l.workout_date]));
  const groups = inGroupsOf(logs.map((l) => l.id), 50);
  const blocks = (await Promise.all(groups.map((ids) =>
    everyRow<{ id: string; log_id: string; block_label: string | null; time_domain: string | null; percentile: number | string }>("workout_log_blocks", (from, to) =>
      supa.from("workout_log_blocks").select("id, log_id, block_label, time_domain, percentile").in("log_id", ids).eq("block_type", "metcon").not("percentile", "is", null).order("id").range(from, to))))).flat();
  if (blocks.length === 0) return [];
  const entries = (await Promise.all(inGroupsOf([...new Set(blocks.map((b) => b.log_id))], 50).map((ids) =>
    everyRow<{ log_id: string; block_id: string | null; block_label: string | null; movement: string | null }>("workout_log_entries", (from, to) =>
      supa.from("workout_log_entries").select("id, log_id, block_id, block_label, movement").in("log_id", ids).not("movement", "is", null).order("id").range(from, to))))).flat();
  return blocks
    .map((b) => ({
      workout_date: dateOf.get(b.log_id) as string,
      block_label: b.block_label,
      time_domain: b.time_domain,
      percentile: Number(b.percentile),
      movements: [...new Set(entries.filter((e) => e.log_id === b.log_id && (e.block_id === b.id || (e.block_id == null && e.block_label === b.block_label))).map((e) => e.movement as string))],
    }))
    .filter((b) => Number.isFinite(b.percentile))
    .sort((x, y) => y.workout_date.localeCompare(x.workout_date));
}

/** Competition workouts the member logged by hand, newest first (latest 50). */
export async function pullLoggedCompetition(supa: SupabaseClient, userId: string): Promise<Array<Record<string, unknown>>> {
  const res = await supa
    .from("competition_workout_results")
    .select(
      "workout_name, movements, time_domain, classification, score_type, score_value, finished, worldwide_percentile, cohort_percentile, avg_power_watts, avg_w_per_kg, performed_at",
    )
    .eq("user_id", userId)
    .order("performed_at", { ascending: false })
    .limit(LOGGED_COMPETITION_READ_LIMIT);
  return (must(res, "competition_workout_results") ?? []) as Array<Record<string, unknown>>;
}

/** One competition workout the member logged by hand, as the competition
 *  screens read it. */
export interface LoggedCompetitionResult {
  competition_workout_id: string;
  worldwide_percentile: number | null;
  worldwide_rank: number | null;
  field_size: number | null;
  avg_power_watts: number | null;
  avg_w_per_kg: number | null;
  performed_at: string | null;
  /** The result as the member entered it, and what it measures. */
  score_value?: number | null;
  score_type?: string | null;
  /** Their place in their age division, where the service had one. */
  cohort_percentile?: number | null;
  cohort_size?: number | null;
  joules?: number | null;
}

/** Every competition workout the member logged by hand. No limit: the
 *  competition screens count all of them. */
export async function pullLoggedCompetitionResults(supa: SupabaseClient, userId: string): Promise<LoggedCompetitionResult[]> {
  const res = await supa
    .from("competition_workout_results")
    .select("competition_workout_id, worldwide_percentile, worldwide_rank, field_size, avg_power_watts, avg_w_per_kg, performed_at, score_value, score_type, cohort_percentile, cohort_size, joules")
    .eq("user_id", userId);
  return (must(res, "competition_workout_results") ?? []) as LoggedCompetitionResult[];
}

/** Every set the member logged since `sinceDate` (and since the archive when
 *  there is one), as the training summary reads them. */
export async function pullLoggedSets(
  supa: SupabaseClient,
  userId: string,
  sinceDate: string,
  loggedAfter: string | null,
): Promise<Array<Record<string, unknown>>> {
  const pageOf = (from: number, to: number) => {
    let query = supa
      .from("workout_log_entries")
      .select("movement, reps, weight, weight_unit, rpe, sets, workout_log_blocks(rpe), workout_logs!inner(user_id, workout_date)")
      .eq("workout_logs.user_id", userId)
      .gte("workout_logs.workout_date", sinceDate);
    if (loggedAfter) query = query.gt("workout_logs.created_at", loggedAfter);
    return query.order("id").range(from, to);
  };
  // One read returns at most 1,000 rows, and eight weeks of a member who logs
  // every set comes close to that (2026-12-06): read on until a page is short.
  const PAGE = 1000;
  const all: Array<Record<string, unknown>> = [];
  for (let from = 0; ; from += PAGE) {
    const page = (must(await pageOf(from, from + PAGE - 1), "workout_log_entries (sets)") ?? []) as Array<Record<string, unknown>>;
    all.push(...page);
    if (page.length < PAGE) return all;
  }
}

/** The names on the movement list, A to Z. */
export async function pullMovementNames(supa: SupabaseClient): Promise<Array<{ display_name: unknown }>> {
  const res = await supa
    .from("movements")
    .select("display_name")
    .order("display_name", { ascending: true });
  return (must(res, "movements") ?? []) as Array<{ display_name: unknown }>;
}

/** The movement list with the blocks each movement is marked for. */
export async function pullMovementBlocks(supa: SupabaseClient): Promise<Array<{ display_name?: unknown; blocks?: unknown }>> {
  const res = await supa.from("movements").select("display_name, blocks");
  return (must(res, "movements (blocks)") ?? []) as Array<{ display_name?: unknown; blocks?: unknown }>;
}

export interface EvaluationRows {
  /** The latest complete profile evaluation's text. */
  profile: string | null;
  /** The latest evaluation the member has been SHOWN (complete and visible):
   *  its five parts, its one text and when it was written. Null: none. */
  shown: SavedEvaluation | null;
}

/** The member's latest finished evaluation other than `exceptId`, with the
 *  mark of the intake it was written from (null on evaluations written before
 *  the mark existed). Read when a new month asks for an evaluation: an
 *  unchanged intake reuses this one (evaluation-run.ts). */
export async function pullLastEvaluationWithMark(
  supa: SupabaseClient,
  userId: string,
  since: string | null,
  exceptId: string | null,
): Promise<{ structured: unknown; analysis: string; mark: string | null } | null> {
  let query = supa
    .from("profile_evaluations")
    .select("id, structured_evaluation, analysis, profile_snapshot")
    .eq("user_id", userId)
    .eq("status", "complete")
    .not("analysis", "is", null);
  if (since) query = query.gt("created_at", since);
  if (exceptId) query = query.neq("id", exceptId);
  const row = must(await query.order("created_at", { ascending: false }).limit(1).maybeSingle(), "profile_evaluations (last)") as
    | { structured_evaluation?: unknown; analysis?: unknown; profile_snapshot?: { intake_mark?: unknown } | null }
    | null;
  if (!row || typeof row.analysis !== "string" || !row.structured_evaluation || typeof row.structured_evaluation !== "object") return null;
  const mark = row.profile_snapshot?.intake_mark;
  return { structured: row.structured_evaluation, analysis: row.analysis, mark: typeof mark === "string" ? mark : null };
}

/** The latest evaluation the member has been shown (since the archive when
 *  there is one). An evaluation written for a month still being built is not
 *  visible yet and is not this one. */
export async function pullShownEvaluation(supa: SupabaseClient, userId: string, since: string | null): Promise<SavedEvaluation | null> {
  let query = supa
    .from("profile_evaluations")
    .select("structured_evaluation, analysis, created_at")
    .eq("user_id", userId)
    .eq("status", "complete")
    .eq("visible", true)
    .not("analysis", "is", null);
  if (since) query = query.gt("created_at", since);
  const row = must(await query.order("created_at", { ascending: false }).limit(1).maybeSingle(), "profile_evaluations (shown)") as
    | { structured_evaluation?: unknown; analysis?: unknown; created_at?: unknown }
    | null;
  if (!row) return null;
  return {
    structured: row.structured_evaluation && typeof row.structured_evaluation === "object" ? row.structured_evaluation as SavedEvaluation["structured"] : null,
    analysis: typeof row.analysis === "string" ? row.analysis : null,
    created_at: typeof row.created_at === "string" ? row.created_at : null,
  };
}

/** The member's latest evaluations (since the archive when there is one). */
export async function pullEvaluations(supa: SupabaseClient, userId: string, since: string | null): Promise<EvaluationRows> {
  let peQuery = supa
    .from("profile_evaluations")
    .select("analysis")
    .eq("user_id", userId)
    .eq("status", "complete")
    .not("analysis", "is", null);
  if (since) peQuery = peQuery.gt("created_at", since);
  // The saved AI month reviews (training_evaluations) are not read: no AI
  // has read one since the review stopped being written (2026-12-08).
  const [pe, shown] = await Promise.all([
    peQuery.order("created_at", { ascending: false }).limit(1).maybeSingle(),
    pullShownEvaluation(supa, userId, since),
  ]);
  const text = (row: unknown) => {
    const a = (row as { analysis?: unknown } | null)?.analysis;
    return a ? (a as string) : null;
  };
  return { profile: text(must(pe, "profile_evaluations")), shown };
}

export interface SignatureRows {
  header: Record<string, unknown> | null;
  vectors: Array<Record<string, unknown>>;
}

/** The member's fitted capability profile, as stored. */
export async function pullSignature(supa: SupabaseClient, userId: string): Promise<SignatureRows> {
  const [h, v] = await Promise.all([
    supa.from("athlete_signature_profiles")
      .select("level_mean, level_sd, cohort, limiter, n_evidence, fitted_at")
      .eq("user_id", userId).maybeSingle(),
    supa.from("athlete_capability_vectors")
      .select("axis, mean_pct, sd_pct, prior_sd_pct")
      .eq("user_id", userId),
  ]);
  return {
    header: (must(h, "athlete_signature_profiles") ?? null) as Record<string, unknown> | null,
    vectors: (must(v, "athlete_capability_vectors") ?? []) as Array<Record<string, unknown>>,
  };
}

/** Does the member have this feature? Admins have every feature. */
export async function pullEntitled(supa: SupabaseClient, userId: string, feature: string): Promise<boolean> {
  // Check admin role first (admins bypass all entitlement checks)
  const { data: profile } = await supa
    .from("profiles")
    .select("role")
    .eq("id", userId)
    .single();

  if (profile?.role === "admin") return true;

  // Check for active entitlement
  const { data } = await supa
    .from("user_entitlements")
    .select("id")
    .eq("user_id", userId)
    .eq("feature", feature)
    .or("expires_at.is.null,expires_at.gt." + new Date().toISOString())
    .limit(1);

  return (data?.length ?? 0) > 0;
}

// Legacy version strings → current program ids (mirrors engineService.ts).
const ENGINE_VERSION_ALIASES: Record<string, string> = {
  "5-day": "main_5day",
  "3-day": "main_3day",
};

/** The member's Engine settings, read off their profile row. */
export function engineSettingsOf(profile: ProfileRow | null): { track: string | null; startPos: number | null; sequenced: boolean } {
  const raw = typeof profile?.engine_program_version === "string" && profile.engine_program_version.trim() !== ""
    ? profile.engine_program_version.trim()
    : null;
  const day = profile?.engine_current_day;
  return {
    track: raw ? (ENGINE_VERSION_ALIASES[raw] ?? raw) : null,
    // The day they are on, as saved. With none saved it is not on file: day 1
    // is not put in its place, and no days ahead are read (every Engine
    // member had one when read on 2026-12-19).
    startPos: typeof day === "number" && day >= 1 ? day : null,
    sequenced: profile?.engine_ai_sequencing === true,
  };
}

export interface EngineRows {
  /** Has an Engine track and the Engine feature. */
  entitled: boolean;
  /** Completed sessions in the last 28 days, newest first. */
  sessions: Array<{ date: string; day_type: string | null; program_day_number: number | null }>;
  /** At least 2 sessions in 28 days and the latest within 21 days. */
  recent: boolean;
}

const NO_ENGINE: EngineRows = { entitled: false, sessions: [], recent: false };

/** The member's Engine training: what they completed in the last 28 days. */
export async function pullEngine(supa: SupabaseClient, userId: string, profile: ProfileRow | null): Promise<EngineRows> {
  const { track } = engineSettingsOf(profile);
  if (!track) return { ...NO_ENGINE };

  const entitled = await pullEntitled(supa, userId, "engine");
  if (!entitled) return { ...NO_ENGINE };

  // Completed sessions, trailing 28 days — ALL tracks. Completed Engine
  // work is real training load regardless of which track served it.
  // The window is counted from the member's own date, the date their
  // sessions are saved under (D96). With no zone saved the read fails.
  const zone = await pullMemberTimezone(supa, userId);
  if (!zone.ok) throw new Error(`timezone: ${zone.error}`);
  const today = memberDay(zone.timezone).date;
  const daysBefore = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
  const since = daysBefore(28);
  const { data: sessRows } = await supa
    .from("engine_workout_sessions")
    .select("date, day_type, program_day_number")
    .eq("user_id", userId)
    .eq("completed", true)
    .gte("date", since)
    .order("date", { ascending: false });
  const sessions = (sessRows ?? []) as EngineRows["sessions"];

  if (sessions.length < 2) return { ...NO_ENGINE, entitled, sessions };
  // Their latest session is more than 21 days before their own date today.
  if (!(sessions[0].date >= daysBefore(21))) return { ...NO_ENGINE, entitled, sessions };

  return { entitled, sessions, recent: true };
}

// ── The sections a reader asks for by name (2026-12-03) ─────────────────────
// Member information that was only ever read by the one function that used
// it. Each is a section of the record, read ONLY when a reader names it
// (loadMemberRecord's `also`), so a program build does not carry a food log.
// Rows are returned whole, as the database holds them, newest first.

type Rows = Array<Record<string, unknown>>;

async function rowsOf(
  supa: SupabaseClient, table: string, userId: string,
  opts: { order: string; limit: number; since?: { column: string; value: string } },
): Promise<Rows> {
  let q = supa.from(table).select("*").eq("user_id", userId);
  if (opts.since) q = q.gte(opts.since.column, opts.since.value);
  const res = await q.order(opts.order, { ascending: false }).limit(opts.limit);
  return (must(res, table) ?? []) as Rows;
}

/** The Engine in full: every completed session, every time trial, the pacing
 *  history per day type and machine, the machine and unit preferences, the
 *  days the sequencer rewrote that are still in force,
 *  the ones an Engine reset retired, and what each of those days prescribes.
 *  Nothing is cut at a reset: engine_reset_at is on the profile section
 *  and the reader applies it. */
export interface EngineDetailRows {
  sessions: Rows; timeTrials: Rows; pacing: Rows; preferences: Rows;
  /** The sequencer's days still in force. */
  dayOverrides: Rows;
  /** The sequencer's days an Engine reset retired: they still explain the sessions trained on them. */
  dayOverridesRetired: Rows;
  /** What each of the sequencer's days (in force or retired) prescribes. */
  sequencedDays: Rows;
  /** The Engine catalog for THIS member: their program, its days, and the days ahead of them. */
  program: EngineProgramRows;
}
/** How many positions ahead the catalog days are read: enough to find the next time trial. */
export const ENGINE_POSITIONS_AHEAD = 45;
/** The part of the Engine catalog one member's text is written from. The
 *  catalog is the same for every member; which rows are read is theirs. */
export interface EngineProgramRows {
  /** Their program, and every program they have a completed session on. */
  programs: Array<{ id: string; name: string; total_days: number | null }>;
  /** The days of their program, in order. */
  days: EngineProgramDay[];
  /** The catalog days at their next ENGINE_POSITIONS_AHEAD positions. */
  daysAhead: Rows;
  /** Every day type's name. */
  dayTypes: Array<{ id: string; name: string }>;
  /** Of the catalog days that open a month of their program, the day numbers
   *  stored as a time trial. Not set on rows read before it was kept. */
  monthFirstTrialDayNumbers?: number[];
}
const NO_ENGINE_PROGRAM: EngineProgramRows = { programs: [], days: [], daysAhead: [], dayTypes: [] };
/** The Engine catalog rows for a member on `track`, whose next session is at `currentDay`. */
export async function pullEngineProgram(supa: SupabaseClient, track: string | null, currentDay: number | null, sessionPrograms: string[]): Promise<EngineProgramRows> {
  const ids = [...new Set([...(track ? [track] : []), ...sessionPrograms])];
  if (ids.length === 0) return { ...NO_ENGINE_PROGRAM };
  const [programsRes, days, typesRes] = await Promise.all([
    supa.from("engine_programs").select("id, name, total_days").in("id", ids),
    track ? pullEngineProgramDays(supa, track) : Promise.resolve([] as EngineProgramDay[]),
    supa.from("engine_day_types").select("id, name"),
  ]);
  if (track && currentDay == null) console.error("[member-record] an Engine member has no current day saved: no days ahead are read");
  const ahead = currentDay == null ? [] : days.filter((d) => d.program_sequence_order >= currentDay).slice(0, ENGINE_POSITIONS_AHEAD);
  const dayNumbers = [...new Set(ahead.map((d) => d.engine_workout_day_number).filter((n): n is number => typeof n === "number"))];
  // The day that opens each month of their program: which of them are stored as time trials.
  const firstOfMonth = new Map<number, number>();
  for (const d of days) if (d.month != null && d.engine_workout_day_number != null && !firstOfMonth.has(d.month)) firstOfMonth.set(d.month, d.engine_workout_day_number);
  const [aheadRes, monthTrials] = await Promise.all([
    supa.from("engine_workouts").select(SEQUENCED_DAY_COLUMNS).eq("program_type", "main_5day").in("day_number", dayNumbers),
    pullTimeTrialDayNumbers(supa, [...new Set(firstOfMonth.values())]),
  ]);
  return {
    monthFirstTrialDayNumbers: [...monthTrials],
    programs: (must(programsRes, "engine_programs") ?? []) as EngineProgramRows["programs"],
    days,
    daysAhead: (must(aheadRes, "engine_workouts") ?? []) as unknown as Rows,
    dayTypes: (must(typesRes, "engine_day_types") ?? []) as EngineProgramRows["dayTypes"],
  };
}
/** What is read of a completed Engine session. */
export const ENGINE_SESSION_COLUMNS =
  "id, date, created_at, program_version, sequence_position, program_day_number, program_day, day_type, modality, units, actual_pace, target_pace, total_output, " +
  "performance_ratio, perceived_exertion, average_heart_rate, peak_heart_rate, workout_data, targets, " +
  "continuum_r, continuum_effort_s, continuum_bout_s, continuum_sustain, continuum_evidence";
/** What is read of a day the sequencer wrote. */
export const SEQUENCED_DAY_COLUMNS =
  "id, program_type, day_number, day_type, phase, month, block_count, set_rest_seconds, base_intensity_percent, block_1_params, block_2_params, block_3_params, block_4_params";
/** Every completed Engine session of the member, newest first. The ONE read
 *  of them: the Analytics page, the coach's analytics and the Engine month
 *  in review are all worked out from these. */
export async function pullEngineSessions(supa: SupabaseClient, userId: string): Promise<Rows> {
  const res = await supa.from("engine_workout_sessions").select(ENGINE_SESSION_COLUMNS).eq("user_id", userId).eq("completed", true)
    .order("date", { ascending: false }).order("created_at", { ascending: false });
  return (must(res, "engine_workout_sessions") ?? []) as unknown as Rows;
}
/** The days of one Engine program, in order: each position, the catalog day
 *  it serves, and the week and month it falls in. */
export interface EngineProgramDay { program_sequence_order: number; engine_workout_day_number: number | null; week_number: number | null; month: number | null }
export async function pullEngineProgramDays(supa: SupabaseClient, track: string): Promise<EngineProgramDay[]> {
  const res = await supa.from("engine_program_mapping").select("program_sequence_order, engine_workout_day_number, week_number, month")
    .eq("engine_program_id", track).order("program_sequence_order").limit(2000);
  return (must(res, "engine_program_mapping") ?? []) as EngineProgramDay[];
}
/** Where one position of the member's Engine program sits: its month, how
 *  long the program is, what type of day comes next, where the month's time
 *  trial is, and the sequencer's line for the day when it wrote one. The day
 *  screen used to look each of these up in the browser (owner, 2026-12-19, C1). */
export interface EngineDayPlace {
  /** False when the program has no day at this position. */
  inProgram: boolean;
  month: number | null;
  programLength: number;
  next: { position: number; day_type: string | null } | null;
  timeTrialPosition: number | null;
  reason: string | null;
  /** The name on file of every kind of day, by its id. */
  typeNames: Record<string, string>;
}
export async function pullEngineDayPlace(supa: SupabaseClient, userId: string, track: string, position: number): Promise<EngineDayPlace> {
  const days = await pullEngineProgramDays(supa, track);
  const here = days.find((d) => d.program_sequence_order === position) ?? null;
  const after = days.find((d) => d.program_sequence_order === position + 1) ?? null;
  const inMonth = here?.month != null ? days.filter((d) => d.month === here.month) : [];
  const catalogDays = [...new Set([...inMonth.map((d) => d.engine_workout_day_number), after?.engine_workout_day_number ?? null].filter((n): n is number => n != null))];
  const [written, catalog, types] = await Promise.all([
    supa.from("engine_user_day_overrides").select("sequence_position, reason, engine_workouts(day_type)")
      .eq("user_id", userId).eq("program_version", track).is("archived_at", null).in("sequence_position", [position, position + 1]),
    catalogDays.length
      ? supa.from("engine_workouts").select("day_number, day_type").eq("program_type", "main_5day").in("day_number", catalogDays)
      : Promise.resolve({ data: [], error: null }),
    supa.from("engine_day_types").select("id, name"),
  ]);
  const typeNames: Record<string, string> = {};
  for (const t of (must(types, "engine_day_types") ?? []) as unknown as Array<{ id: string; name: string | null }>) {
    if (typeof t.name === "string" && t.name.trim() !== "") typeNames[t.id] = t.name;
  }
  const overrides = (must(written, "engine_user_day_overrides") ?? []) as unknown as Array<{ sequence_position: number; reason: string | null; engine_workouts: { day_type: string } | { day_type: string }[] | null }>;
  const typeOfCatalog = new Map(((must(catalog as { data: Rows | null; error: { message?: string } | null }, "engine_workouts") ?? []) as unknown as Array<{ day_number: number; day_type: string }>).map((w) => [w.day_number, w.day_type]));
  const writtenAt = (pos: number) => overrides.find((o) => o.sequence_position === pos) ?? null;
  const writtenType = (pos: number): string | null => {
    const w = writtenAt(pos)?.engine_workouts;
    return (Array.isArray(w) ? w[0]?.day_type : w?.day_type) ?? null;
  };
  const said = writtenAt(position)?.reason;
  return {
    inProgram: here != null,
    month: here?.month ?? null,
    programLength: days.length,
    next: after ? { position: position + 1, day_type: writtenType(position + 1) ?? (after.engine_workout_day_number != null ? typeOfCatalog.get(after.engine_workout_day_number) ?? null : null) } : null,
    timeTrialPosition: inMonth.find((d) => d.engine_workout_day_number != null && typeOfCatalog.get(d.engine_workout_day_number) === "time_trial")?.program_sequence_order ?? null,
    reason: typeof said === "string" && said.trim() !== "" ? said.trim() : null,
    typeNames,
  };
}
/** Whether `programId` is an Engine program a member may be on today. */
export async function pullEngineProgramIsActive(supa: SupabaseClient, programId: string): Promise<boolean> {
  const res = await supa.from("engine_programs").select("id").eq("id", programId).eq("is_active", true).limit(1);
  return ((must(res, "engine_programs") ?? []) as unknown[]).length > 0;
}
/** Every time trial of the member, current or not. Newest first, and on one
 *  date the one saved last first: which machine is the member's primary one
 *  is decided by this order. */
export async function pullEngineTimeTrials(supa: SupabaseClient, userId: string): Promise<Rows> {
  const res = await supa.from("engine_time_trials").select("*").eq("user_id", userId)
    .order("date", { ascending: false }).order("created_at", { ascending: false }).limit(TIME_TRIALS_READ_LIMIT);
  return (must(res, "engine_time_trials") ?? []) as Rows;
}
const DAYS_PER_READ = 100;
/** Every day the sequencer wrote for the member, in force or retired, by position. */
export async function pullEngineDayOverrides(supa: SupabaseClient, userId: string): Promise<Rows> {
  const res = await supa.from("engine_user_day_overrides").select("program_version, sequence_position, engine_workout_id, reason, created_at, archived_at")
    .eq("user_id", userId).order("sequence_position");
  return (must(res, "engine_user_day_overrides") ?? []) as Rows;
}
/** What each of those days prescribes. */
export async function pullSequencedDays(supa: SupabaseClient, overrides: Rows): Promise<Rows> {
  const dayIds = [...new Set(overrides.map((o) => o.engine_workout_id).filter((id): id is string => typeof id === "string" && id !== ""))];
  const groups: string[][] = [];
  for (let i = 0; i < dayIds.length; i += DAYS_PER_READ) groups.push(dayIds.slice(i, i + DAYS_PER_READ));
  const dayReads = await Promise.all(groups.map((ids) => supa.from("engine_workouts").select(SEQUENCED_DAY_COLUMNS).in("id", ids)));
  return dayReads.flatMap((r) => (must(r, "engine_workouts") ?? []) as unknown as Rows);
}
/** The catalog days with these day numbers. The catalog is stored under the
 *  5-day program for every program: the others map onto its day numbers. */
export async function pullEngineCatalogDays(supa: SupabaseClient, dayNumbers: number[]): Promise<Rows> {
  const wanted = [...new Set(dayNumbers)];
  const groups: number[][] = [];
  for (let i = 0; i < wanted.length; i += DAYS_PER_READ) groups.push(wanted.slice(i, i + DAYS_PER_READ));
  const reads = await Promise.all(groups.map((nums) => supa.from("engine_workouts").select(SEQUENCED_DAY_COLUMNS).eq("program_type", "main_5day").in("day_number", nums)));
  return reads.flatMap((r) => (must(r, "engine_workouts") ?? []) as unknown as Rows);
}
export async function pullEngineDetail(supa: SupabaseClient, userId: string, profile: ProfileRow | null): Promise<EngineDetailRows> {
  const [sessions, timeTrials, pacing, preferences, overridesRes] = await Promise.all([
    pullEngineSessions(supa, userId),
    pullEngineTimeTrials(supa, userId),
    // The stored pacing rows are no longer read: the last-five average is
    // worked out from the sessions themselves (engine-rolling.ts), in one place.
    Promise.resolve([] as Rows),
    rowsOf(supa, "engine_user_modality_preferences", userId, { order: "user_id", limit: 50 }),
    pullEngineDayOverrides(supa, userId),
  ]);
  const overrides = overridesRes;
  const sequencedDays = await pullSequencedDays(supa, overrides);
  const { track, startPos } = engineSettingsOf(profile);
  const sessionPrograms = [...new Set(sessions.map((s) => s.program_version).filter((v): v is string => typeof v === "string" && v !== ""))];
  const program = await pullEngineProgram(supa, track, startPos, sessionPrograms);
  return {
    sessions,
    timeTrials, pacing, preferences,
    dayOverrides: overrides.filter((o) => o.archived_at == null),
    dayOverridesRetired: overrides.filter((o) => o.archived_at != null),
    sequencedDays,
    program,
  };
}

/** A member's Engine facts: their profile row and the Engine in full. */
export interface EngineMember { userId: string; profile: ProfileRow | null; engine: EngineDetailRows }
/** The Engine facts in a member record that was read with "engine_detail". */
export function engineMemberOf(record: MemberRecord): EngineMember {
  const detail = record.sections.engine_detail;
  if (!detail) throw new Error("the member record was read without engine_detail");
  const failed = [["profile", record.sections.profile], ["engine_detail", detail]].filter(([, s]) => (s as Section<unknown>).status === "failed").map(([k]) => k);
  if (failed.length) throw new Error(`the member record could not be read: ${failed.join(", ")}`);
  return { userId: record.userId, profile: record.sections.profile.data, engine: detail.data };
}
/** The same two sections of the member record, read alone. */
export async function pullEngineMember(supa: SupabaseClient, userId: string): Promise<EngineMember> {
  const profile = await pullProfileRow(supa, userId);
  return { userId, profile, engine: await pullEngineDetail(supa, userId, profile) };
}

/** The profile section alone: the member's one profile row, read once.
 *  Never throws: a read that fails is marked failed and holds null. */
export function loadMemberProfile(supa: SupabaseClient, userId: string): Promise<Section<ProfileRow | null>> {
  return section<ProfileRow | null>(null, (v) => v == null, () => pullProfileRow(supa, userId));
}

const NO_ENGINE_DETAIL: EngineDetailRows = { sessions: [], timeTrials: [], pacing: [], preferences: [], dayOverrides: [], dayOverridesRetired: [], sequencedDays: [], program: NO_ENGINE_PROGRAM };
const engineDetailIsEmpty = (v: EngineDetailRows) =>
  v.sessions.length === 0 && v.timeTrials.length === 0 && v.pacing.length === 0 && v.preferences.length === 0 && v.dayOverrides.length === 0;

/** How far back the food log is read: the same window as the training logs. */
export const FOOD_LOG_DAYS = 62;
/** What they logged eating, and their nutrition evaluations. */
export interface NutritionRows { since: string; food: Rows; evaluations: Rows }
export async function pullNutrition(supa: SupabaseClient, userId: string, now: Date = new Date()): Promise<NutritionRows> {
  const since = new Date(now.getTime() - FOOD_LOG_DAYS * 86400_000).toISOString();
  const [food, evaluations] = await Promise.all([
    rowsOf(supa, "food_entries", userId, { order: "logged_at", limit: 5000, since: { column: "logged_at", value: since } }),
    rowsOf(supa, "nutrition_evaluations", userId, { order: "created_at", limit: 24 }),
  ]);
  return { since, food, evaluations };
}

/** Their saved workout reviews, the latest 30. */
export function pullWorkoutReviews(supa: SupabaseClient, userId: string): Promise<Rows> {
  return rowsOf(supa, "workout_reviews", userId, { order: "created_at", limit: 30 });
}

/** What they asked the coach and what it answered, the latest 30. */
export function pullChatHistory(supa: SupabaseClient, userId: string): Promise<Rows> {
  return rowsOf(supa, "chat_messages", userId, { order: "created_at", limit: 30 });
}

/** The changes the coach made to their program (each with what it replaced,
 *  for Undo), the latest 100. */
export function pullCoachChanges(supa: SupabaseClient, userId: string): Promise<Rows> {
  return rowsOf(supa, "ai_edit_log", userId, { order: "created_at", limit: COACH_CHANGES_READ_LIMIT });
}

/**
 * The day of the member's Engine program a workout is, when the page's
 * `position` checks out: a catalog day that their program has at that
 * position, or a sequencer-written day standing at it. Null when the page
 * sent none or it does not check; nothing is worked out in its place.
 */
export async function pullEngineDayPosition(supa: SupabaseClient, userId: string, engineWorkoutId: string, position: unknown): Promise<{ position: number; program: string } | null> {
  if (typeof position !== "number" || !Number.isInteger(position) || position < 1) return null;
  try {
    const profile = await pullProfileRow(supa, userId);
    const program = engineSettingsOf(profile).track;
    if (!program) return null;
    // A sequencer day is filed under the program name as the profile holds it.
    const filedUnder = [...new Set([program, String((profile as Record<string, unknown> | null)?.engine_program_version ?? program)])];
    const { data: workout } = await supa.from("engine_workouts").select("program_type, day_number").eq("id", engineWorkoutId).maybeSingle();
    const w = workout as { program_type?: string | null; day_number?: number | null } | null;
    if (!w) return null;
    if (String(w.program_type).startsWith("gen:")) {
      const { data } = await supa.from("engine_user_day_overrides").select("engine_workout_id").eq("user_id", userId).in("program_version", filedUnder)
        .eq("sequence_position", position).eq("engine_workout_id", engineWorkoutId).is("archived_at", null).limit(1);
      return ((data ?? []) as unknown[]).length > 0 ? { position, program } : null;
    }
    const { data } = await supa.from("engine_program_mapping").select("program_sequence_order").eq("engine_program_id", program)
      .eq("program_sequence_order", position).eq("engine_workout_day_number", w.day_number ?? -1).limit(1);
    return ((data ?? []) as unknown[]).length > 0 ? { position, program } : null;
  } catch (e) {
    console.error("[member-record] the Engine day number could not be checked:", e instanceof Error ? e.message : e);
    return null;
  }
}

/** What they put on their calendar (the Calendar page), from yesterday on:
 *  a program day or an Engine day on a date. Read from the day before today
 *  in UTC so the member's own today is always inside it; the text keeps what
 *  is on or after their local date. */
export async function pullSchedule(supa: SupabaseClient, userId: string): Promise<Rows> {
  const since = new Date(Date.now() - 86400_000).toISOString().slice(0, 10);
  const read = (columns: string) => supa.from("training_schedule").select(columns)
    .eq("user_id", userId).gte("scheduled_date", since).order("scheduled_date").limit(SCHEDULE_READ_LIMIT);
  const base = "scheduled_date, program_workout_id, engine_workout_id, engine_workouts(day_type, day_number, program_type)";
  // With the Engine day number saved beside it (D121). Before those columns
  // exist (statement 20261219140000 not yet run) the rows are read without.
  let res = await read(`${base}, engine_position, engine_program`);
  if (res.error && /engine_position|engine_program/.test(res.error.message ?? "")) res = await read(base);
  return (must(res, "training_schedule") ?? []) as unknown as Rows;
}

/** What their fitted profile was fitted from: the results ledger (the latest
 *  500, as the fit reads it) and which gated movements they have. */
export interface SignatureEvidenceRows { evidence: Rows; gates: Rows }
export async function pullSignatureEvidence(supa: SupabaseClient, userId: string): Promise<SignatureEvidenceRows> {
  const [evidence, gates] = await Promise.all([
    rowsOf(supa, "signature_evidence", userId, { order: "performed_at", limit: 500 }),
    rowsOf(supa, "athlete_gate_possession", userId, { order: "updated_at", limit: 200 }),
  ]);
  return { evidence, gates };
}

/** Their account: who they are, what they pay for, how they pay, and how
 *  much of the coach they have used. Entitlements and paid periods are every
 *  row, expired and refunded included: the reader decides what counts.
 *  (Evaluation credits left are on the profile section.) */
export interface AccountRows {
  person: Record<string, unknown> | null;
  entitlements: Rows;
  paidPeriods: Rows;
  /** Questions asked today, in their own timezone (the database counts it). */
  questionsToday: number;
  /** Questions asked, ever. */
  questionsTotal: number;
  /** Standalone workout reviews started, ever (a workout typed or pasted:
   *  no program day behind it). They count as questions. */
  standaloneReviewsTotal: number;
}
/** Today's count of questions as the database gives it. The database
 *  function answers with no value when the member has no row for today, which
 *  is "none asked today": that is 0. Any other answer that is not a count is a
 *  failed read, never taken for 0 (D109). */
function questionsCount(value: unknown): number {
  if (value == null) return 0;
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  if (!Number.isFinite(n) || n < 0) throw new Error(`get_daily_usage: the count of today's questions came back as ${JSON.stringify(value)}`);
  return n;
}

/**
 * A member's profiles row with their time zone as it is ON FILE (D116, owner
 * 2026-12-19). The column fills itself with "UTC" for every new account, so
 * "UTC" alone does not say the member is on UTC. profiles.timezone_set_at is
 * set when the app saves the device's zone (account-settings.ts): until it
 * is, no zone is on file and `timezone` is returned null, whatever the column
 * holds. Every server read of a member's zone goes through here.
 *
 * Before the marker column exists (prepared statement 20261219130000 not yet
 * run) the row is read without it and the saved zone counts, as it did.
 */
export async function profileWithZone(supa: SupabaseClient, userId: string, columns: string): Promise<{ data: Record<string, unknown> | null; error: { message?: string } | null }> {
  let res = await supa.from("profiles").select(`${columns}, timezone_set_at`).eq("id", userId).maybeSingle();
  if (res.error && /timezone_set_at/.test(res.error.message ?? "")) res = await supa.from("profiles").select(columns).eq("id", userId).maybeSingle();
  const row = (res.data ?? null) as Record<string, unknown> | null;
  if (res.error || !row) return { data: row, error: res.error ?? null };
  return { data: zoneAsOnFile(row), error: null };
}

/** Pure: the row with `timezone` null when the marker is there and not set. */
export function zoneAsOnFile<T extends Record<string, unknown>>(row: T): T {
  return "timezone_set_at" in row && row.timezone_set_at == null ? { ...row, timezone: null } : row;
}

/** The member's saved time zone, for working out their own date. `ok` false
 *  when the read failed or no zone is on file: the caller must not fall back
 *  to another zone. */
export async function pullMemberTimezone(
  supa: SupabaseClient,
  userId: string,
): Promise<{ ok: true; timezone: string } | { ok: false; error: string }> {
  const { data, error } = await profileWithZone(supa, userId, "timezone");
  if (error) return { ok: false, error: error.message ?? "profiles could not be read" };
  // A zone that is missing or is not a real one is a failed read (D96): the
  // caller then fails, as it does for any other failed read, instead of
  // working out the member's date in some other zone.
  const zone = validZone((data as { timezone?: string | null } | null)?.timezone ?? null);
  if (!zone) {
    console.error("[member-record] the member's time zone is not saved or is not a real zone:", userId);
    return { ok: false, error: new MemberZoneError().message };
  }
  return { ok: true, timezone: zone };
}

export async function pullAccount(supa: SupabaseClient, userId: string): Promise<AccountRows> {
  const [person, entitlements, paidPeriods, today, total, reviews] = await Promise.all([
    profileWithZone(supa, userId, "full_name, email, role, timezone, stripe_customer_id, email_opt_out"),
    rowsOf(supa, "user_entitlements", userId, { order: "feature", limit: 200 }),
    rowsOf(supa, "paid_periods", userId, { order: "period_start", limit: 120 }),
    supa.rpc("get_daily_usage", { check_user_id: userId }),
    supa.from("chat_messages").select("id", { count: "exact", head: true }).eq("user_id", userId),
    supa.from("workout_reviews").select("id", { count: "exact", head: true }).eq("user_id", userId).is("source_id", null),
  ]);
  if (total.error) throw new Error(`chat_messages count: ${total.error.message ?? "read failed"}`);
  if (reviews.error) throw new Error(`workout_reviews count: ${reviews.error.message ?? "read failed"}`);
  return {
    person: must(person, "profiles") as Record<string, unknown> | null,
    entitlements,
    paidPeriods,
    questionsToday: questionsCount(must(today, "get_daily_usage")),
    questionsTotal: (total as { count?: number | null }).count ?? 0,
    standaloneReviewsTotal: (reviews as { count?: number | null }).count ?? 0,
  };
}

/** The counts behind the research and human-coach allowances. `dayStartIso`
 *  is the instant the member's own day began (account-status.ts memberDay).
 *  A failed read throws: a limit is never decided from a count that was not read. */
export interface AllowanceRows {
  researchLibraryTotal: number;
  researchPapersTotal: number;
  researchLibraryToday: number;
  researchPapersToday: number;
  humanCoachToday: number;
}
export async function pullAllowanceRows(
  supa: SupabaseClient, userId: string, dayStartIso: string, librarySlug: string,
): Promise<AllowanceRows> {
  const [threads, events, coach] = await Promise.all([
    supa.from("knowledge_conversations").select("slug, question_count").eq("user_id", userId).limit(5000),
    supa.from("knowledge_events").select("meta").eq("event_type", "discuss_question").eq("user_id", userId).gte("created_at", dayStartIso).limit(1000),
    supa.from("coach_messages").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("status", "sent").gte("created_at", dayStartIso),
  ]);
  if (coach.error) throw new Error(`coach_messages count: ${coach.error.message ?? "read failed"}`);
  const rows = (must(threads, "knowledge_conversations") ?? []) as Array<{ slug: string; question_count: number | null }>;
  const today = (must(events, "knowledge_events") ?? []) as Array<{ meta: { library?: boolean } | null }>;
  const sum = (list: typeof rows) => list.reduce((acc, r) => acc + (Number(r.question_count) || 0), 0);
  return {
    researchLibraryTotal: sum(rows.filter((r) => r.slug === librarySlug)),
    researchPapersTotal: sum(rows.filter((r) => r.slug !== librarySlug)),
    researchLibraryToday: today.filter((e) => e.meta?.library === true).length,
    researchPapersToday: today.filter((e) => e.meta?.library !== true).length,
    humanCoachToday: (coach as { count?: number | null }).count ?? 0,
  };
}

/** THE CONVERSATION SO FAR, from the stored messages: the member's latest
 *  exchanges with the Coach on every screen, oldest first, as the turns the
 *  AI is given. `messages` is the cap (a question and its answer are two);
 *  `sinceIso` is how far back the conversation goes: older exchanges are a
 *  finished conversation and are left out.
 *  What a browser says the conversation was is never used. */
export interface StoredTurn { role: "user" | "assistant"; content: string }
export async function pullConversation(supa: SupabaseClient, userId: string, messages: number, sinceIso: string): Promise<StoredTurn[]> {
  const exchanges = Math.max(0, Math.floor(messages / 2));
  if (exchanges === 0) return [];
  const rows = (must(
    await supa.from("chat_messages").select("question, answer, created_at").eq("user_id", userId)
      .gte("created_at", sinceIso)
      .order("created_at", { ascending: false }).limit(exchanges),
    "chat_messages",
  ) ?? []) as Array<{ question: string | null; answer: string | null }>;
  const turns: StoredTurn[] = [];
  for (const r of [...rows].reverse()) {
    const q = (r.question ?? "").trim(), a = (r.answer ?? "").trim();
    if (q === "" || a === "") continue; // an exchange with no answer is not a turn
    turns.push({ role: "user", content: q }, { role: "assistant", content: a });
  }
  return turns;
}

/** Pure: the features the member has in force at `now`: an entitlement with
 *  no end date, or one that ends later. */
export function featuresInForce(account: AccountRows, now: Date = new Date()): Set<string> {
  const out = new Set<string>();
  for (const e of account.entitlements) {
    const ends = e.expires_at;
    if (typeof e.feature !== "string") continue;
    if (ends == null || Date.parse(String(ends)) > now.getTime()) out.add(e.feature);
  }
  return out;
}

/** The rows the profile page's answer is worked out from (profile-page-answer.ts). */
export async function pullProfilePageRows(supa: SupabaseClient, userId: string, now: Date = new Date()): Promise<{
  profile: ProfileRow | null; role: string | null; features: string[];
  evaluations: Array<{ id: string; created_at: string | null; status: string | null; visible: boolean | null }>;
  otherEvaluations: Array<{ id: string; created_at: string | null }>;
  hasProgram: boolean;
  newestEvaluation: { id: string; structured_evaluation: unknown } | null;
}> {
  const [profile, account, evals, training, nutrition, program, newest] = await Promise.all([
    pullProfileRow(supa, userId),
    pullAccount(supa, userId),
    supa.from("profile_evaluations").select("id, created_at, status, visible").eq("user_id", userId).order("created_at", { ascending: false }).limit(200),
    supa.from("training_evaluations").select("id, created_at").eq("user_id", userId).order("created_at", { ascending: false }).limit(200),
    supa.from("nutrition_evaluations").select("id, created_at").eq("user_id", userId).order("created_at", { ascending: false }).limit(200),
    supa.from("programs").select("id").eq("user_id", userId).eq("source", "generated").is("archived_at", null).limit(1),
    // What the newest finished, shown evaluation said (Home's card after the evaluation).
    supa.from("profile_evaluations").select("id, structured_evaluation").eq("user_id", userId).eq("visible", true).eq("status", "complete").order("created_at", { ascending: false }).limit(1),
  ]);
  const newestRow = ((must(newest, "profile_evaluations (newest)") ?? []) as Array<{ id: string; structured_evaluation: unknown }>)[0] ?? null;
  return {
    newestEvaluation: newestRow ? { id: String(newestRow.id), structured_evaluation: newestRow.structured_evaluation ?? null } : null,
    profile,
    role: ((account.person as { role?: string | null } | null)?.role) ?? null,
    features: [...featuresInForce(account, now)],
    evaluations: (must(evals, "profile_evaluations") ?? []) as Array<{ id: string; created_at: string | null; status: string | null; visible: boolean | null }>,
    otherEvaluations: [
      ...((must(training, "training_evaluations") ?? []) as Array<{ id: string; created_at: string | null }>),
      ...((must(nutrition, "nutrition_evaluations") ?? []) as Array<{ id: string; created_at: string | null }>),
    ],
    hasProgram: ((must(program, "programs") ?? []) as unknown[]).length > 0,
  };
}

/** Pure: how a Programming member pays, from their latest payment that
 *  counts (not refunded): "monthly", "quarterly", ..., or null when none. */
export function programmingCadenceOf(account: AccountRows): string | null {
  const latest = [...account.paidPeriods]
    .filter((p) => p.includes_programming === true && p.counts === true && p.refunded_at == null)
    .sort((a, b) => String(b.period_start ?? "").localeCompare(String(a.period_start ?? "")))[0];
  return typeof latest?.cadence === "string" ? latest.cadence : null;
}

/** One program day by its id, only when it is in a program the member owns.
 *  null when there is no such day or it is someone else's. `archived_at` is
 *  the owning program's: the reader decides what an archived day means. */
export interface OwnedProgramDay { id: string; week_num: number; day_num: number; month_number?: number | null; workout_text: string | null; program_id: string; archived_at: string | null }
export async function pullProgramDay(supa: SupabaseClient, userId: string, workoutId: string): Promise<OwnedProgramDay | null> {
  const day = must(
    await supa.from("program_workouts").select("id, week_num, day_num, month_number, workout_text, program_id").eq("id", workoutId).maybeSingle(),
    "program_workouts",
  ) as Omit<OwnedProgramDay, "archived_at"> | null;
  if (!day) return null;
  const owner = must(
    await supa.from("programs").select("id, archived_at").eq("id", day.program_id).eq("user_id", userId).maybeSingle(),
    "programs",
  ) as { id: string; archived_at: string | null } | null;
  if (!owner) return null;
  return { ...day, archived_at: owner.archived_at ?? null };
}

// ── What the small account saves need (account-settings) ───────────────────

/** Is this chat answer one of the member's own? */
export async function pullMessageIsMine(supa: SupabaseClient, userId: string, messageId: string): Promise<boolean> {
  const row = must(await supa.from("chat_messages").select("id").eq("id", messageId).eq("user_id", userId).maybeSingle(), "chat_messages");
  return row != null;
}
// ── The Engine catalog (the same for every member) ─────────────────────────

/** One day of the Engine catalog by its day number, with the columns asked
 *  for. null when the catalog has no such day. A failed read throws. */
export async function pullEngineCatalogDay(supa: SupabaseClient, dayNumber: number, columns: string): Promise<Record<string, unknown> | null> {
  // The catalog is program_type 'main_5day': every program maps into it.
  return must(await supa.from("engine_workouts").select(columns).eq("program_type", "main_5day").eq("day_number", dayNumber).maybeSingle(), "engine_workouts") as Record<string, unknown> | null;
}
/** Which of these catalog day numbers are time-trial days. A failed read throws. */
export async function pullTimeTrialDayNumbers(supa: SupabaseClient, dayNumbers: number[]): Promise<Set<number>> {
  if (dayNumbers.length === 0) return new Set();
  const rows = (must(await supa.from("engine_workouts").select("day_number").eq("program_type", "main_5day").eq("day_type", "time_trial").in("day_number", dayNumbers), "engine_workouts (time trial days)") ?? []) as Array<{ day_number: number }>;
  return new Set(rows.map((r) => r.day_number));
}

/** One saved exchange with the Coach, the member's own, by the id of the
 *  saved message: the question and the answer as stored. null when there is
 *  no such message of theirs. A failed read throws. */
export async function pullSavedExchange(supa: SupabaseClient, userId: string, messageId: string): Promise<{ question: string; answer: string } | null> {
  const row = must(await supa.from("chat_messages").select("question, answer").eq("id", messageId).eq("user_id", userId).maybeSingle(), "chat_messages") as { question: string | null; answer: string | null } | null;
  return row ? { question: row.question ?? "", answer: row.answer ?? "" } : null;
}
/** The saved messages of one research thread of the member's (a paper's, or
 *  the library's), oldest first, as stored. [] when they have none. A failed
 *  read throws. */
export async function pullResearchThread(supa: SupabaseClient, userId: string, slug: string): Promise<unknown[]> {
  const row = must(await supa.from("knowledge_conversations").select("messages").eq("user_id", userId).eq("slug", slug).maybeSingle(), "knowledge_conversations") as { messages: unknown } | null;
  return Array.isArray(row?.messages) ? row!.messages as unknown[] : [];
}
/** The member's bookmarks on one chat answer (none, or one). */
export async function pullBookmarkIds(supa: SupabaseClient, userId: string, messageId: string): Promise<string[]> {
  const rows = (must(await supa.from("bookmarks").select("id").eq("user_id", userId).eq("message_id", messageId), "bookmarks") ?? []) as Array<{ id: string }>;
  return rows.map((r) => r.id);
}

// ── What a hand edit of a written program needs (program-edit) ─────────────

/** The day and kind of one written block. null when there is no such block. */
export interface WrittenBlockPlace { id: string; program_workout_id: string; block_type: string | null }
export async function pullBlockPlace(supa: SupabaseClient, blockId: string): Promise<WrittenBlockPlace | null> {
  return must(
    await supa.from("program_blocks_v2").select("id, program_workout_id, block_type").eq("id", blockId).maybeSingle(),
    "program_blocks_v2",
  ) as WrittenBlockPlace | null;
}
/** The block one written movement is in. null when there is no such movement. */
export async function pullMovementBlockId(supa: SupabaseClient, movementId: string): Promise<string | null> {
  const row = must(
    await supa.from("program_movements_v2").select("block_id").eq("id", movementId).maybeSingle(),
    "program_movements_v2",
  ) as { block_id: string } | null;
  return row?.block_id ?? null;
}
/** The page positions already used in one written block. */
export async function pullBlockMovementOrders(supa: SupabaseClient, blockId: string): Promise<number[]> {
  const rows = (must(
    await supa.from("program_movements_v2").select("sort_order").eq("block_id", blockId),
    "program_movements_v2",
  ) ?? []) as Array<{ sort_order: number }>;
  return rows.map((r) => r.sort_order);
}
/** Is this account an admin? A read that fails throws, it never reads as no. */
export async function pullIsAdmin(supa: SupabaseClient, userId: string): Promise<boolean> {
  const row = must(await supa.from("profiles").select("role").eq("id", userId).maybeSingle(), "profiles") as { role: string | null } | null;
  return row?.role === "admin";
}

// ── A program day's log (day-log, save-workout-block) ───────────────────────

/** One written block of a day, with what a save scores a result against. */
export interface WrittenDayBlockRow {
  id: string;
  sort_order: number;
  block_type: string | null;
  block_label: string | null;
  block_scheme: string | null;
  scheme_format: { format?: string | null; minutes?: number | null; rounds?: number | null; rounds_pattern?: number[] | null; stations?: number[][] | null } | null;
  block_intent: { focus?: string | null } | null;
  time_cap_seconds: number | null;
  /** The member had the coach hide it (day-block-count.ts). */
  hidden: boolean | null;
}
/** The written blocks of one program day, in page order. */
export async function pullWrittenDayBlocks(supa: SupabaseClient, workoutId: string): Promise<WrittenDayBlockRow[]> {
  return (must(
    await supa.from("program_blocks_v2").select("id, sort_order, block_type, block_label, block_scheme, scheme_format, block_intent, time_cap_seconds, hidden").eq("program_workout_id", workoutId).order("sort_order"),
    "program_blocks_v2",
  ) ?? []) as WrittenDayBlockRow[];
}

/** The rep scheme of every movement of these written blocks. */
export async function pullRepSchemes(supa: SupabaseClient, blockIds: string[]): Promise<Array<{ block_id: string; rep_scheme: unknown }>> {
  if (blockIds.length === 0) return [];
  return (must(
    await supa.from("program_movements_v2").select("block_id, rep_scheme").in("block_id", blockIds),
    "program_movements_v2",
  ) ?? []) as Array<{ block_id: string; rep_scheme: unknown }>;
}

/** One written movement, as a block's logging form (log-form.ts) and the
 *  day's stored text (day-text.ts) are built from it. */
export interface WrittenMovementRow {
  id: string;
  block_id: string;
  movement: string;
  sort_order: number;
  sets: number | null;
  reps: number | null;
  rep_scheme: number[] | null;
  weight: number | null;
  weight_unit: string | null;
  time_seconds: number | null;
  distance: number | null;
  distance_unit: string | null;
  calories: number | null;
  cal_scheme: number[] | null;
  distance_scheme: number[] | null;
  max_effort: boolean | null;
  rpe: number | null;
  scaling_note: string | null;
}
/** Every written movement of these blocks, in page order. */
export async function pullWrittenMovements(supa: SupabaseClient, blockIds: string[]): Promise<WrittenMovementRow[]> {
  if (blockIds.length === 0) return [];
  return (must(
    await supa.from("program_movements_v2")
      .select("id, block_id, movement, sort_order, sets, reps, rep_scheme, weight, weight_unit, time_seconds, distance, distance_unit, calories, cal_scheme, distance_scheme, max_effort, rpe, scaling_note")
      .in("block_id", blockIds).order("sort_order"),
    "program_movements_v2",
  ) ?? []) as WrittenMovementRow[];
}

/** One saved block of a log with its sets, as the day page shows it again. */
export interface DayLogBlockRow {
  id: string;
  sort_order: number;
  block_type: string | null;
  rx: boolean | null;
  rpe: number | null;
  notes: string | null;
  score: string | null;
  capped: boolean | null;
  entries: Array<{
    movement: string; set_number: number | null; reps: number | null; hold_seconds: number | null;
    distance: number | null; distance_unit: string | null; weight: number | null; rpe: number | null;
    calories: number | null; faults_observed: string[] | null; completed: boolean | null; skip_reason: string | null;
    /** What was tapped, and the written movement the set belongs to: stored
     *  by the save since the Rx tap moved to the server; null on older sets. */
    claim: string | null; program_movement_id: string | null;
  }>;
}
/** The id of the member's newest log on a program day, or null with none. */
export async function pullDayLogId(supa: SupabaseClient, userId: string, workoutId: string): Promise<string | null> {
  const row = must(
    await supa.from("workout_logs").select("id").eq("user_id", userId).eq("source_id", workoutId).in("status", ["in_progress", "completed"]).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    "workout_logs",
  ) as { id: string } | null;
  return row?.id ?? null;
}
/** Every saved block of one log, each with its sets. */
export async function pullDayLogBlocks(supa: SupabaseClient, logId: string): Promise<DayLogBlockRow[]> {
  const [blocks, entries] = await Promise.all([
    supa.from("workout_log_blocks").select("id, sort_order, block_type, rx, rpe, notes, score, capped").eq("log_id", logId),
    supa.from("workout_log_entries").select("block_id, movement, set_number, reps, hold_seconds, distance, distance_unit, weight, rpe, calories, faults_observed, completed, skip_reason, claim, program_movement_id").eq("log_id", logId).order("sort_order"),
  ]);
  const byBlock = new Map<string, DayLogBlockRow["entries"]>();
  for (const e of (must(entries, "workout_log_entries") ?? []) as Array<DayLogBlockRow["entries"][number] & { block_id: string | null }>) {
    if (!e.block_id) continue;
    const { block_id, ...entry } = e;
    const list = byBlock.get(block_id) ?? [];
    list.push(entry);
    byBlock.set(block_id, list);
  }
  return ((must(blocks, "workout_log_blocks") ?? []) as Array<Omit<DayLogBlockRow, "entries">>).map((b) => ({ ...b, entries: byBlock.get(b.id) ?? [] }));
}

/** The sections read only when named. */
export const ASKED_SECTIONS = ["account", "engine_detail", "nutrition", "workout_reviews", "chat_history", "coach_changes", "schedule", "signature_evidence"] as const;
export type AskedSection = typeof ASKED_SECTIONS[number];

// ── The record ───────────────────────────────────────────────────────────────

/** How far back the logs are read: this month and last. Shorter windows are
 *  cut from this one read. */
export const MEMBER_RECORD_LOG_DAYS = 62;

/** The member's saved time zone as the record holds it: read on its own, or
 *  (a record stored before that) the zone their logs were read in. null when
 *  there is none: the reader then says the date could not be worked out. */
export function zoneOfRecord(record: MemberRecord): string | null {
  return validZone(record.timezone) ?? validZone(record.sections.recent_training.data?.timezone);
}

export interface MemberRecordSettings {
  /** The block and movement column lists (v3-workout-prose.ts). Passed in so
   *  this file imports nothing that reads through it. */
  blockColumns: string;
  movementColumns: string;
  /** Which month the record is read for. "newest" (the default): the newest
   *  month built, which is where the weeks still to be written are: the
   *  program writer reads this. "member": the month the member is in
   *  (program-position-answer.ts memberMonthOf): the Coach reads this. */
  month?: "newest" | "member";
}

export interface MemberRecord {
  userId: string;
  /** The month the plans, written blocks and logged detail were read for
   *  (and the month before it). Absent on a record stored before 2026-12-17:
   *  the newest month then. */
  month?: number;
  /** When it was read. */
  readAt: string;
  /** The member's saved time zone, read on its own so a failed read of
   *  their logs does not lose it; null when none is saved or it could not
   *  be read. Absent on a record stored before 2026-12-19 (zoneOfRecord). */
  timezone?: string | null;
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
    /** Official competition history (null when not linked). */
    competition_linked: Section<Tier4Bundle | null>;
    /** Competition workouts the member logged by hand. */
    competition_logged: Section<Array<Record<string, unknown>>>;
    /** Every set logged in the last 8 weeks, from `since`. */
    logged_sets: Section<{ since: string; rows: Array<Record<string, unknown>> }>;
    /** The names on the movement list. */
    movement_list: Section<Array<{ display_name: unknown }>>;
    /** Their latest evaluations. */
    evaluations: Section<EvaluationRows>;
    /** Their Engine training and the days ahead. */
    engine: Section<EngineRows>;
    /** Their fitted capability profile. */
    signature: Section<SignatureRows>;
    // Present only when the reader named them (loadMemberRecord's `also`).
    /** Who they are, what they pay for, how they pay, and coach usage. */
    account?: Section<AccountRows>;
    /** Engine time trials, pacing history, machine preferences, assessments. */
    engine_detail?: Section<EngineDetailRows>;
    /** The food log (this month and last) and nutrition evaluations. */
    nutrition?: Section<NutritionRows>;
    /** Their saved workout reviews. */
    workout_reviews?: Section<Rows>;
    /** What they asked the coach and what it answered. */
    chat_history?: Section<Rows>;
    /** The changes the coach made to their program. */
    coach_changes?: Section<Rows>;
    /** What they put on their calendar, from today on. */
    schedule?: Section<Rows>;
    /** What their fitted profile was fitted from. */
    signature_evidence?: Section<SignatureEvidenceRows>;
  };
}

/** When the member's programs were last archived, or null: never. What was
 *  logged or evaluated before it is not read. */
/** The date the member's earlier programs were archived, or null. */
export async function pullArchivedAt(supa: SupabaseClient, userId: string): Promise<string | null> {
  return archivedAtOf(await pullProfileRow(supa, userId));
}

export function archivedAtOf(profile: ProfileRow | null): string | null {
  const value = profile?.programs_archived_at;
  if (value == null || value === "") return null;
  // The column is a timestamp: a value that is not a date is a failed read,
  // never taken for "nothing was archived".
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) throw new Error("programs_archived_at is not a date");
  return value;
}

/** How far back the training summary reads logged sets (8 weeks). */
export const LOGGED_SETS_DAYS = 56;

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
  /** Sections read only when named here (ASKED_SECTIONS). */
  also: readonly AskedSection[] = [],
): Promise<MemberRecord> {
  // The profile row first: it says whether there is an archive date, a
  // competition link and an Engine track, which the reads below depend on.
  const [profile, zoneRead] = await Promise.all([
    section<ProfileRow | null>(null, (v) => v == null, () => pullProfileRow(supa, userId)),
    pullMemberTimezone(supa, userId).catch((e) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) })),
  ]);
  const timezone = zoneRead.ok ? zoneRead.timezone : null;
  const archivedAt = archivedAtOf(profile.data);
  const readAt = new Date().toISOString();
  // The window is counted back from the member's own date (D96). With no
  // zone it is not counted from another zone's date: the section fails.
  const setsSince = timezone
    ? new Date(Date.parse(`${memberDay(timezone, new Date(readAt)).date}T00:00:00Z`) - LOGGED_SETS_DAYS * 86400_000).toISOString().slice(0, 10)
    : "";

  const [
    saved_requests, program, recent_training, outside_training,
    competition_linked, competition_logged, logged_sets, movement_list, evaluations, engine, signature,
  ] = await Promise.all([
    section<CoachNote[]>([], (v) => v.length === 0, () => pullCoachNotes(supa, userId)),
    section<ProgramRows>({ program: null, days: [] }, (v) => v.program == null, () => pullProgram(supa, userId)),
    section<RecentTrainingRows>(
      { timezone: "", days: MEMBER_RECORD_LOG_DAYS, logs: [], blocks: [], entries: [], engineSessions: [], archivedDayIds: [] },
      (v) => v.logs.length === 0 && v.engineSessions.length === 0,
      () => pullRecentTraining(supa, userId, MEMBER_RECORD_LOG_DAYS),
    ),
    section<OutsideTrainingRows>(
      { activities: [], benchmarks: [] },
      (v) => v.activities.length === 0 && v.benchmarks.length === 0,
      () => pullOutsideTraining(supa, userId),
    ),
    section<Tier4Bundle | null>(null, (v) => v == null, () => pullLinkedCompetitionWithPower(supa, userId, profile)),
    section<Array<Record<string, unknown>>>([], (v) => v.length === 0, () => pullLoggedCompetition(supa, userId)),
    section<{ since: string; rows: Array<Record<string, unknown>> }>(
      { since: setsSince, rows: [] },
      (v) => v.rows.length === 0,
      async () => {
        if (!setsSince) throw new MemberZoneError();
        return { since: setsSince, rows: await pullLoggedSets(supa, userId, setsSince, archivedAt) };
      },
    ),
    section<Array<{ display_name: unknown }>>([], (v) => v.length === 0, () => pullMovementNames(supa)),
    section<EvaluationRows>({ profile: null, shown: null }, (v) => v.profile == null && v.shown == null, () => pullEvaluations(supa, userId, archivedAt)),
    section<EngineRows>({ ...NO_ENGINE }, (v) => v.sessions.length === 0, () => pullEngine(supa, userId, profile.data)),
    section<SignatureRows>({ header: null, vectors: [] }, (v) => v.header == null && v.vectors.length === 0, () => pullSignature(supa, userId)),
  ]);

  const rows = (load: () => Promise<Rows>) => section<Rows>([], (v) => v.length === 0, load);
  const askedLoads: { [K in AskedSection]: () => Promise<unknown> } = {
    account: () => section<AccountRows>(
      { person: null, entitlements: [], paidPeriods: [], questionsToday: 0, questionsTotal: 0, standaloneReviewsTotal: 0 },
      (v) => v.person == null && v.entitlements.length === 0 && v.paidPeriods.length === 0,
      () => pullAccount(supa, userId)),
    engine_detail: () => section<EngineDetailRows>({ ...NO_ENGINE_DETAIL }, engineDetailIsEmpty, () => pullEngineDetail(supa, userId, profile.data)),
    nutrition: () => section<NutritionRows>({ since: readAt, food: [], evaluations: [] }, (v) => v.food.length === 0 && v.evaluations.length === 0, () => pullNutrition(supa, userId)),
    workout_reviews: () => rows(() => pullWorkoutReviews(supa, userId)),
    chat_history: () => rows(() => pullChatHistory(supa, userId)),
    coach_changes: () => rows(() => pullCoachChanges(supa, userId)),
    schedule: () => rows(() => pullSchedule(supa, userId)),
    signature_evidence: () => section<SignatureEvidenceRows>({ evidence: [], gates: [] }, (v) => v.evidence.length === 0 && v.gates.length === 0, () => pullSignatureEvidence(supa, userId)),
  };
  const askedNames = [...new Set(also)].filter((n) => (ASKED_SECTIONS as readonly string[]).includes(n));
  const askedPromise = Promise.all(askedNames.map((n) => askedLoads[n]()));

  // The rest hangs off the program: which days are trained, the stored plans,
  // and the written blocks of this month and last.
  const { program: header, days } = program.data;
  const written = days.filter((d) => d.status !== "outline");
  // Which days are trained comes first: the month the member is in is
  // worked out from it. The logged detail is read after, for that month.
  const trainedDays = await section<TrainedRows>({ logs: [], savedBlocks: [], blocks: [], entries: [] }, (v) => v.logs.length === 0, () =>
    program.status === "failed"
      ? Promise.reject(new Error("the program could not be read"))
      : pullTrainedRows(supa, userId, written.map((d) => d.id)));
  const month = settings.month === "member" && trainedDays.status !== "failed"
    ? memberMonthOf(days, new Set(trainedDayLogs(trainedDays.data.logs, trainedDays.data.savedBlocks).keys()))
    : currentMonthOf(days);
  const inTwoMonths = written.filter((d) => {
    const m = d.month_number ?? 1;
    return m === month || m === month - 1;
  });
  const detailDays = new Set(inTwoMonths.map((d) => d.id));
  const [trained, month_plans, day_blocks] = await Promise.all([
    trainedDays.status === "failed" || trainedDays.data.logs.length === 0
      ? Promise.resolve(trainedDays)
      : pullLogDetail(supa, trainedDays.data.logs.filter((l) => detailDays.has(l.source_id as string)).map((l) => l.id))
        .then((detail): Section<TrainedRows> => ({ ...trainedDays, data: { ...trainedDays.data, ...detail } }),
          (e): Section<TrainedRows> => ({ ...trainedDays, status: "failed", error: e instanceof Error ? e.message : String(e) })),
    section<MonthPlanRow[]>([], (v) => v.length === 0, () =>
      program.status === "failed"
        ? Promise.reject(new Error("the program could not be read"))
        : header ? pullMonthPlans(supa, header.id, [month, month - 1]) : Promise.resolve([])),
    section<DayBlockRows>({ blocks: [], movements: [] }, (v) => v.blocks.length === 0, () =>
      program.status === "failed"
        ? Promise.reject(new Error("the program could not be read"))
        : pullDayBlocks(supa, inTwoMonths.map((d) => d.id), settings.blockColumns, settings.movementColumns)),
  ]);

  const asked = Object.fromEntries((await askedPromise).map((value, i) => [askedNames[i], value]));
  return {
    userId,
    readAt,
    timezone,
    month,
    sections: {
      profile, saved_requests, program, trained, month_plans, day_blocks, recent_training, outside_training,
      competition_linked, competition_logged, logged_sets, movement_list, evaluations, engine, signature,
      ...asked,
    },
  };
}

/** The copy of the record a job keeps between its stages. Everything, less
 *  the raw career results inside the competition history: they are large,
 *  and the one thing made from them (the performance grid) is worked out at
 *  the job's first stage, from the full record. */
export function recordForJob(record: MemberRecord): MemberRecord {
  const linked = record.sections.competition_linked;
  if (!linked.data || !("all_results" in linked.data)) return record;
  const { all_results: _raw, ...rest } = linked.data;
  return { ...record, sections: { ...record.sections, competition_linked: { ...linked, data: rest as Tier4Bundle } } };
}

/** The names of the sections that could not be read. */
export function failedSections(record: MemberRecord): string[] {
  return Object.entries(record.sections).filter(([, s]) => s.status === "failed").map(([k]) => k);
}

/** The sections a job must not go on without. The linked competition history
 *  is the one a job goes on without: the competition service is not ours, and
 *  every AI reader is told it could not be read (owner, 2026-12-18, D64). */
export function failedSectionsThatStop(record: MemberRecord): string[] {
  return failedSections(record).filter((k) => k !== "competition_linked");
}

// ── The Engine day screen's reads (moved here from engine-day-load.ts, owner 2026-12-19, C4) ──

/** An Engine day as stored: a catalog day or one the sequencer wrote. */
export interface EngineDayRow extends CatalogEngineDay { id: string; program_type: string }
/** A current time trial of the member. */
export interface EngineTrialRow { id: string; modality: string; units: string | null; calculated_rpm: number | null; total_output: number | null; date: string }

/** The day at one position of the member's program (a day written for them
 *  there comes before the catalog day), or a day by its id. */
export async function pullEngineDayAt(supa: SupabaseClient, userId: string, body: { workout_id?: string; position?: number }, version: string, currentDay: number): Promise<{ workout: EngineDayRow | null; position: number | null }> {
  const SEL = "id, program_type, day_number, day_type, phase, month, block_count, set_rest_seconds, block_1_params, block_2_params, block_3_params, block_4_params";
  if (body.workout_id) {
    const { data } = await supa.from("engine_workouts").select(SEL).eq("id", body.workout_id).maybeSingle();
    return { workout: (data as EngineDayRow | null) ?? null, position: null };
  }
  const position = typeof body.position === "number" ? body.position : currentDay;
  const { data: ov } = await supa.from("engine_user_day_overrides").select("engine_workout_id").eq("user_id", userId).eq("program_version", version).eq("sequence_position", position)
    .is("archived_at", null) // a day retired by an Engine reset is history, never served (2026-11-21)
    .maybeSingle();
  if (ov?.engine_workout_id) {
    const { data } = await supa.from("engine_workouts").select(SEL).eq("id", ov.engine_workout_id).maybeSingle();
    if (data) return { workout: data as EngineDayRow, position };
  }
  const { data: map } = await supa.from("engine_program_mapping").select("engine_workout_day_number").eq("engine_program_id", version).eq("program_sequence_order", position).maybeSingle();
  if (!map) return { workout: null, position };
  // catalogue content is stored under main_5day for every program (variants map onto its day numbers)
  const { data } = await supa.from("engine_workouts").select(SEL).eq("program_type", "main_5day").eq("day_number", map.engine_workout_day_number).maybeSingle();
  return { workout: (data as EngineDayRow | null) ?? null, position };
}

/** The preceding Rocket Races A session's actual pace, or null. A 30-position window, effective type per
 *  position = override ?? catalogue, nearest A wins. */
export async function pullPrecedingRocketA(supa: SupabaseClient, userId: string, version: string, position: number, restartAt: string | null): Promise<{ position: number; pace: number | null } | null> {
  const { data: map } = await supa.from("engine_program_mapping").select("engine_workout_day_number, program_sequence_order")
    .eq("engine_program_id", version).lt("program_sequence_order", position).order("program_sequence_order", { ascending: false }).limit(30);
  const window = (map ?? []) as Array<{ engine_workout_day_number: number; program_sequence_order: number }>;
  if (!window.length) return null;
  const positions = window.map((m) => m.program_sequence_order);
  const [{ data: ovs }, { data: cat }] = await Promise.all([
    supa.from("engine_user_day_overrides").select("sequence_position, engine_workouts(day_type)").eq("user_id", userId).eq("program_version", version).is("archived_at", null).in("sequence_position", positions),
    supa.from("engine_workouts").select("day_number, day_type").eq("program_type", "main_5day").in("day_number", window.map((m) => m.engine_workout_day_number)),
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

/** The member's current time trials, newest first. */
export async function pullCurrentTimeTrials(supa: SupabaseClient, userId: string): Promise<EngineTrialRow[]> {
  const res = await supa.from("engine_time_trials").select("id, modality, units, calculated_rpm, total_output, date").eq("user_id", userId).eq("is_current", true).order("date", { ascending: false });
  if (res.error) throw new Error(`time trials could not be read: ${res.error.message}`);
  return (res.data ?? []) as EngineTrialRow[];
}

/** What a machine's targets are worked out from, besides the time trial: the
 *  machine's curve, the targets of the member's latest session on it in the
 *  last week, and the paces they held on this day type in the last four weeks.
 *  Neither read of sessions reaches back past an Engine reset. */
export async function pullMachinePacing(supa: SupabaseClient, userId: string, modality: string, units: string | null, dayType: string, sinceReset: string, since28: string): Promise<{
  curveRows: Array<{ r: number; seconds: number; k_effort: number }> | null;
  prevSess: { targets: unknown; date: string } | null;
  recent: Array<{ actual_pace: number | null }> | null;
}> {
  const [{ data: curveRows }, { data: prevSess }, { data: recent }] = await Promise.all([
    supa.from("engine_pd_curves").select("r, seconds, k_effort").eq("modality", modality).eq("units", units ?? ""),
    supa.from("engine_workout_sessions").select("targets, date").eq("user_id", userId).eq("modality", modality).eq("units", units ?? "")
      .not("targets", "is", null).gt("created_at", sinceReset).gte("date", new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10)).order("date", { ascending: false }).limit(1).maybeSingle(),
    // the delivered-pace floor: what the athlete has recently delivered on this day type and machine
    supa.from("engine_workout_sessions").select("actual_pace").eq("user_id", userId).eq("completed", true).eq("day_type", dayType).eq("modality", modality).eq("units", units ?? "").gt("created_at", sinceReset).gte("date", since28),
  ]);
  return { curveRows: curveRows as never, prevSess: prevSess as never, recent: recent as never };
}

/** A Coach answer saved for a quick question on an Engine day, or null. The
 *  key carries the day's targets and the profile's stamp, so an answer saved
 *  before either changed is not found. A failed read is "none saved": the
 *  Coach is then asked. (The column keeps its old name; it holds positions.) */
export async function pullSavedCoachAnswer(supa: SupabaseClient, userId: string, position: number, modality: string, units: string, key: string): Promise<string | null> {
  const { data, error } = await supa.from("engine_coach_cache").select("answer")
    .eq("user_id", userId).eq("engine_program_day", position).eq("modality", modality).eq("units", units).eq("question_key", key).maybeSingle();
  if (error) { console.error(JSON.stringify({ tag: "coach_saved_answer_unread", user: userId, error: error.message })); return null; }
  const answer = (data as { answer?: string | null } | null)?.answer;
  return typeof answer === "string" && answer !== "" ? answer : null;
}

/** One chat message of the member, by its id: its answer and any summary of it. Null when it is not theirs or does not exist. */
export async function pullOwnChatMessage(supa: SupabaseClient, userId: string, messageId: string): Promise<{ id: string; answer: string | null; summary: string | null } | null> {
  const res = await supa.from("chat_messages").select("id, answer, summary, user_id").eq("id", messageId).maybeSingle();
  const row = must(res, "chat_messages") as { id: string; answer: string | null; summary: string | null; user_id: string } | null;
  return row && row.user_id === userId ? { id: row.id, answer: row.answer, summary: row.summary } : null;
}

/** An Engine program a member may choose. */
export interface EngineProgramRow { id: string; name: string; description: string | null; days_per_week: number; total_days: number; total_months: number | null; sort_order: number }
/** The Engine programs a member may be on today, in the order they are listed. */
export async function pullEnginePrograms(supa: SupabaseClient): Promise<EngineProgramRow[]> {
  const res = await supa.from("engine_programs").select("id, name, description, days_per_week, total_days, total_months, sort_order").eq("is_active", true).order("sort_order");
  return (must(res, "engine_programs") ?? []) as EngineProgramRow[];
}
