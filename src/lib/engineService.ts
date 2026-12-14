/**
 * Engine Service — client-side data access for the Engine conditioning program.
 * All queries use the shared supabase client with session-based auth (RLS).
 */

import { supabase } from './supabase';
import { translateSwitchPosition, type SwitchMappingRow } from '../../supabase/functions/_shared/engine-switch.ts';
export { isCurrentPassSession } from '../../supabase/functions/_shared/engine-restart.ts';
import { goalWriteFor } from './engineGoalRules';

// ─── Types ───────────────────────────────────────────────────────────

export interface EngineWorkout {
  id: string;
  program_type: string;
  day_number: number;
  day_type: string;
  phase: number;
  block_count: number | null;
  set_rest_seconds: number | null;
  block_1_params: Record<string, unknown> | null;
  block_2_params: Record<string, unknown> | null;
  block_3_params: Record<string, unknown> | null;
  block_4_params: Record<string, unknown> | null;
  total_duration_minutes: number | null;
  base_intensity_percent: number | null;
  month: number | null;
  avg_work_rest_ratio: number | null;
  // SEQUENCE IDENTITY: the athlete-facing day number (1,2,3… in program
  // order) and the position identity used for routing, overrides, the
  // pointer, and completion. Set by getWorkoutsForProgram from
  // engine_program_mapping.program_sequence_order. day_number is the CATALOG
  // content reference only.
  sequence_position?: number;
  /** Program-wide week from the mapping; null when the mapping has none. Set by getWorkoutsForProgram. */
  week_number?: number | null;
}

export interface EngineDayType {
  id: string;
  name: string;
  phase_requirement: number;
  block_count: number;
  set_rest_seconds: number | null;
  block_1_params: Record<string, unknown> | null;
  block_2_params: Record<string, unknown> | null;
  block_3_params: Record<string, unknown> | null;
  block_4_params: Record<string, unknown> | null;
  max_duration_minutes: number | null;
  class: 'develop' | 'assess';
  trains: string[];
  prerequisites: string[];
}

export interface EngineProgramMapping {
  id: number;
  engine_program_id: string;
  engine_workout_day_number: number;
  program_sequence_order: number;
  week_number: number | null;
  month: number;
}

export interface EngineWorkoutSession {
  id: string;
  user_id: string;
  date: string;
  program_day: number | null;
  program_day_number: number | null;
  day_type: string | null;
  modality: string | null;
  units: string | null;
  target_pace: number | null;
  actual_pace: number | null;
  total_output: number | null;
  performance_ratio: number | null;
  calculated_rpm: number | null;
  average_heart_rate: number | null;
  peak_heart_rate: number | null;
  perceived_exertion: number | null;
  workout_data: Record<string, unknown> | null;
  completed: boolean;
  program_version: string;
  // Program-sequence position this session was trained at (sequence-identity
  // migration; backfilled for history, NULL for out-of-program sessions).
  sequence_position?: number | null;
  /** Continuum Phase 2: the per-segment target snapshot frozen when the session
   *  was started (engine-day-targets); null on legacy-target sessions. */
  targets?: Record<string, unknown> | null;
  created_at: string;
}

export interface EngineTimeTrial {
  id: string;
  user_id: string;
  modality: string;
  date: string;
  total_output: number;
  calculated_rpm: number | null;
  units: string | null;
  is_current: boolean;
}

export interface EngineModalityPreference {
  modality: string;
  primary_unit: string | null;
  secondary_unit: string | null;
}

export interface EnginePerformanceMetrics {
  day_type: string;
  modality: string;
  learned_max_pace: number | null;
  rolling_avg_ratio: number | null;
  rolling_count: number;
  last_5_ratios: number[];
}

export interface EngineUserProgress {
  engine_program_version: string | null;
  engine_current_day: number;
  engine_months_unlocked: number;
  /** Athlete-stated conditioning objective (optional). The sequencer and the
   *  chat athlete card read it; null means unset and changes nothing. */
  engine_goal: string | null;
  /** AI sequencing on (the default for new subscribers; Settings is the
   *  opt-out). On: the gear menu offers days per week only. Off: tracks. */
  engine_ai_sequencing?: boolean | null;
}

export interface EngineProgram {
  id: string;
  name: string;
  description: string | null;
  days_per_week: number;
  total_days: number;
  total_months: number | null;
  sort_order: number;
  is_active: boolean;
}

// ─── Work duration calculation ────────────────────────────────────────

/**
 * Calculate the total work-only duration (in seconds) for a workout,
 * summing across all blocks. This is the value used for pacing —
 * rest time is excluded.
 */
