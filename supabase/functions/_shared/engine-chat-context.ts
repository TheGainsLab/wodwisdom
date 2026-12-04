/**
 * The two Engine blocks the chat coach is given, and where their member
 * information comes from.
 *
 *   buildEngineCoachingContext — the Engine DAY chat (one training day open)
 *   buildEngineAthleteCard     — every other chat, for an Engine member
 *
 * Both were in chat/index.ts and read the member's tables themselves. They
 * are here so the text is written in ONE place and the member's information
 * arrives through `EngineMemberReads`:
 *
 *   recordReads — from the member record (member-record.ts loadMemberEngine)
 *   tableReads  — the reads the chat made before, kept only so the two can be
 *                 compared for a real member with no AI call (metcon-dry-run,
 *                 step "engine_compare"). Removed once the comparison holds.
 *
 * The Engine catalog (programs, mapping, days, day types, reference curves)
 * is the same for every member and is still read here directly.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { conditioningStateFromRows, type ConditioningRows } from "./conditioning-state.ts";
import { basisFromRows, conditioningForCoach, refreshAssessmentInBackground, storedAssessmentFromRows } from "./engine-assessment.ts";
import { loadCurves, type PdCurves } from "./engine-continuum-io.ts";
import { screenTargetsBlock } from "./engine-screen-targets.ts";
import type { EngineDetailRows, ProfileRow } from "./member-record.ts";
import { formatDate, localDateAnchor, relativeDayMarker } from "./training-history.ts";

type Row = Record<string, unknown>;
type RecentSession = { date: string; day_type: string | null; program_day_number: number | null; performance_ratio: number | null; perceived_exertion: number | null; average_heart_rate: number | null };
type CurrentTrial = { modality: string; total_output: number | null; calculated_rpm: number | null; units: string | null; date: string | null };

/** Everything the two blocks read about ONE member on ONE Engine program. */
export interface EngineMemberReads {
  /** The sequencer's rewrite of this position that is in force, or null. */
  scopedOverride(seq: number): Promise<{ engine_workout_id: string | null; reason: string | null } | null>;
  /** The rewrites in force at these positions. */
  overridesAt(positions: number[]): Promise<Array<{ sequence_position: number; engine_workout_id: string | null }>>;
  /** The last 14 completed sessions on this program, newest first. */
  recentSessions(): Promise<RecentSession[]>;
  /** The time trial that is the current baseline, per machine. */
  currentTrials(): Promise<CurrentTrial[]>;
  /** The machine and unit they last chose, or null. */
  lastSelected(): Promise<{ primary_unit: string | null; secondary_unit: string | null } | null>;
  /** The machine of each completed session saved in the last 90 days. */
  modalities90(): Promise<Array<{ modality: string | null }>>;
  /** The stored assessment, the signals, the analytics and the curve. */
  conditioning(): Promise<string>;
}

/** The reads the chat made before the member record (see the file header).
 *  `refresh: false` never starts the background assessment write. */
export function tableReads(supa: SupabaseClient, userId: string, programVersion: string, opts: { refresh?: boolean } = {}): EngineMemberReads {
  return {
    async scopedOverride(seq) {
      const { data } = await supa.from("engine_user_day_overrides").select("engine_workout_id, reason")
        .eq("user_id", userId).eq("program_version", programVersion).eq("sequence_position", seq).is("archived_at", null).maybeSingle();
      return (data ?? null) as { engine_workout_id: string | null; reason: string | null } | null;
    },
    async overridesAt(positions) {
      const { data } = await supa.from("engine_user_day_overrides").select("sequence_position, engine_workout_id")
        .eq("user_id", userId).eq("program_version", programVersion).is("archived_at", null).in("sequence_position", positions);
      return (data ?? []) as Array<{ sequence_position: number; engine_workout_id: string | null }>;
    },
    async recentSessions() {
      const { data } = await supa.from("engine_workout_sessions")
        .select("date, day_type, program_day_number, performance_ratio, perceived_exertion, average_heart_rate")
        .eq("user_id", userId).eq("program_version", programVersion).eq("completed", true).order("date", { ascending: false }).limit(14);
      return (data ?? []) as RecentSession[];
    },
    async currentTrials() {
      const { data } = await supa.from("engine_time_trials").select("modality, total_output, calculated_rpm, units, date").eq("user_id", userId).eq("is_current", true);
      return (data ?? []) as CurrentTrial[];
    },
    async lastSelected() {
      const { data } = await supa.from("engine_user_modality_preferences").select("primary_unit, secondary_unit").eq("user_id", userId).eq("modality", "last_selected").maybeSingle();
      return (data ?? null) as { primary_unit: string | null; secondary_unit: string | null } | null;
    },
    async modalities90() {
      const { data } = await supa.from("engine_workout_sessions").select("modality").eq("user_id", userId).eq("completed", true)
        .gte("created_at", new Date(Date.now() - 90 * 864e5).toISOString()).limit(200);
      return (data ?? []) as Array<{ modality: string | null }>;
    },
    conditioning: () => conditioningForCoach(supa, userId, { refresh: opts.refresh }),
  };
}

