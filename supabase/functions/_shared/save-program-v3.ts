/**
 * save-program-v3.ts
 *
 * Shared persistence for a v3 structured program (WriterOutput) — the single
 * write path for BOTH doors into v3 program storage:
 *   - generate-program-v3 (the AI writer)
 *   - preprocess-program  (freelance ingestion of a pasted/uploaded program)
 *
 * Writes programs → program_workouts → program_blocks_v2 →
 * program_movements_v2, with delete-the-program rollback on any failure.
 */

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import type { WriterOutput } from "./v2-output-schema.ts";
import { composeBlockScheme } from "./compose-block-scheme.ts";
import { storedCountsToward } from "./counts-toward.ts";
import type { SkeletonOutput } from "./v3-output-schema.ts";
import { rollBackFailedWeekSave } from "./week-save-rollback.ts";
import { pullHiddenBlockTypes } from "./member-record.ts";

interface InsertedWorkout {
  id: string;
  week_num: number;
  day_num: number;
}

/**
 * Round a prescribed weight to plate math so the writer's odd numbers
 * (e.g. 208lb or 67.3kg) snap to a liftable bar. lbs → nearest 5,
 * kg → nearest 2.5. Null and non-positive weights pass through unchanged
 * (bodyweight / distance-only / time-only movements).
 */
export function roundToPlateMath(w: number | null, unit: string | null): number | null {
  if (w == null) return null;
  if (!Number.isFinite(w) || w <= 0) return w;
  const step = unit === 'kg' ? 2.5 : 5;
  return Math.round(w / step) * step;
}

/**
 * The weight to store for a movement (2026-11-24).
 *
 * Plate rounding is for BARBELLS. It was applied to every weight, so a 24 kg
 * kettlebell was stored as 25 kg, a 9 kg wall ball as 10 kg and a 32 kg carry
 * as 32.5 kg — sizes no gym has. The writer now says whether a weight goes on
 * a barbell (`on_barbell`): a fixed implement or machine keeps the weight it
 * was given, exactly. When the writer did not say (a block from before this
 * field, or an omission), the old rounding applies, so nothing gets worse.
 */
export function weightToStore(w: number | null, unit: string | null, onBarbell: boolean | null | undefined): number | null {
  return onBarbell === false ? w : roundToPlateMath(w, unit);
}

/**
 * Reconcile `reps` with `rep_scheme` at save time. The writer emits the
 * per-iteration breakdown as an array; code does the addition so the scalar
 * `reps` is always accurate (no LLM arithmetic).
 *
 * Returns the [reps, rep_scheme] pair to persist:
 *   - rep_scheme present + valid → reps = sum(rep_scheme), rep_scheme persisted
 *   - rep_scheme missing → reps and rep_scheme pass through unchanged
 *   - rep_scheme empty or malformed → drop it, keep the original reps
 */
function reconcileReps(
  reps: number | null | undefined,
  repScheme: number[] | null | undefined,
  sets?: number | null,
): { reps: number | null; rep_scheme: number[] | null } {
  if (!Array.isArray(repScheme) || repScheme.length === 0) {
    return { reps: reps ?? null, rep_scheme: null };
  }
  const cleaned = repScheme.filter((n) => Number.isFinite(n) && n > 0 && n <= 1000);
  if (cleaned.length === 0) {
    return { reps: reps ?? null, rep_scheme: null };
  }
  // A one-element scheme next to a real set count ([3] with sets=4) is the
  // degenerate shape that under-logged Rx (2,059 rows found 2026-10-01):
  // collapse it to plain reps. A lone element WITHOUT sets stays as-is —
  // metcon convention uses [10] for one AMRAP round, [100] for single-pass.
  if (cleaned.length === 1 && typeof sets === 'number' && sets > 1) {
    return { reps: cleaned[0], rep_scheme: null };
  }
  const sum = cleaned.reduce((a, b) => a + b, 0);
  return { reps: sum, rep_scheme: cleaned };
}