export function calculateWorkDurationSeconds(workout: EngineWorkout): number {
  const blockParams: (Record<string, unknown> | null)[] = [
    workout.block_1_params,
    workout.block_2_params,
    workout.block_3_params,
    workout.block_4_params,
  ];
  const blockCount = workout.block_count ?? 1;
  let totalWork = 0;

  for (let b = 0; b < blockCount; b++) {
    const raw = blockParams[b];
    if (!raw) continue;

    const rounds = resolveNumParam(raw.rounds, 1);
    const workDur = resolveNumParam(raw.workDuration, 0);
    const workProg = raw.workProgression as string | undefined;

    if (workDur === 0) continue;

    // Flux & polarized: workDuration is the total continuous time (all work)
    if (workProg === 'alternating_paces' || workProg === 'continuous_with_bursts' || workProg === 'progressive_flux_intensity') {
      totalWork += workDur;

    // Progressive: work duration increases each round
    } else if (workProg === 'increasing' && typeof raw.workDurationIncrement === 'number' && raw.workDurationIncrement !== 0) {
      const inc = raw.workDurationIncrement;
      // round 0: workDur, round 1: workDur + inc, ..., round n-1: workDur + (n-1)*inc
      totalWork += rounds * workDur + inc * (rounds * (rounds - 1)) / 2;

    // Single or consistent: simple multiply
    } else {
      totalWork += rounds * workDur;
    }
  }

  return totalWork;
}

/** Calculate work duration in minutes (rounded). */
export function calculateWorkDurationMinutes(workout: EngineWorkout): number {
  return Math.round(calculateWorkDurationSeconds(workout) / 60);
}

function resolveNumParam(v: unknown, fallback = 0): number {
  if (v === undefined || v === null) return fallback;
  if (typeof v === 'number') return v;
  if (Array.isArray(v) && typeof v[0] === 'number') return v[0];
  return fallback;
}

// ─── Workouts (read-only reference data) ─────────────────────────────

/** Load all 720 workouts (or for a specific program_type). */
export async function loadWorkouts(
  programType = 'main_5day'
): Promise<EngineWorkout[]> {
  const { data, error } = await supabase
    .from('engine_workouts')
    .select('*')
    .eq('program_type', programType)
    .order('day_number');

  if (error) throw error;
  return data ?? [];
}

/** Load a single workout by day number. */
export async function loadWorkoutForDay(
  dayNumber: number,
  programType = 'main_5day'
): Promise<EngineWorkout | null> {
  // Pure CATALOG content lookup (dayNumber = catalog day). Position-aware
  // callers (day page / review page) check loadDayOverride(seq) first —
  // sequence-identity: overrides key on positions, content on catalog days.
  const { data, error } = await supabase
    .from('engine_workouts')
    .select('*')
    .eq('program_type', programType)
    .eq('day_number', dayNumber)
    .maybeSingle();

  if (error) throw error;
  return data;
}

/** Load the current user's generated workout at a SEQUENCE position, if any.
 *  Carries the sequencer's "why today" line (override_reason) — written for
 *  the athlete and shown on the day preview. */
export async function loadDayOverride(
  position: number
): Promise<(EngineWorkout & { override_reason: string | null }) | null> {
  const { data: auth } = await supabase.auth.getUser();
  const uid = auth?.user?.id;
  if (!uid) return null;
  // Overrides are program-scoped: only serve content generated for the user's
  // CURRENT program, never a different program's day at the same position.
  const { data: prof } = await supabase
    .from('athlete_profiles')
    .select('engine_program_version')
    .eq('user_id', uid)
    .maybeSingle();
  // No program chosen (never set up, or reset when access ended): no day to serve.
  if (!prof?.engine_program_version) return null;
  const version = prof.engine_program_version;
  // LIVE rows only, and that is enforced by the table's row policy, not here
  // (2026-11-21): a day archived by an Engine reset is invisible to the
  // athlete's own session, so this app — and any older copy of it still open
  // in a browser — can never be served one. Same for every override read below.
  const { data: ov } = await supabase
    .from('engine_user_day_overrides')
    .select('engine_workout_id, reason')
    .eq('user_id', uid)
    .eq('program_version', version)
    .eq('sequence_position', position)
    .maybeSingle();
  if (!ov?.engine_workout_id) return null;
  const { data: w } = await supabase
    .from('engine_workouts')
    .select('*')
    .eq('id', ov.engine_workout_id)
    .maybeSingle();
  if (!w) return null;
  const reason = typeof ov.reason === 'string' && ov.reason.trim() !== '' ? ov.reason.trim() : null;
  return { ...w, override_reason: reason };
}

/** Load all day type definitions. */
export async function loadDayTypes(): Promise<EngineDayType[]> {
  const { data, error } = await supabase
    .from('engine_day_types')
    .select('*')
    .order('name');

  if (error) throw error;
  return data ?? [];
}

/** Load a single day type by id. */
export async function loadDayType(id: string): Promise<EngineDayType | null> {
  const { data, error } = await supabase
    .from('engine_day_types')
    .select('*')
    .eq('id', id)
    .maybeSingle();

  if (error) throw error;
  return data;
}

// ─── Program registry ────────────────────────────────────────────────