/**
 * The same reads, answered from the member record: the profile row and the
 * Engine section. No member table is read here. `curves` are the catalog's
 * reference curves; `onAssessmentDue` is called when the stored assessment is
 * missing or out of date (the chat starts the background rewrite with it).
 */
export function recordReads(
  profile: ProfileRow | null,
  engine: EngineDetailRows,
  programVersion: string,
  curves: PdCurves,
  onAssessmentDue: () => void = () => {},
): EngineMemberReads {
  const overrides = (engine.dayOverrides as Row[]).filter((o) => o.program_version === programVersion);
  const pick = <T,>(row: Row, cols: string[]) => Object.fromEntries(cols.map((c) => [c, row[c] ?? null])) as T;
  return {
    scopedOverride(seq) {
      const o = overrides.find((r) => r.sequence_position === seq);
      return Promise.resolve(o ? pick<{ engine_workout_id: string | null; reason: string | null }>(o, ["engine_workout_id", "reason"]) : null);
    },
    overridesAt(positions) {
      const want = new Set(positions);
      return Promise.resolve(overrides.filter((o) => want.has(o.sequence_position as number))
        .map((o) => pick<{ sequence_position: number; engine_workout_id: string | null }>(o, ["sequence_position", "engine_workout_id"])));
    },
    recentSessions() {
      return Promise.resolve((engine.sessions as Row[]).filter((s) => s.program_version === programVersion).slice(0, 14)
        .map((s) => pick<RecentSession>(s, ["date", "day_type", "program_day_number", "performance_ratio", "perceived_exertion", "average_heart_rate"])));
    },
    currentTrials() {
      return Promise.resolve((engine.timeTrials as Row[]).filter((t) => t.is_current === true)
        .map((t) => pick<CurrentTrial>(t, ["modality", "total_output", "calculated_rpm", "units", "date"])));
    },
    lastSelected() {
      const p = (engine.preferences as Row[]).find((r) => r.modality === "last_selected");
      return Promise.resolve(p ? pick<{ primary_unit: string | null; secondary_unit: string | null }>(p, ["primary_unit", "secondary_unit"]) : null);
    },
    modalities90() {
      const since = Date.now() - 90 * 864e5;
      return Promise.resolve((engine.sessions as Row[]).filter((s) => Date.parse(String(s.created_at)) >= since).slice(0, 200)
        .map((s) => ({ modality: (s.modality ?? null) as string | null })));
    },
    conditioning() {
      const latestTrialAt = (engine.timeTrials as Row[]).map((t) => t.created_at as string | null).filter((v): v is string => !!v)
        .sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
      const now = basisFromRows((profile ?? {}) as { engine_program_version?: string | null; engine_goal?: string | null; engine_reset_at?: unknown }, engine.sessions.length, latestTrialAt);
      const { text, due } = storedAssessmentFromRows((engine.assessments[0] ?? null) as { assessment?: unknown; basis?: unknown } | null, now);
      const signals = conditioningStateFromRows({
        metrics: engine.pacing as unknown as ConditioningRows["metrics"],
        // The record holds time trials newest first; the signals read them oldest first.
        timeTrials: [...(engine.timeTrials as unknown as ConditioningRows["timeTrials"])].reverse(),
        sessions: engine.sessions as unknown as ConditioningRows["sessions"],
        profile: profile as ConditioningRows["profile"],
        curves,
      }, { underAssessment: !!text });
      if (due && signals) onAssessmentDue();
      if (!signals) return Promise.resolve("");
      return Promise.resolve(text ? `\n\n${text}${signals}` : signals);
    },
  };
}