/** cal_scheme/distance_scheme mirror of reconcileReps: scheme present →
 *  total = sum(scheme), deterministic, no LLM arithmetic. */
function reconcileScheme(
  total: number | null | undefined,
  scheme: number[] | null | undefined,
  maxItem: number,
): { total: number | null; scheme: number[] | null } {
  if (!Array.isArray(scheme) || scheme.length === 0) {
    return { total: total ?? null, scheme: null };
  }
  const cleaned = scheme.filter((n) => Number.isFinite(n) && n > 0 && n <= maxItem);
  if (cleaned.length === 0) return { total: total ?? null, scheme: null };
  return { total: cleaned.reduce((a, b) => a + b, 0), scheme: cleaned };
}

/**
 * Build a per-block intent object from the skeleton day's metadata.
 * Each block type carries the slice of skeleton reasoning that shaped it.
 * Returns null when there is no skeleton (e.g. an ingested program).
 */
function buildBlockIntent(
  daySkel:
    | {
      day_intent: string;
      primary_lift?: string;
      strength_scheme?: string;
      metcon_focus?: string;
      skill_focus?: string;
      skill_names?: string[];
      accessory_focus?: string;
      block_intents?: Array<{
        block_type: string;
        focus: string;
        purpose: string;
        source_priority_rank?: number;
      }>;
      block_minutes?: Array<{ block_type: string; minutes: number }>;
    }
    | undefined,
  blockType: string,
): Record<string, unknown> | null {
  if (!daySkel) return null;
  const base: Record<string, unknown> = { day_intent: daySkel.day_intent };
  // Session-budget observe phase: persist the skeleton's time allocation for
  // this block so planned-vs-actual is queryable per stored program.
  const tm = daySkel.block_minutes?.find((b) => b.block_type === blockType);
  if (tm) base.target_minutes = tm.minutes;
  // Movement-level focus the fill reads (the lift / skill / metcon descriptor).
  if (blockType === "strength") {
    if (daySkel.primary_lift) base.focus = daySkel.primary_lift;
    if (daySkel.strength_scheme) base.scheme = daySkel.strength_scheme;
  } else if (blockType === "metcon") {
    if (daySkel.metcon_focus) base.focus = daySkel.metcon_focus;
  } else if (blockType === "skills") {
    if (daySkel.skill_focus) base.focus = daySkel.skill_focus;
    // The skills the block trains, as named by the planner: kept on the block
    // so a progression drill sits in a block tagged with its skill.
    if (Array.isArray(daySkel.skill_names) && daySkel.skill_names.length) base.skills = daySkel.skill_names;
  } else if (blockType === "accessory") {
    // What the accessory block supports, as named by the planner.
    if (daySkel.accessory_focus) base.focus = daySkel.accessory_focus;
  }
  // DECLARED coaching intent (Step 3): the FocusArea + purpose this block serves.
  // Distinct from `focus` above (a movement descriptor) — coaching_focus is the
  // typed axis, for explainability + traceability.
  const declared = daySkel.block_intents?.find((bi) => bi.block_type === blockType);
  if (declared) {
    base.coaching_focus = declared.focus;
    base.purpose = declared.purpose;
    if (declared.source_priority_rank != null) base.source_priority_rank = declared.source_priority_rank;
  }
  return base;
}