/** Load all active program variants. */
export async function loadPrograms(): Promise<EngineProgram[]> {
  const { data, error } = await supabase
    .from('engine_programs')
    .select('*')
    .eq('is_active', true)
    .order('sort_order');

  if (error) throw error;
  return data ?? [];
}

// ─── Program mapping ─────────────────────────────────────────────────

/** Get program mapping for a given program variant (e.g. 'main_3day'). */
export async function getProgramMapping(
  programId: string
): Promise<EngineProgramMapping[]> {
  const { data, error } = await supabase
    .from('engine_program_mapping')
    .select('*')
    .eq('engine_program_id', programId)
    .order('program_sequence_order');

  if (error) throw error;
  return data ?? [];
}

/** The position of the time-trial day in one month of a program: the day a
 *  member is sent to when they want a time trial on a machine. null when the
 *  month has none. */
export async function timeTrialPositionInMonth(programId: string, month: number): Promise<number | null> {
  const days = (await getProgramMapping(programId)).filter((m) => m.month === month);
  if (days.length === 0) return null;
  const { data, error } = await supabase
    .from('engine_workouts')
    .select('day_number')
    .eq('program_type', 'main_5day')
    .eq('day_type', 'time_trial')
    .in('day_number', days.map((m) => m.engine_workout_day_number));
  if (error) throw error;
  const trials = new Set((data ?? []).map((w) => w.day_number as number));
  return days.find((m) => trials.has(m.engine_workout_day_number))?.program_sequence_order ?? null;
}

/**
 * SEQUENCE IDENTITY: engine_current_day, sessions' sequence_position, the
 * /engine/training/:day route, and override positions are all PROGRAM
 * SEQUENCE positions (1..N in program order — the number the athlete sees).
 * In this space advancement is simply +1 (clamped to the program's length);
 * the catalog day number is a content reference resolved through the mapping
 * at render time, never a position.
 *
 * History: positions used to be catalog day numbers, which coincide with
 * sequence only for plain main_5day. Every other program broke — stranded
 * pointers, un-varied varied programs, and irreducible ambiguity on
 * vo2max/hyrox programs that schedule one catalog day at up to 7 positions.
 */

/** Number of sequence positions in a program (its length in days). */
export async function getProgramLength(programId: string): Promise<number> {
  const { count, error } = await supabase
    .from('engine_program_mapping')
    .select('id', { count: 'exact', head: true })
    .eq('engine_program_id', programId);
  if (error) throw error;
  return count ?? 0;
}

// Legacy version strings → current program IDs
const VERSION_ALIASES: Record<string, string> = {
  '5-day': 'main_5day',
  '3-day': 'main_3day',
};

/**
 * Get workouts for a program version, in the variant's sequence order.
 * All variants (including main_5day) use the mapping table for uniform handling.
 */
export async function getWorkoutsForProgram(
  version: string
): Promise<EngineWorkout[]> {
  const normalizedVersion = VERSION_ALIASES[version] ?? version;
  const mapping = await getProgramMapping(normalizedVersion);
  if (mapping.length === 0) return [];

  const dayNumbers = mapping.map((m) => m.engine_workout_day_number);

  // Fetch catalog workouts in batches of 100 to avoid URL length limits
  const workouts: EngineWorkout[] = [];
  for (let i = 0; i < dayNumbers.length; i += 100) {
    const batch = dayNumbers.slice(i, i + 100);
    const { data, error } = await supabase
      .from('engine_workouts')
      .select('*')
      .eq('program_type', 'main_5day')
      .in('day_number', batch);

    if (error) throw error;
    if (data) workouts.push(...data);
  }

  // Return in mapping sequence order, with month overridden from the
  // program mapping (not the catalog). Specialty programs curate days
  // from across the 720-day catalog, so the catalog's month column is
  // meaningless for them; engine_program_mapping.month owns the truth.
  const byDay = new Map(workouts.map((w) => [w.day_number, w]));
  const result: EngineWorkout[] = [];
  for (const m of mapping) {
    const w = byDay.get(m.engine_workout_day_number);
    if (!w) continue;
    result.push({ ...w, month: m.month, sequence_position: m.program_sequence_order, week_number: m.week_number ?? null });
  }

  // AI self-sequencer overrides: swap generated workout content in at any
  // position this user has an override for. Sparse — everything else is catalog.
  // Matched on day_number, which is the position the dashboard/runner use
  // (and the program_day_number the sequencer keys overrides by). Scoped to this
  // program so a different program's generated days never bleed in at the same
  // position. Uses the raw engine_program_version (what the sequencer wrote).
  await applyDayOverrides(result, version);
  return result;
}