/** recordReads for the chat: reads the reference curves (catalog) and starts
 *  the background assessment rewrite when it is due. */
export async function recordReadsForChat(supa: SupabaseClient, userId: string, profile: ProfileRow | null, engine: EngineDetailRows, programVersion: string, opts: { refresh?: boolean } = {}): Promise<EngineMemberReads> {
  const curves = await loadCurves(supa).catch(() => ({} as PdCurves));
  return recordReads(profile, engine, programVersion, curves, () => { if (opts.refresh !== false) refreshAssessmentInBackground(supa, userId); });
}

/**
 * Build a rich Engine-coaching context block: today's day type + coaching
 * intent, program location, recent 14-day history, upcoming 3 days, and
 * current time trial baselines. Used when a chat request comes from the
 * Engine review page scoped to a specific day.
 *
 * Returns an empty string if any required record is missing (gracefully
 * degrades to normal chat rather than erroring out).
 */
export async function buildEngineCoachingContext(
  // Read only for the Engine catalog (programs, days, day types): the same
  // for every member. Everything about THIS member comes through `reads`.
  supa: SupabaseClient,
  reads: EngineMemberReads,
  programVersion: string,
  // The scoped SEQUENCE position (1..N in program order) — the athlete-facing
  // day number, unique per program by construction. Repeat programs
  // (vo2max/hyrox schedule the same catalog day at up to 7 positions) are
  // unambiguous in this space; the catalog day is resolved from the mapping
  // row purely as a content reference.
  scopedSeq: number,
  selectedModality: string | null,
  selectedUnits: string | null,
  // The app's average target pace for today, across all work. NOT what the
  // screen shows part by part: see screenTargets.
  targetPace: number | null,
  // The athlete's IANA timezone (profiles.timezone, browser-synced on app
  // load). Anchors every "today"/"yesterday" label in this context — the
  // server clock is UTC and early-morning athletes are often a calendar day
  // ahead of it (Sep '26: "your last session was yesterday (Friday)" told to
  // a 4 AM athlete on a Tuesday).
  userTz: string,
  // The athlete's engine_current_day pointer — ALSO a sequence position. The
  // scoped day is merely the page the athlete has OPEN — browsing other days
  // is a normal feature (July '26: an athlete correctly on Day 3 viewed Day 4,
  // and the coach — knowing only the viewed day — told him "the app has you on
  // Day 4" and invented history to back it up). When these differ, the coach
  // must say viewing vs. on, never assert the viewed day as their position.
  athleteCurrentDay: number | null,
  // The day page's "Workout Details" rows, as the athlete sees them. The
  // coach quotes these. Empty when an older copy of the app did not send them.
  screenTargets: string[] = [],
): Promise<string> {
  // Mapping row for the scoped sequence position (unique per program).
  const { data: mapping } = await supa
    .from("engine_program_mapping")
    .select("engine_workout_day_number, program_sequence_order, month, week_number")
    .eq("engine_program_id", programVersion)
    .eq("program_sequence_order", scopedSeq)
    .maybeSingle();
  if (!mapping) return "";

  // Sequencer override for the scoped day. The training-day page renders
  // override-first with catalogue fallback (engineService.loadDayOverride) —
  // the chat MUST resolve the same way, or on sequenced days the coach
  // describes a workout that is not on the athlete's screen (the original
  // "day 2 is different from what the AI prescribes" complaint).
  // A day retired by an Engine reset is history, never served (2026-11-21).
  const scopedOverride = await reads.scopedOverride(scopedSeq);
  const overrideWorkoutId = scopedOverride?.engine_workout_id ?? null;

  const WORKOUT_COLS =
    "day_type, phase, block_count, set_rest_seconds, base_intensity_percent, block_1_params, block_2_params, block_3_params, block_4_params";

  // Fetch the effective workout (override row by id, else catalog day),
  // program metadata, recent sessions, upcoming mapping rows, and time trial
  // baselines in parallel.
  const [
    { data: workout },
    { data: programInfo },
    { data: recentSessions },
    { data: upcomingMappings },
    { data: timeTrials },
  ] = await Promise.all([
    // The 720-day catalog is program_type='main_5day' (every variant maps into it —
    // same filter the client uses). Without it, AI-sequencer rows (program_type
    // 'gen:<uuid>') sharing this day_number make maybeSingle() error → null → the
    // whole context silently comes back empty. Override rows are fetched by id —
    // they ARE those 'gen:' rows.
    overrideWorkoutId
      ? supa
        .from("engine_workouts")
        .select(WORKOUT_COLS)
        .eq("id", overrideWorkoutId)
        .maybeSingle()
      : supa
        .from("engine_workouts")
        .select(WORKOUT_COLS)
        .eq("program_type", "main_5day")
        .eq("day_number", mapping.engine_workout_day_number)
        .maybeSingle(),
    supa
      .from("engine_programs")
      .select("name, total_days, total_months")
      .eq("id", programVersion)
      .maybeSingle(),
    reads.recentSessions().then((data) => ({ data })),
    supa
      .from("engine_program_mapping")
      .select("program_sequence_order, engine_workout_day_number, month")
      .eq("engine_program_id", programVersion)
      .gt("program_sequence_order", scopedSeq)
      .order("program_sequence_order", { ascending: true })
      .limit(3),
    reads.currentTrials().then((data) => ({ data })),
  ]);

  if (!workout) return "";

  // Day type + coaching intent for today's session
  const { data: dayTypeRow } = workout.day_type
    ? await supa
        .from("engine_day_types")
        .select("name, coaching_intent")
        .eq("id", workout.day_type)
        .maybeSingle()
    : { data: null };

  // Resolve day-type names for upcoming days. Effective type per position =
  // override ?? catalog — the same rule the day page renders by, so the coach
  // previews the days the athlete will actually see.
  let upcomingBlock = "";
  if (upcomingMappings && upcomingMappings.length > 0) {
    const upcomingDayNumbers = upcomingMappings.map((m) => m.engine_workout_day_number);
    const upcomingPositions = upcomingMappings.map((m) => m.program_sequence_order);
    const [{ data: upcomingWorkouts }, { data: upcomingOvs }] = await Promise.all([
      supa
        .from("engine_workouts")
        .select("day_number, day_type")
        .eq("program_type", "main_5day")
        .in("day_number", upcomingDayNumbers),
      reads.overridesAt(upcomingPositions).then((data) => ({ data })),
    ]);

    // Override rows' day types (their content lives in engine_workouts by id).
    const ovIds = (upcomingOvs || []).map((o) => o.engine_workout_id as string).filter(Boolean);
    const { data: ovWorkouts } = ovIds.length > 0
      ? await supa.from("engine_workouts").select("id, day_type").in("id", ovIds)
      : { data: [] as { id: string; day_type: string }[] };
    const ovTypeById = new Map((ovWorkouts || []).map((w) => [w.id, w.day_type]));
    const ovTypeByPos = new Map<number, string>();
    for (const o of upcomingOvs || []) {
      const t = ovTypeById.get(o.engine_workout_id as string);
      if (t) ovTypeByPos.set(o.sequence_position as number, t);
    }

    const dayTypeIds = Array.from(
      new Set([
        ...(upcomingWorkouts || []).map((w: { day_type: string }) => w.day_type),
        ...ovTypeByPos.values(),
      ].filter(Boolean)),
    );
    const { data: dayTypeRows } = dayTypeIds.length > 0
      ? await supa.from("engine_day_types").select("id, name").in("id", dayTypeIds)
      : { data: [] as { id: string; name: string }[] };

    const nameById = new Map((dayTypeRows || []).map((d) => [d.id, d.name]));
    const typeByDayNum = new Map(
      (upcomingWorkouts || []).map((w: { day_number: number; day_type: string }) => [w.day_number, w.day_type]),
    );

    const lines = upcomingMappings.map((m) => {
      const effType = ovTypeByPos.get(m.program_sequence_order) ??
        typeByDayNum.get(m.engine_workout_day_number) ?? "";
      const typeName = (nameById.get(effType) as string | undefined) ?? "unknown";
      const sequenced = ovTypeByPos.has(m.program_sequence_order) ? " (AI-sequenced)" : "";
      return `- Day ${m.program_sequence_order} (Month ${m.month}): ${typeName}${sequenced}`;
    });
    upcomingBlock = "\nUPCOMING DAYS:\n" + lines.join("\n");
  }

  // Assemble
  const parts: string[] = ["\n\nENGINE PROGRAM CONTEXT:"];
  parts.push(`Program: ${programInfo?.name ?? "Year of the Engine"}`);
  parts.push(`Total: ${programInfo?.total_days ?? 720} days across ${programInfo?.total_months ?? 36} months`);
  parts.push(`Scoped day: Day ${scopedSeq} (Month ${mapping.month}, Week ${mapping.week_number ?? "?"}) — the training-day page this conversation is attached to.`);
  if (athleteCurrentDay != null && athleteCurrentDay !== scopedSeq) {
    // Pointer and scope are both sequence positions — compare and label
    // directly in the athlete-facing space.
    const direction = athleteCurrentDay > scopedSeq ? " behind" : " ahead of";
    parts.push(
      `ATHLETE'S ACTUAL POSITION: Day ${athleteCurrentDay} — NOT this page. The athlete is browsing a day${direction} where they are in the program (a normal app feature). ` +
        `If day position comes up, state plainly: they are ON Day ${athleteCurrentDay} and currently VIEWING Day ${scopedSeq}. ` +
        `NEVER assert this viewed day as the athlete's position, and never invent an explanation for the difference.`,
    );
  } else if (athleteCurrentDay != null) {
    parts.push(`This is the athlete's current day (their program position and this page agree).`);
  }

  parts.push("\nTODAY'S SESSION:");
  if (overrideWorkoutId) {
    const reason = typeof scopedOverride?.reason === "string" && scopedOverride.reason.trim() !== ""
      ? scopedOverride.reason.trim()
      : null;
    parts.push(
      `This session was PERSONALIZED by the AI sequencer — it replaces the original catalogue day, and it is what the athlete's training-day page shows. Coach THIS session; never reference or reconstruct the replaced catalogue workout.${reason ? ` Why the sequencer chose it: ${reason}` : ""}`,
    );
  }
  if (dayTypeRow?.name) parts.push(`Day type: ${dayTypeRow.name}`);
  if (dayTypeRow?.coaching_intent) parts.push("", dayTypeRow.coaching_intent);

  // Session structure from the catalog block params, so "how should I pace
  // this?" is grounded in what the session actually looks like.
  const blockParams = [workout.block_1_params, workout.block_2_params, workout.block_3_params, workout.block_4_params]
    .slice(0, workout.block_count ?? 4)
    .filter((bp): bp is Record<string, unknown> => bp != null);
  if (blockParams.length > 0) {
    parts.push(`\nSESSION STRUCTURE (${blockParams.length} block${blockParams.length > 1 ? "s" : ""}${workout.base_intensity_percent != null ? `, base intensity ${workout.base_intensity_percent}%` : ""}${workout.set_rest_seconds != null ? `, ${workout.set_rest_seconds}s between blocks` : ""}):`);
    blockParams.forEach((bp, i) => parts.push(`Block ${i + 1}: ${JSON.stringify(bp)}`));
  }

  if (selectedModality) {
    const modLabel = selectedModality.replace(/_/g, " ");
    parts.push(
      `\nSELECTED EQUIPMENT FOR TODAY: ${modLabel}${selectedUnits ? ` (measured in ${selectedUnits})` : ""}. ` +
        `Tailor pacing and warm-up advice to THIS equipment — do not hedge across modalities.`,
    );
  }

  // The screen's own rows when the page sent them; else the average, said to
  // be an average. See engine-screen-targets.ts (2026-11-26).
  const targetsBlock = screenTargetsBlock(screenTargets, targetPace, selectedUnits);
  if (targetsBlock) {
    parts.push(targetsBlock);
  } else if (selectedModality) {
    parts.push(
      `\nNo computed target pace is available for this exchange. If asked about pacing, reason from this modality's time-trial baseline scaled DOWN to today's intended intensity (never prescribe baseline pace for sub-maximal work), and tell the athlete the app shows their exact personalized target on the training day screen. EXCEPTION: if CURRENT TIME TRIAL BASELINES lists no baseline for this modality, there is NO personal target yet — say that first, and tell them to do the 10-minute time trial on this machine (Day 1, or re-do a time-trial day from the dashboard) or to pace today by feel at the day's intended effort. Never point an athlete to a target that is not there.`,
    );
  }

  // Date labels are computed in the ATHLETE'S timezone — the model uses the
  // [TODAY]/[YESTERDAY] markers verbatim and never does its own date math.
  const anchor = localDateAnchor(userTz);
  if (recentSessions && recentSessions.length > 0) {
    parts.push(
      `\nRECENT TRAINING (last ${recentSessions.length} sessions, most recent first — ` +
        `the athlete's local date today is ${anchor.todayLine}; sessions are marked [TODAY]/[YESTERDAY] relative to it):`,
    );
    for (const s of recentSessions) {
      const bits: string[] = [`${formatDate(s.date)} (${s.date})${relativeDayMarker(s.date, anchor)}`];
      if (s.day_type) bits.push((s.day_type as string).replace(/_/g, " "));
      if (s.program_day_number != null) bits.push(`Day ${s.program_day_number}`);
      if (s.performance_ratio != null) bits.push(`pace ratio ${Number(s.performance_ratio).toFixed(2)}`);
      if (s.perceived_exertion != null) bits.push(`RPE ${s.perceived_exertion}`);
      if (s.average_heart_rate != null) bits.push(`HR ${s.average_heart_rate}`);
      parts.push(`- ${bits.join(" | ")}`);
    }
  } else {
    parts.push(
      `\nRECENT TRAINING: no completed sessions in this program yet (the athlete's local date today is ${anchor.todayLine}).`,
    );
  }

  if (upcomingBlock) parts.push(upcomingBlock);

  if (timeTrials && timeTrials.length > 0) {
    parts.push("\nCURRENT TIME TRIAL BASELINES:");
    for (const tt of timeTrials) {
      const bits: string[] = [tt.modality as string];
      if (tt.total_output != null) bits.push(`${tt.total_output} ${tt.units ?? ""}`.trim());
      if (tt.calculated_rpm != null) bits.push(`rpm ${Number(tt.calculated_rpm).toFixed(2)}`);
      if (tt.date) bits.push(`(set ${tt.date})`);
      parts.push(`- ${bits.join(" — ")}`);
    }
  }

  parts.push(
    "\nYou are coaching this athlete through today's Engine session. Ground advice in today's day type and coaching intent, the recent training patterns, and the time trial baselines when relevant.",
  );

  // Aggregated conditioning state (energy-system mastery roll-up). No-ops to ""
  // when the athlete has no Engine performance metrics yet.
  try {
    const conditioning = await reads.conditioning();
    if (conditioning) parts.push(conditioning);
  } catch (err) {
    console.error("[chat] buildConditioningState failed:", err);
  }

  return parts.join("\n");
}