export interface SaveProgramV3Opts {
  /** programs.name — "AI Programmer (v3)" for generation, the user's title for ingestion. */
  name: string;
  /** Skeleton metadata for block_intent. Null/omitted for an ingested program. */
  skeleton?: SkeletonOutput | null;
  /** "external" marks an ingested (freelance) program; omitted for generation. */
  source?: string;
  gymName?: string | null;
  isOngoing?: boolean;
  committed?: boolean;
  /** APPEND MODE: when set, do NOT insert a new programs row — append this
   *  cycle's workouts/blocks/movements to the existing program and bump
   *  generated_months. Used by v3 monthly continuation. */
  programId?: string;
  /** Which cycle this output is (1 = first cycle). Drives program_workouts.
   *  month_number + a month-offset sort_order so multiple cycles coexist in one
   *  program and render under their own "Month N" section. Defaults to 1. */
  monthNumber?: number;
  /** WEEKLY MODE (2026-11-13): `output` holds only the written week(s); every
   *  skeleton week not in `output` is saved as an OUTLINE (program_workouts
   *  status='outline', no blocks) so the page can show the shape, and the
   *  skeleton + composed metcons are kept in program_month_skeletons so the
   *  weekly cron can fill the later weeks. Sets programs.weekly_mode. */
  weekly?: {
    composedMetcons?: unknown[] | null;
    /** A WEEK JOB (PR 4): `output` holds ONE later week. Its outline rows are
     *  replaced by written rows; generated_months is not bumped; no outline
     *  rows are created for weeks already present; the store's written_weeks
     *  and composed_metcons are updated; outline rows for weeks AFTER this
     *  one are refreshed from `skeleton` (a re-plan may have changed them). */
    weekAppend?: boolean;
    /** The skeleton to store (a re-plan replaces the stored one). */
    skeletonToStore?: SkeletonOutput | null;
    /** What the skeleton was built from (days, goal, session length); the
     *  week job compares the live profile against it. Stored on every save,
     *  so a re-plan records the values it re-planned to. */
    builtFrom?: Record<string, unknown> | null;
  };
}

/**
 * Persist a WriterOutput as a v3 program. Returns the new program id.
 * On any failure the program row is deleted (children cascade) and the
 * error is re-thrown.
 */