/** Replace workout content at positions the current user has overrides for (in place). */
async function applyDayOverrides(result: EngineWorkout[], version: string): Promise<void> {
  const { data: auth } = await supabase.auth.getUser();
  const uid = auth?.user?.id;
  if (!uid) return;
  const { data: overrides } = await supabase
    .from('engine_user_day_overrides')
    .select('sequence_position, engine_workout_id')
    .eq('user_id', uid)
    .eq('program_version', version);
  if (!overrides || overrides.length === 0) return;

  const genById = new Map<string, EngineWorkout>();
  const ids = overrides.map((o) => o.engine_workout_id);
  const { data: gen } = await supabase.from('engine_workouts').select('*').in('id', ids);
  for (const w of gen ?? []) genById.set(w.id, w as EngineWorkout);

  // Sequence-identity: overrides key on true sequence positions; match the
  // workout rows by their sequence_position, not the catalog day_number
  // (which repeats across positions in vo2max/hyrox programs).
  const ovByPos = new Map(overrides.map((o) => [o.sequence_position, o.engine_workout_id]));
  for (let i = 0; i < result.length; i++) {
    const pos = result[i].sequence_position;
    const gid = pos != null ? ovByPos.get(pos) : undefined;
    const g = gid ? genById.get(gid) : undefined;
    if (g) {
      result[i] = { ...g, day_number: result[i].day_number, month: result[i].month, sequence_position: pos, week_number: result[i].week_number ?? null };
    }
  }
}

// ─── Completed sessions (user-scoped) ────────────────────────────────

/**
 * Load completed workout sessions for the current user.
 *
 * @param programId Optional program version. When provided, results are
 *   scoped to that program only — used by the dashboard so "Completed: N"
 *   reflects progress in the user's current program. When omitted, returns
 *   every completed session across every program the user has touched —
 *   used by analytics so the training history stays continuous.
 */
/**
 * ISO timestamp of the most recent "restart from Day 1" of this program, or
 * null if never restarted. Sessions created before this moment are archived:
 * excluded from program progress, kept for PRs/analytics/leaderboard.
 */
export async function getProgramRestartAt(programId: string): Promise<string | null> {
  const { data } = await supabase
    .from('athlete_profiles')
    .select('engine_restarts')
    .maybeSingle();
  const map = (data?.engine_restarts ?? {}) as Record<string, string>;
  return map[programId] ?? null;
}

export async function loadCompletedSessions(
  programId?: string
): Promise<EngineWorkoutSession[]> {
  let query = supabase
    .from('engine_workout_sessions')
    .select('*')
    .eq('completed', true)
    .order('date', { ascending: false });

  if (programId) {
    query = query.eq('program_version', programId);
    const restartAt = await getProgramRestartAt(programId);
    if (restartAt) query = query.gt('created_at', restartAt);
  }

  const { data, error } = await query;

  if (error) throw error;
  return data ?? [];
}

/** Concise, human modality label for share cards / summaries. */
const MODALITY_LABELS: Record<string, string> = {
  c2_row_erg: 'Row', rogue_row_erg: 'Row',
  c2_bike_erg: 'Bike Erg', echo_bike: 'Echo Bike', assault_bike: 'Assault Bike',
  airdyne_bike: 'AirDyne', other_bike: 'Bike', outdoor_bike_ride: 'Ride',
  c2_ski_erg: 'Ski Erg',
  assault_runner: 'Assault Runner', assault_runner_run: 'Assault Runner',
  trueform: 'TrueForm', trueform_treadmill: 'TrueForm',
  motorized_treadmill: 'Treadmill', other_treadmill: 'Treadmill',
  outdoor_run: 'Run', road_run: 'Run', track_run: 'Run', trail_run: 'Trail Run',
};