/**
 * Compact USER-LEVEL Engine card for non-day-scoped chat (general chat and
 * the workout-scoped day coach).
 *
 * July '26 context audit: when day scoping shipped, the per-user Engine
 * injection was removed entirely — but 43% of chat questions are Engine
 * questions and most arrive through the general tab, so Engine athletes were
 * getting "incomplete" answers: the model saw raw session lines in the
 * 14-day history with none of the interpretive layer (position, baselines,
 * rolling ratios, conditioning state) the day-scoped dossier carries.
 *
 * This card restores the user-level half of that dossier. Day-specific
 * pieces (today's session structure, the computed target pace) deliberately
 * stay on the training-day page, where they mean something — the card's
 * closing instruction tells the model to route "exact today numbers" there.
 *
 * Non-Engine users: the caller's gate means this never runs for them —
 * their prompts are byte-for-byte unchanged.
 */
export async function buildEngineAthleteCard(
  // Catalog reads only; the member comes through `reads`.
  supa: SupabaseClient,
  reads: EngineMemberReads,
  programVersion: string,
  currentDay: number | null,
  engineGoal: string | null = null,
): Promise<string> {
  const [{ data: mapping }, { data: timeTrials }, { data: pref }, { data: recentModalities }, { data: programRow }] = await Promise.all([
    // engine_current_day is a SEQUENCE position (post sequence-identity) —
    // unique per program. Fetch the current row PLUS the upcoming window so
    // the card can also answer "when is my next time trial?" (a repeatedly
    // asked question) without another query.
    currentDay
      ? supa
          .from("engine_program_mapping")
          .select("engine_workout_day_number, program_sequence_order, month, week_number")
          .eq("engine_program_id", programVersion)
          .gte("program_sequence_order", currentDay)
          .order("program_sequence_order", { ascending: true })
          .limit(45)
          .then((r) => ({ data: r.data ?? null }))
      : Promise.resolve({ data: null }),
    reads.currentTrials().then((data) => ({ data })),
    reads.lastSelected().then((data) => ({ data })),
    // Machine distribution for multi-machine athletes (last ~90 days of
    // completed sessions; counted in code — PostgREST has no GROUP BY).
    reads.modalities90().then((data) => ({ data })),
    // The SELECTED catalog program's display name. Without it the card's
    // header named only the product ("Year of the Engine subscriber"), so the
    // coach told specialty-track athletes they were "on Year of the Engine"
    // when they had selected e.g. the VO2 Max program (mrsashleydrake,
    // 2026-10-25). The day-scoped dossier already resolves this; general chat
    // must too.
    supa
      .from("engine_programs")
      .select("name")
      .eq("id", programVersion)
      .maybeSingle(),
  ]);

  // Resolve day types for the upcoming window in one query: the current
  // day's type for the Position line, and the first upcoming time_trial for
  // the "next test" line athletes keep asking about.
  const upcoming = (mapping ?? []) as Array<{ engine_workout_day_number: number; program_sequence_order: number; month: number; week_number: number | null }>;
  const currentRow = upcoming.find((m) => m.program_sequence_order === currentDay) ?? null;
  let nextDayType = "";
  let nextTTSeq: number | null = null;
  if (upcoming.length > 0) {
    const catalogDays = [...new Set(upcoming.map((m) => m.engine_workout_day_number))];
    // Effective type per position = sequencer override ?? catalog — the day
    // page's rule. Without this, the card names the wrong type for a sequenced
    // current day and can mis-locate the next time trial across the window.
    const [{ data: ws }, { data: ovs }] = await Promise.all([
      supa
        .from("engine_workouts")
        .select("day_number, day_type")
        .eq("program_type", "main_5day")
        .in("day_number", catalogDays),
      reads.overridesAt(upcoming.map((m) => m.program_sequence_order)).then((data) => ({ data })),
    ]);
    const typeByDay = new Map((ws ?? []).map((w) => [w.day_number as number, w.day_type as string]));
    const ovIds = (ovs ?? []).map((o) => o.engine_workout_id as string).filter(Boolean);
    const { data: ovWs } = ovIds.length > 0
      ? await supa.from("engine_workouts").select("id, day_type").in("id", ovIds)
      : { data: [] as { id: string; day_type: string }[] };
    const ovTypeById = new Map((ovWs ?? []).map((w) => [w.id as string, w.day_type as string]));
    const ovTypeByPos = new Map<number, string>();
    for (const o of ovs ?? []) {
      const t = ovTypeById.get(o.engine_workout_id as string);
      if (t) ovTypeByPos.set(o.sequence_position as number, t);
    }
    const effType = (m: { program_sequence_order: number; engine_workout_day_number: number }): string | undefined =>
      ovTypeByPos.get(m.program_sequence_order) ??
        (typeByDay.get(m.engine_workout_day_number) as string | undefined);
    const currentType = currentRow ? effType(currentRow) : null;
    if (currentType) {
      const { data: dt } = await supa
        .from("engine_day_types")
        .select("name")
        .eq("id", currentType)
        .maybeSingle();
      nextDayType = dt?.name ?? currentType.replace(/_/g, " ");
    }
    const tt = upcoming.find((m) => effType(m) === "time_trial");
    if (tt) nextTTSeq = tt.program_sequence_order;
  }

  const programName = (programRow?.name as string | undefined) ?? "Year of the Engine";
  const parts: string[] = [
    `\n\nENGINE ATHLETE CONTEXT (Engine subscriber — selected program: ${programName}):`,
  ];
  if (programName !== "Year of the Engine") {
    parts.push(
      `"Year of the Engine" is the PRODUCT they subscribe to; "${programName}" is the catalog program they selected inside it. When they ask which program they're on, the answer is "${programName}" — never tell them they're "on Year of the Engine".`,
    );
  }
  if (engineGoal) {
    parts.push(`Stated goal: "${engineGoal}" — connect your coaching to what they're chasing where it's relevant.`);
  }
  if (currentDay) {
    // Athlete-facing label is the sequence number; the catalog number is
    // internal plumbing the athlete never sees.
    parts.push(
      `Position: next session is Day ${currentDay}${currentRow ? ` (Month ${currentRow.month}, Week ${currentRow.week_number ?? "?"})` : ""}${nextDayType ? ` — ${nextDayType}` : ""}.`,
    );
    if (nextTTSeq != null) {
      const away = nextTTSeq - currentDay;
      parts.push(
        `Next scheduled time trial: Day ${nextTTSeq}${away > 0 ? ` (${away} training day${away === 1 ? "" : "s"} from their current day)` : " (their current day)"}. ` +
          `They can also re-do a past time trial anytime from the dashboard to re-baseline sooner.`,
      );
    }
  }
  // Equipment: usage distribution when they train on several machines, a
  // single anchor when they don't. Either way, a named machine in the
  // question always wins.
  const modalityCounts = new Map<string, number>();
  for (const s of recentModalities ?? []) {
    if (s.modality) modalityCounts.set(s.modality, (modalityCounts.get(s.modality) ?? 0) + 1);
  }
  const usualModality = pref?.secondary_unit ? String(pref.secondary_unit).replace(/_/g, " ") : null;
  if (modalityCounts.size > 1) {
    const dist = [...modalityCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([m, n]) => `${m.replace(/_/g, " ")} (${n} session${n === 1 ? "" : "s"})`)
      .join(", ");
    parts.push(
      `Equipment (last 90 days): ${dist}.${usualModality ? ` Most recent selection: ${usualModality}.` : ""} ` +
        `For equipment-specific answers, use the machine the athlete names; if they don't name one, prefer the most recent selection and say which machine you're assuming.`,
    );
  } else if (usualModality) {
    parts.push(
      `Usual equipment: ${usualModality}${pref?.primary_unit ? ` (measured in ${pref.primary_unit})` : ""}. Anchor equipment-specific answers to THIS machine unless the athlete names a different one.`,
    );
  }
  if (timeTrials && timeTrials.length > 0) {
    parts.push("Current time-trial baselines:");
    for (const tt of timeTrials) {
      const bits: string[] = [(tt.modality as string).replace(/_/g, " ")];
      if (tt.total_output != null) bits.push(`${tt.total_output} ${tt.units ?? ""}`.trim());
      if (tt.calculated_rpm != null) bits.push(`rpm ${Number(tt.calculated_rpm).toFixed(2)}`);
      if (tt.date) bits.push(`(set ${tt.date})`);
      parts.push(`- ${bits.join(" — ")}`);
    }
  }
  try {
    const conditioning = await reads.conditioning();
    if (conditioning) parts.push(conditioning);
  } catch (err) {
    console.error("[chat] buildConditioningState (athlete card) failed:", err);
  }
  parts.push(
    "Use this to ground Engine questions — trends, readiness, baselines, summaries and insights on recent sessions. Exact pacing targets for a specific training day are computed on that day's screen; for \"what's my target today\" questions, give your best read from the baselines and trends, and point the athlete to the training day page for the precise number.",
  );
  return parts.join("\n");
}