export async function saveProgramV3(
  supa: SupabaseClient,
  userId: string,
  output: WriterOutput,
  opts: SaveProgramV3Opts,
): Promise<string> {
  const monthNumber = opts.monthNumber ?? 1;
  const appendMode = !!opts.programId;

  // 1. programs row — insert a new one (first cycle) or reuse the existing
  //    program (append/continuation mode).
  let programId: string;
  if (appendMode) {
    programId = opts.programId!;
  } else {
    const programRow: Record<string, unknown> = {
      user_id: userId,
      name: opts.name,
      program_version: "v3",
      month_plan: output.month_plan ?? null,
      // AI-generated programs must be source='generated' so the programs list
      // renders month expansion AND the auto-continuation paths (stripe-webhook
      // + monthly-generation-cron both filter .eq("source","generated")) can
      // find this program to drip the next month. Freelance ingestion overrides
      // to 'external' below.
      source: "generated",
    };
    if (opts.source === "external") {
      programRow.source = "external";
      if (opts.gymName) programRow.gym_name = opts.gymName;
      programRow.is_ongoing = opts.isOngoing === true;
      programRow.committed = opts.committed === true;
    }
    const { data: program, error: progErr } = await supa
      .from("programs")
      .insert(programRow)
      .select("id")
      .single();
    if (progErr || !program) {
      throw new Error(`[save-v3] programs insert failed: ${progErr?.message ?? "unknown"}`);
    }
    programId = program.id as string;
  }

  // What a week job has done so far, so a failure can undo exactly that and
  // nothing else (see week-save-rollback.ts).
  let insertedWorkoutIds: string[] = [];
  let clearedOutlineFromWeek: number | null = null;

  try {
    // 2. program_workouts — one row per day.
    const workoutInserts: Array<Record<string, unknown>> = [];
    for (const week of output.weeks) {
      for (const day of week.days) {
        workoutInserts.push({
          program_id: programId,
          week_num: week.week_num,
          day_num: day.day_num,
          month_number: monthNumber,
          workout_text: null,
          // Explicit, not left to the column default: the outline rows below
          // carry `status`, and a PostgREST bulk insert of mixed shapes sends
          // null for the keys a row lacks — which the NOT NULL constraint
          // rejected on the first weekly build (2026-11-13).
          status: "written",
          // Month-offset so cycles sort sequentially (month 2 after month 1)
          // within the program; ProgramDetailPage orders by sort_order and
          // groups by month_number. Month 1 → (0)+..., matching prior rows.
          sort_order: (monthNumber - 1) * 100 + (week.week_num - 1) * 10 + day.day_num,
        });
      }
    }
    // Weekly mode: the skeleton's remaining weeks become outline rows. A week
    // job first clears this week's outline rows (replaced by written ones) and
    // every LATER week's outline rows (a re-plan may have reshaped them), then
    // re-creates the later ones from the skeleton it is storing.
    const writtenWeeks = new Set(output.weeks.map((w) => w.week_num));
    const outlineInserts: Array<Record<string, unknown>> = [];
    const outlineSkeleton = opts.weekly?.weekAppend ? (opts.weekly.skeletonToStore ?? opts.skeleton) : opts.skeleton;
    if (opts.weekly?.weekAppend) {
      const minWeek = Math.min(...output.weeks.map((w) => w.week_num));
      // A WEEK WITH A LOGGED SESSION IS NEVER REPLACED (2026-11-23). The
      // replace below deletes the week's written rows; a workout log points
      // at those rows by id (no foreign key), so replacing a week the athlete
      // has opened would cut their log loose from its day. If any day of this
      // week has a log of any status, the week is already saved and in use:
      // keep it exactly as it is and change nothing. Checked before any
      // delete, so nothing needs rolling back.
      const { data: weekRows, error: weekRowsErr } = await supa
        .from("program_workouts")
        .select("id")
        .eq("program_id", programId)
        .eq("month_number", monthNumber)
        .eq("status", "written")
        .in("week_num", [...writtenWeeks]);
      if (weekRowsErr) throw new Error(`[save-v3] week rows read failed: ${weekRowsErr.message}`);
      const weekRowIds = (weekRows ?? []).map((r) => r.id as string);
      if (weekRowIds.length > 0) {
        const { data: weekLogs, error: weekLogsErr } = await supa
          .from("workout_logs")
          .select("id")
          .in("source_id", weekRowIds)
          .limit(1);
        if (weekLogsErr) throw new Error(`[save-v3] week logs read failed: ${weekLogsErr.message}`);
        if ((weekLogs ?? []).length > 0) {
          console.warn(`[save-v3] week ${[...writtenWeeks].join(",")} of month ${monthNumber} already has a logged session; kept as saved`);
          return programId;
        }
      }
      // Set BEFORE the deletes: if one of them fails part-way, the rollback
      // still rebuilds the outline of any week left with no rows.
      clearedOutlineFromWeek = minWeek;
      const { error: delErr } = await supa
        .from("program_workouts")
        .delete()
        .eq("program_id", programId)
        .eq("month_number", monthNumber)
        .eq("status", "outline")
        .gte("week_num", minWeek);
      if (delErr) throw new Error(`[save-v3] outline rows delete failed: ${delErr.message}`);
      // A WEEK CAN ONLY BE SAVED ONCE (2026-11-23). Week saves have no month
      // marker and the table has no unique key on program/month/week/day, so
      // a re-run of the saving stage (worker lost after the rows were written,
      // before the job committed) inserted the week's days a second time.
      // Any row this week already has — written, not only outline — is
      // removed here, in the same save, so a re-run REPLACES. Earlier weeks
      // are never touched. If the save then fails, week-save-rollback puts
      // the week back as an outline for the next tick.
      const { error: priorErr } = await supa
        .from("program_workouts")
        .delete()
        .eq("program_id", programId)
        .eq("month_number", monthNumber)
        .in("week_num", [...writtenWeeks]);
      if (priorErr) throw new Error(`[save-v3] this week's existing rows delete failed: ${priorErr.message}`);
    }
    if (opts.weekly && outlineSkeleton) {
      const { data: existingRows } = opts.weekly.weekAppend
        ? await supa.from("program_workouts").select("week_num").eq("program_id", programId).eq("month_number", monthNumber)
        : { data: [] as Array<{ week_num: number }> };
      const alreadyPresent = new Set((existingRows ?? []).map((r) => r.week_num as number));
      for (const skWeek of outlineSkeleton.weeks) {
        if (writtenWeeks.has(skWeek.week_num) || alreadyPresent.has(skWeek.week_num)) continue;
        for (const skDay of skWeek.days) {
          outlineInserts.push({
            program_id: programId,
            week_num: skWeek.week_num,
            day_num: skDay.day_num,
            month_number: monthNumber,
            workout_text: null,
            status: "outline",
            sort_order: (monthNumber - 1) * 100 + (skWeek.week_num - 1) * 10 + skDay.day_num,
          });
        }
      }
    }
    const { data: workouts, error: wkErr } = await supa
      .from("program_workouts")
      .insert([...workoutInserts, ...outlineInserts])
      .select("id, week_num, day_num");
    if (wkErr || !workouts) {
      throw new Error(`[save-v3] program_workouts insert failed: ${wkErr?.message ?? "unknown"}`);
    }
    insertedWorkoutIds = (workouts as InsertedWorkout[]).map((w) => w.id);
    const workoutByDay = new Map<string, InsertedWorkout>();
    for (const w of workouts as InsertedWorkout[]) {
      workoutByDay.set(`${w.week_num}-${w.day_num}`, w);
    }

    // Index skeleton days for block_intent. Empty when no skeleton (ingested).
    const skelDayByKey = new Map<
      string,
      {
        day_intent: string;
        primary_lift?: string;
        strength_scheme?: string;
        metcon_focus?: string;
        skill_focus?: string;
        skill_names?: string[];
        accessory_focus?: string;
        block_intents?: Array<{ block_type: string; focus: string; purpose: string; source_priority_rank?: number }>;
        block_minutes?: Array<{ block_type: string; minutes: number }>;
      }
    >();
    if (opts.skeleton) {
      for (const skWeek of opts.skeleton.weeks) {
        for (const skDay of skWeek.days) {
          skelDayByKey.set(`${skWeek.week_num}-${skDay.day_num}`, skDay);
        }
      }
    }

    // 3. program_blocks_v2 — one row per block per day.
    // The kinds of block this member asked the coach to hide from now on
    // (owner, 2026-12-24; hidden-blocks.ts). Every block is still written
    // and saved; one of a listed kind is saved hidden.
    const hiddenTypes = new Set(await pullHiddenBlockTypes(supa, userId));
    const blockInserts: Array<Record<string, unknown>> = [];
    const blockKeys: string[] = [];
    for (const week of output.weeks) {
      for (const day of week.days) {
        const w = workoutByDay.get(`${week.week_num}-${day.day_num}`);
        if (!w) throw new Error(`[save-v3] missing program_workouts row for w${week.week_num}d${day.day_num}`);
        const skDay = skelDayByKey.get(`${week.week_num}-${day.day_num}`);
        for (let bIdx = 0; bIdx < day.blocks.length; bIdx++) {
          const b = day.blocks[bIdx];
          // The header renders from the typed format + rows (one-copy rule);
          // fall back to model text only for paths without scheme_format
          // (program ingest transcribes imported text).
          const renderedScheme = composeBlockScheme(b.scheme_format, b.movements ?? [], b.time_cap_seconds);
          blockInserts.push({
            program_workout_id: w.id,
            block_type: b.block_type,
            block_label: b.block_label ?? null,
            block_scheme: renderedScheme ?? b.block_scheme ?? null,
            scheme_format: b.scheme_format ?? null,
            time_cap_seconds: b.time_cap_seconds ?? null,
            block_notes: b.block_notes ?? null,
            // The piece's purpose, shown to the athlete (composed metcons only).
            ...((b as { stimulus_note?: string }).stimulus_note ? { stimulus_note: (b as { stimulus_note?: string }).stimulus_note } : {}),
            cardio_modality: b.cardio_modality ?? null,
            sort_order: bIdx,
            hidden: hiddenTypes.has(b.block_type),
            block_intent: buildBlockIntent(skDay, b.block_type),
            expected_benchmark: (b as { expected_benchmark?: unknown }).expected_benchmark ?? null,
          });
          blockKeys.push(`${week.week_num}-${day.day_num}-${bIdx}`);
        }
      }
    }
    let { data: blocks, error: blErr } = await supa
      .from("program_blocks_v2")
      .insert(blockInserts)
      .select("id");
    // Deploy-order safety: if this code runs before the stimulus_note column
    // exists, save without it rather than fail the build. PostgREST sends
    // every row with the same keys, so the key is dropped from all of them.
    if (blErr && /stimulus_note/.test(blErr.message ?? "")) {
      console.warn("[save-v3] stimulus_note column missing; saving blocks without it");
      const without = blockInserts.map(({ stimulus_note: _drop, ...rest }) => rest);
      ({ data: blocks, error: blErr } = await supa.from("program_blocks_v2").insert(without).select("id"));
    }
    if (blErr || !blocks) {
      throw new Error(`[save-v3] program_blocks_v2 insert failed: ${blErr?.message ?? "unknown"}`);
    }
    const blockIdByKey = new Map<string, string>();
    for (let i = 0; i < blocks.length; i++) {
      blockIdByKey.set(blockKeys[i], (blocks[i] as { id: string }).id);
    }

    // 4. program_movements_v2 — one row per movement per block.
    const movementInserts: Array<Record<string, unknown>> = [];
    for (const week of output.weeks) {
      for (const day of week.days) {
        for (let bIdx = 0; bIdx < day.blocks.length; bIdx++) {
          const b = day.blocks[bIdx];
          const blockId = blockIdByKey.get(`${week.week_num}-${day.day_num}-${bIdx}`);
          if (!blockId) continue;
          for (let m = 0; m < b.movements.length; m++) {
            const mv = b.movements[m];
            const { reps, rep_scheme } = reconcileReps(mv.reps, mv.rep_scheme, mv.sets);
            const cal = reconcileScheme(mv.calories, mv.cal_scheme, 500);
            const dist = reconcileScheme(mv.distance, mv.distance_scheme, 50000);
            movementInserts.push({
              block_id: blockId,
              movement: mv.movement,
              sets: mv.sets ?? null,
              reps,
              rep_scheme,
              weight: weightToStore(mv.weight ?? null, mv.weight_unit ?? null, (mv as { on_barbell?: boolean }).on_barbell),
              weight_unit: mv.weight_unit ?? null,
              rpe: mv.rpe ?? null,
              time_seconds: mv.time_seconds ?? null,
              distance: dist.total,
              distance_scheme: dist.scheme,
              distance_unit: mv.distance_unit ?? null,
              calories: cal.total,
              cal_scheme: cal.scheme,
              max_effort: mv.max_effort === true ? true : null,
              cardio_modality: mv.cardio_modality ?? null,
              scaling_note: mv.scaling_note ?? null,
              target_pct_1rm: mv.target_pct_1rm ?? null,
              // The lift that percentage is of (D98): saved with it.
              load_lift: (mv as { load_lift?: string }).load_lift ?? null,
              counts_toward: storedCountsToward((mv as { counts_toward?: string }).counts_toward),
              sort_order: m,
            });
          }
        }
      }
    }
    if (movementInserts.length > 0) {
      let { error: mvErr } = await supa.from("program_movements_v2").insert(movementInserts);
      // Deploy-order safety: if this code runs before the counts_toward column
      // exists, save the movements without it rather than fail the week.
      if (mvErr && /counts_toward/.test(mvErr.message ?? "")) {
        console.warn("[save-v3] counts_toward column missing; saving movements without it");
        const without = movementInserts.map(({ counts_toward: _drop, ...rest }) => rest);
        ({ error: mvErr } = await supa.from("program_movements_v2").insert(without));
      }
      // The same for load_lift (2026-12-20): the weights are already worked out.
      if (mvErr && /load_lift/.test(mvErr.message ?? "")) {
        console.error("[save-v3] load_lift column missing; saving movements without it");
        const without = movementInserts.map(({ load_lift: _drop, ...rest }) => rest);
        ({ error: mvErr } = await supa.from("program_movements_v2").insert(without));
      }
      if (mvErr) throw new Error(`[save-v3] program_movements_v2 insert failed: ${mvErr.message}`);
    }

    // Record how many cycles this program now has. Set for BOTH paths: first
    // cycle → 1 (so continuation math nextMonth = generated_months + 1 works),
    // append → the new month number. Only ever raises.
    const { error: bumpErr } = opts.weekly?.weekAppend ? { error: null } : await supa
      .from("programs")
      .update({ generated_months: monthNumber }) // NB: programs has no updated_at column
      .eq("id", programId)
      .lt("generated_months", monthNumber); // no-op if already at/ahead of this month
    if (bumpErr) {
      // Non-fatal for first cycle (generated_months may already be >=1), but in
      // append mode a failure here means continuation math would stall — surface it.
      if (appendMode) throw new Error(`[save-v3] generated_months bump failed: ${bumpErr.message}`);
      console.warn(`[save-v3] generated_months bump warning: ${bumpErr.message}`);
    }

    // Weekly mode: keep the month's skeleton + composed metcons for the later
    // weeks' fills (and re-plans), and mark the program.
    if (opts.weekly && (opts.weekly.skeletonToStore ?? opts.skeleton)) {
      let writtenWeeksToStore: unknown[] = output.weeks;
      if (opts.weekly.weekAppend) {
        const { data: prev } = await supa
          .from("program_month_skeletons").select("written_weeks")
          .eq("program_id", programId).eq("month_number", monthNumber).maybeSingle();
        const prior = (prev?.written_weeks as unknown[] | null) ?? [];
        const newNums = new Set(output.weeks.map((w) => w.week_num));
        writtenWeeksToStore = [
          ...prior.filter((w) => !newNums.has((w as { week_num: number }).week_num)),
          ...output.weeks,
        ].sort((a, b) => (a as { week_num: number }).week_num - (b as { week_num: number }).week_num);
      }
      const { error: skErr } = await supa
        .from("program_month_skeletons")
        .upsert({
          program_id: programId,
          month_number: monthNumber,
          skeleton: opts.weekly.skeletonToStore ?? opts.skeleton,
          composed_metcons: opts.weekly.composedMetcons ?? null,
          written_weeks: writtenWeeksToStore,
          last_fill_error: null,
          ...(opts.weekly.builtFrom ? { built_from: opts.weekly.builtFrom } : {}),
          // A fresh month build (not a week job) restarts the month's clock:
          // the weekly cron delivers week N at day 7 × (N-1) from here, so an
          // admin rebuild must not inherit the original build's created_at
          // through the upsert (founder, 2026-11-15).
          ...(opts.weekly.weekAppend ? {} : { created_at: new Date().toISOString() }),
        }, { onConflict: "program_id,month_number" });
      if (skErr) throw new Error(`[save-v3] program_month_skeletons upsert failed: ${skErr.message}`);
      await supa.from("programs").update({ weekly_mode: true }).eq("id", programId);
    }

    return programId;
  } catch (err) {
    if (opts.weekly?.weekAppend) {
      // A WEEK job failed: the month already holds weeks the athlete has
      // trained. Undo only what this save did; never the month.
      await rollBackFailedWeekSave(supa, {
        programId,
        monthNumber,
        insertedWorkoutIds,
        clearedOutlineFromWeek,
        fallbackSkeleton: opts.weekly.skeletonToStore ?? opts.skeleton ?? null,
        error: err,
      });
    } else if (appendMode) {
      // A new MONTH on an existing program failed: remove ONLY this cycle's
      // partial rows (cascades to its blocks/movements). NEVER delete the
      // program — prior months must survive.
      await supa
        .from("program_workouts")
        .delete()
        .eq("program_id", programId)
        .eq("month_number", monthNumber)
        .then(() => {}, () => {});
    } else {
      // First-cycle failure: delete the new program (children cascade).
      await supa.from("programs").delete().eq("id", programId).then(() => {}, () => {});
    }
    throw err;
  }
}