export function engineModalityLabel(modality: string | null | undefined): string {
  if (!modality) return 'Engine';
  return MODALITY_LABELS[modality] ?? modality.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Load completed sessions filtered by day type (e.g. all past anaerobic days). */
export async function getSessionsByDayType(
  dayType: string
): Promise<EngineWorkoutSession[]> {
  const { data, error } = await supabase
    .from('engine_workout_sessions')
    .select('*')
    .eq('completed', true)
    .eq('day_type', dayType)
    .order('date', { ascending: false });

  if (error) throw error;
  return data ?? [];
}

/**
 * Best PACE (calculated_rpm) for a (day_type, modality, units) — used for the
 * "personal best" check on the completion/review screens and share card. Pace,
 * not raw output, so it's duration-normalized (a longer session of the same day
 * type doesn't auto-win). Scoped by units because pace is incomparable across
 * units (cal/min vs m/min). RLS scopes to the user. Pass the current session id
 * to exclude it.
 */
export async function getBestPaceForDayType(
  dayType: string,
  modality: string,
  units: string,
  excludeSessionId?: string,
): Promise<number | null> {
  let q = supabase
    .from('engine_workout_sessions')
    .select('calculated_rpm')
    .eq('completed', true)
    .eq('day_type', dayType)
    .eq('modality', modality)
    .eq('units', units)
    .not('calculated_rpm', 'is', null)
    .order('calculated_rpm', { ascending: false })
    .limit(1);
  if (excludeSessionId) q = q.neq('id', excludeSessionId);

  const { data, error } = await q.maybeSingle();
  if (error) throw error;
  return (data?.calculated_rpm as number | undefined) ?? null;
}

/** True when this session's pace is the best ever for its day-type/modality/units. */
export async function isPersonalBestSession(session: EngineWorkoutSession): Promise<boolean> {
  if (session.calculated_rpm == null || !session.day_type || !session.modality || !session.units) {
    return false;
  }
  const best = await getBestPaceForDayType(
    session.day_type,
    session.modality,
    session.units,
    session.id,
  );
  return best == null || session.calculated_rpm > best;
}

/** Get a specific session by SEQUENCE position (sequence-identity). */
export async function getWorkoutSessionByDay(
  sequencePosition: number
): Promise<EngineWorkoutSession | null> {
  // Respect a program restart: pre-restart sessions are archived and must not
  // count as "already done this day" (or feed Rocket Races pairing).
  const { data: prof } = await supabase
    .from('athlete_profiles')
    .select('engine_program_version, engine_restarts')
    .maybeSingle();
  const restartMap = (prof?.engine_restarts ?? {}) as Record<string, string>;
  const restartAt = prof?.engine_program_version ? restartMap[prof.engine_program_version] ?? null : null;

  let query = supabase
    .from('engine_workout_sessions')
    .select('*')
    .eq('sequence_position', sequencePosition)
    .order('created_at', { ascending: false })
    .limit(1);
  if (prof?.engine_program_version) query = query.eq('program_version', prof.engine_program_version);
  if (restartAt) query = query.gt('created_at', restartAt);

  const { data, error } = await query.maybeSingle();

  if (error) throw error;
  return data;
}

/**
 * Find the nearest preceding Rocket Races A day (by PROGRAM SEQUENCE) and its
 * completed session. Sequence-identity: precedence means "earlier in this
 * athlete's program", walked through the mapping — the old catalog-day scan
 * also silently matched nothing for non-5day program ids (engine_workouts only
 * has program_type 'main_5day').
 */
export async function findPrecedingRocketRacesA(
  sequencePosition: number,
  programId = 'main_5day'
): Promise<{ partADay: number; session: EngineWorkoutSession | null } | null> {
  const mapping = await getProgramMapping(programId).catch(() => []);
  const preceding = mapping
    .filter((m) => m.program_sequence_order < sequencePosition)
    .sort((a, b) => b.program_sequence_order - a.program_sequence_order);
  if (preceding.length === 0) return null;

  // Bounded window — Rocket Races pairs sit within a couple of weeks.
  const window = preceding.slice(0, 30);

  // Effective day-type per position = override ?? catalog — the same rule the
  // day page renders by. Resolving through the catalog alone both
  // false-matches (catalog says A, but the sequencer replaced that day — B
  // would inherit from a session of the wrong type) and misses (the sequencer
  // placed an A where the catalog has something else).
  const ovTypeByPos = new Map<number, string>();
  const { data: auth } = await supabase.auth.getUser();
  const uid = auth?.user?.id;
  if (uid) {
    const { data: ovs } = await supabase
      .from('engine_user_day_overrides')
      .select('sequence_position, engine_workout_id')
      .eq('user_id', uid)
      .eq('program_version', programId)
      .in('sequence_position', window.map((m) => m.program_sequence_order));
    const ids = (ovs ?? []).map((o) => o.engine_workout_id as string).filter(Boolean);
    if (ids.length > 0) {
      const { data: gen } = await supabase
        .from('engine_workouts')
        .select('id, day_type')
        .in('id', ids);
      const typeById = new Map((gen ?? []).map((w) => [w.id as string, w.day_type as string]));
      for (const o of ovs ?? []) {
        const t = typeById.get(o.engine_workout_id as string);
        if (t) ovTypeByPos.set(o.sequence_position as number, t);
      }
    }
  }

  const { data: workouts } = await supabase
    .from('engine_workouts')
    .select('day_number, day_type')
    .eq('program_type', 'main_5day')
    .in('day_number', window.map((m) => m.engine_workout_day_number));
  const typeByDay = new Map((workouts ?? []).map((w) => [w.day_number, w.day_type]));

  const partA = window.find(
    (m) =>
      (ovTypeByPos.get(m.program_sequence_order) ?? typeByDay.get(m.engine_workout_day_number)) ===
        'rocket_races_a',
  );
  if (!partA) return null;

  const partADay = partA.program_sequence_order;
  const session = await getWorkoutSessionByDay(partADay);
  return { partADay, session };
}

/** Save a completed workout session. */
export async function saveWorkoutSession(
  session: Omit<EngineWorkoutSession, 'id' | 'user_id' | 'created_at'>
): Promise<EngineWorkoutSession> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error('Not authenticated');

  const { data, error } = await supabase
    .from('engine_workout_sessions')
    .insert({ ...session, user_id: user.id })
    .select()
    .single();

  if (error) throw error;
  return data;
}

// ─── Time trials ─────────────────────────────────────────────────────

/** Load current time trial baselines, optionally filtered by modality and units. */
export async function loadTimeTrialBaselines(
  modality?: string,
  units?: string
): Promise<EngineTimeTrial[]> {
  let query = supabase
    .from('engine_time_trials')
    .select('*')
    .eq('is_current', true)
    .order('date', { ascending: false });

  if (modality) {
    query = query.eq('modality', modality);
  }
  if (units) {
    query = query.eq('units', units);
  }

  const { data, error } = await query;
  if (error) throw error;
  return data ?? [];
}

/** Load ALL time trials (including non-current) for charting history. */
export async function loadAllTimeTrials(): Promise<EngineTimeTrial[]> {
  const { data, error } = await supabase
    .from('engine_time_trials')
    .select('*')
    .order('date', { ascending: false });

  if (error) throw error;
  return data ?? [];
}

/** Save a new time trial result. Marks previous trials for this machine IN THIS UNIT as not current.
 *  A trial in calories and a trial in watts on the same machine are two baselines: until 2026-11-26
 *  saving one retired the other, leaving the athlete with no target in that unit. */
export async function saveTimeTrial(
  trial: Pick<EngineTimeTrial, 'modality' | 'total_output' | 'calculated_rpm' | 'units'>
): Promise<EngineTimeTrial> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error('Not authenticated');

  // Mark previous trials for this machine and unit as not current
  await supabase
    .from('engine_time_trials')
    .update({ is_current: false })
    .eq('user_id', user.id)
    .eq('modality', trial.modality)
    .eq('units', trial.units)
    .eq('is_current', true);

  const { data, error } = await supabase
    .from('engine_time_trials')
    .insert({
      user_id: user.id,
      modality: trial.modality,
      total_output: trial.total_output,
      calculated_rpm: trial.calculated_rpm,
      units: trial.units,
      is_current: true,
    })
    .select()
    .single();

  if (error) throw error;
  return data;
}

// ─── Modality preferences ────────────────────────────────────────────

/** Load unit preference for a specific modality. */
export async function loadModalityPreference(
  modality: string
): Promise<EngineModalityPreference | null> {
  const { data, error } = await supabase
    .from('engine_user_modality_preferences')
    .select('modality, primary_unit, secondary_unit')
    .eq('modality', modality)
    .maybeSingle();

  if (error) throw error;
  return data;
}

/** Save unit preference for a modality (upsert). */
export async function saveModalityPreference(
  pref: EngineModalityPreference
): Promise<void> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error('Not authenticated');

  const { error } = await supabase
    .from('engine_user_modality_preferences')
    .upsert(
      {
        user_id: user.id,
        modality: pref.modality,
        primary_unit: pref.primary_unit,
        secondary_unit: pref.secondary_unit,
      },
      { onConflict: 'user_id,modality' }
    );

  if (error) throw error;
}

// ─── Performance metrics ─────────────────────────────────────────────

/** Get performance metrics for a specific day_type + modality. */
export async function getPerformanceMetrics(
  dayType: string,
  modality: string
): Promise<EnginePerformanceMetrics | null> {
  const { data, error } = await supabase
    .from('engine_user_performance_metrics')
    .select('day_type, modality, learned_max_pace, rolling_avg_ratio, rolling_count, last_5_ratios')
    .eq('day_type', dayType)
    .eq('modality', modality)
    .maybeSingle();

  if (error) throw error;
  return data;
}

/** Get all performance metrics for the current user. */
export async function getAllPerformanceMetrics(): Promise<EnginePerformanceMetrics[]> {
  const { data, error } = await supabase
    .from('engine_user_performance_metrics')
    .select('day_type, modality, learned_max_pace, rolling_avg_ratio, rolling_count, last_5_ratios');

  if (error) throw error;
  return data ?? [];
}

/** Update performance metrics after a workout (calls the RPC function). */
export async function updatePerformanceMetrics(
  dayType: string,
  modality: string,
  performanceRatio: number,
  actualPace: number
): Promise<void> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error('Not authenticated');

  const { error } = await supabase.rpc('update_engine_performance_metrics', {
    p_user_id: user.id,
    p_day_type: dayType,
    p_modality: modality,
    p_performance_ratio: performanceRatio,
    p_actual_pace: actualPace,
  });

  if (error) throw error;
}

// ─── User progress (from athlete_profiles) ───────────────────────────

/** Load the user's Engine progress fields. */
export async function loadUserProgress(): Promise<EngineUserProgress | null> {
  const { data, error } = await supabase
    .from('athlete_profiles')
    .select('engine_program_version, engine_current_day, engine_months_unlocked, engine_goal, engine_ai_sequencing')
    .maybeSingle();

  if (error) throw error;
  return data;
}

/** Save the athlete's goal. ONE GOAL (founder decision 2026-11-10): the text
 *  is shared by the Engine sequencer and AI Programming, so this writes both
 *  `engine_goal` and the profile `goal`; the Athlete page writes both too, and
 *  the latest edit anywhere prevails. Upsert so an engine-only athlete with no
 *  profile row yet still gets one.
 *  BLANK IS A NO-OP (review fix 2026-11-11): the Engine setup and the program
 *  switcher pre-fill this field from the profile; a failed load or an untouched
 *  field must never null a goal the athlete typed elsewhere.
 *  CLEARING ON PURPOSE (2026-11-23): the Engine dashboard tells the member
 *  "Leave blank any time", but its blank save was skipped too, so the goal
 *  looked cleared and stayed stored. The dashboard now passes `allowClear`;
 *  what a clear writes is decided in goalWriteFor (engineGoalRules.ts). */
export async function saveEngineGoal(
  goal: string,
  opts: { allowClear?: boolean; hasProgramming?: boolean } = {},
): Promise<void> {
  const write = goalWriteFor(goal, opts);
  if (!write) return;

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error('Not authenticated');

  // A clear only ever touches an existing row; there is nothing to clear
  // without one, and an upsert would create a profile row to hold nulls.
  const { error } = write.engine_goal === null
    ? await supabase.from('athlete_profiles').update(write).eq('user_id', user.id)
    : await supabase
      .from('athlete_profiles')
      .upsert(
        { user_id: user.id, ...write },
        { onConflict: 'user_id' }
      );

  if (error) throw error;
}

/** The shared goal text for pre-filling the Engine setup: the Engine goal if
 *  set, else the AI Programming profile goal (an All Access athlete who set
 *  up Programming first). */
export async function loadSharedGoal(): Promise<string> {
  const { data } = await supabase
    .from('athlete_profiles')
    .select('engine_goal, goal')
    .maybeSingle();
  return (data?.engine_goal as string | null) || (data?.goal as string | null) || '';
}

/** Turn the AI sequencer on. Called ONLY by the Engine setup, when a new
 *  subscriber chooses to have the Engine build their days (founder,
 *  2026-12-14; Settings turns it on or off afterwards). Deliberately separate from
 *  saveProgramVersion so no other program write — the switcher, an admin
 *  tool, a future caller — can flip an athlete who opted out. */
export async function enableAiSequencing(): Promise<void> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error('Not authenticated');

  const { error } = await supabase
    .from('athlete_profiles')
    .upsert(
      { user_id: user.id, engine_ai_sequencing: true },
      { onConflict: 'user_id' }
    );

  if (error) throw error;
}

/** Turn the AI sequencer off. Called by the Engine setup when a new
 *  subscriber chooses to follow a track (founder, 2026-12-14): a track pick
 *  always means the sequencer is off, whatever the flag held before. */
export async function disableAiSequencing(): Promise<void> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error('Not authenticated');

  const { error } = await supabase
    .from('athlete_profiles')
    .upsert(
      { user_id: user.id, engine_ai_sequencing: false },
      { onConflict: 'user_id' }
    );

  if (error) throw error;
}

/** Save the user's chosen program version (initial selection). engine_months_unlocked is owned by the payment path (stripe-webhook) — never set here.
 *  Does NOT touch engine_ai_sequencing: the Engine setup calls
 *  enableAiSequencing() explicitly for a new subscriber. */
export async function saveProgramVersion(version: string): Promise<void> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error('Not authenticated');

  // Sequence identity: every program starts at position 1 (the catalog day
  // behind position 1 is resolved through the mapping at render time).
  const { error } = await supabase
    .from('athlete_profiles')
    .upsert(
      { user_id: user.id, engine_program_version: version, engine_current_day: 1 },
      { onConflict: 'user_id' }
    );

  if (error) throw error;
}


/** Load the user's current program version. */
export async function loadProgramVersion(): Promise<string> {
  const progress = await loadUserProgress();
  return progress?.engine_program_version ?? 'main_5day';
}

/**
 * Switch the user to a different program variant (days per week).
 *
 * Founder decision 2026-11-12: the switch takes effect at the NEXT WEEK
 * BOUNDARY — an athlete in month two, week two of the 3-day program who
 * switches to 4 days picks up at month two, week three of the 4-day
 * program (translateSwitchPosition, shared with the sequencer's tests).
 * Earlier months are credited, never redone. Without progress in the old
 * program, or where a mapping has no week numbers, the old rule applies:
 * pick up after the furthest completed position in the new program, Day 1
 * when there is none; never move backwards in a program already trained.
 *
 * What this does NOT touch:
 *   - engine_months_unlocked (paid access persists across switches)
 *   - engine_workout_sessions (completions are preserved; scoped to the
 *     originating program via program_version)
 */
export async function switchProgram(newProgramId: string): Promise<void> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error('Not authenticated');

  const { data: prof } = await supabase
    .from('athlete_profiles')
    .select('engine_program_version')
    .eq('user_id', user.id)
    .maybeSingle();
  const oldProgramId = (prof?.engine_program_version as string | null) ?? null;

  // Furthest completed sequence position in a program, restart-aware (a
  // restart archives earlier sessions so they don't resurrect a position).
  const maxCompletedIn = async (programId: string): Promise<number> => {
    const restartAt = await getProgramRestartAt(programId);
    let q = supabase
      .from('engine_workout_sessions')
      .select('sequence_position')
      .eq('user_id', user.id)
      .eq('program_version', programId)
      .eq('completed', true)
      .not('sequence_position', 'is', null);
    if (restartAt) q = q.gt('created_at', restartAt);
    const { data } = await q;
    return (data ?? []).reduce((mx, r) => Math.max(mx, (r.sequence_position as number) ?? 0), 0);
  };
  const mappingOf = async (programId: string): Promise<SwitchMappingRow[]> => {
    const { data } = await supabase
      .from('engine_program_mapping')
      .select('program_sequence_order, month, week_number')
      .eq('engine_program_id', programId);
    return (data ?? []).map((r) => ({
      seq: r.program_sequence_order as number,
      month: (r.month as number) ?? 1,
      week: (r.week_number as number | null) ?? null,
    }));
  };

  const [newMax, newMapping] = await Promise.all([maxCompletedIn(newProgramId), mappingOf(newProgramId)]);
  const [oldMax, oldMapping] = oldProgramId && oldProgramId !== newProgramId
    ? await Promise.all([maxCompletedIn(oldProgramId), mappingOf(oldProgramId)])
    : [0, [] as SwitchMappingRow[]];

  const landing = translateSwitchPosition(oldMapping, oldMax, newMapping, newMax);
  const newCurrentDay = landing.position;

  const { error } = await supabase
    .from('athlete_profiles')
    .update({
      engine_program_version: newProgramId,
      engine_current_day: newCurrentDay,
    })
    .eq('user_id', user.id);

  if (error) throw error;

  // Clear any prior AI overrides for the program being switched INTO. They were
  // generated against an older position/diagnosis; leaving them would serve stale
  // upcoming days (and the cron's "block consumed" check would treat them as a
  // fresh block). The sequencer regenerates against the current diagnosis once the
  // gate is met. Overrides for OTHER programs are left untouched.
  await supabase
    .from('engine_user_day_overrides')
    .delete()
    .eq('user_id', user.id)
    .eq('program_version', newProgramId);
}

/** Advance the user's current day (called after completing a workout). */
export async function advanceCurrentDay(newDay: number): Promise<void> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error('Not authenticated');

  const { error } = await supabase
    .from('athlete_profiles')
    .update({ engine_current_day: newDay })
    .eq('user_id', user.id);

  if (error) throw error;
}

/**
 * Restart a program from Day 1 — a full "start over" as the athlete
 * experiences it, without destroying their record:
 *   - Stamps engine_restarts[programId] = now: sessions before this moment
 *     are ARCHIVED — excluded from program progress (dashboard, prior-session
 *     checks, Rocket Races pairing, switchProgram's resume point) but kept in
 *     engine_workout_sessions for PRs, analytics, and the leaderboard.
 *   - Resets the current-day pointer to 1.
 *   - Clears pacing calibration (performance metrics; current time-trial
 *     flags) so Day 1's time trial sets a genuinely fresh baseline — the
 *     coach and targets treat them like a new athlete.
 *   - Clears the program's AI day overrides (same hygiene as switchProgram):
 *     they were generated against the old position.
 * What this does NOT touch: engine_months_unlocked (paid access is not a
 * progress concept) and historical session rows.
 */
export async function restartProgram(programId: string): Promise<void> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error('Not authenticated');

  const { data: prof } = await supabase
    .from('athlete_profiles')
    .select('engine_restarts')
    .eq('user_id', user.id)
    .maybeSingle();
  const restarts = { ...((prof?.engine_restarts ?? {}) as Record<string, string>) };
  restarts[programId] = new Date().toISOString();

  // Sequence identity: Day 1 = position 1, for every program.
  const { error } = await supabase
    .from('athlete_profiles')
    .update({ engine_restarts: restarts, engine_current_day: 1 })
    .eq('user_id', user.id);
  if (error) throw error;

  // Fresh pacing calibration: rolling metrics go, old time trials stop being
  // "current" (rows remain for history/analytics).
  await supabase
    .from('engine_user_performance_metrics')
    .delete()
    .eq('user_id', user.id);
  await supabase
    .from('engine_time_trials')
    .update({ is_current: false })
    .eq('user_id', user.id)
    .eq('is_current', true);

  // Stale AI overrides for this program (mirrors switchProgram).
  await supabase
    .from('engine_user_day_overrides')
    .delete()
    .eq('user_id', user.id)
    .eq('program_version', programId);
}
