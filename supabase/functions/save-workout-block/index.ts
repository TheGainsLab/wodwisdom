/**
 * Save a single workout block for an in-progress workout.
 * Creates the parent workout_logs row (status=in_progress) if it doesn't exist yet.
 * Upserts the block + its entries so the user can save repeatedly.
 *
 * Stage 4b-1 (2026-12-16): for a block of a written program day, the figures
 * saved with it are worked out HERE, from the written block and what the
 * member entered, not taken from the page:
 *   - a metcon's percentile, tier and benchmarks (metcon-score.ts);
 *   - a capped result's score, the written time cap, and how far the member
 *     got as total reps, from what they typed (capped-progress.ts);
 *   - a metcon's time domain (time-domain.ts, for every save);
 *   - a typed work time in seconds (typed-time.ts: a bare number is minutes);
 *   - a set's weight unit when none is sent: the member's own;
 *   - a row block's Rx flag and effort, from its sets (day-log-answer.ts).
 * The answer carries where the day now stands (`blocks`, `day`: DayLogState),
 * so the page shows it and works nothing out.
 * The older logging page still sends its own figures for a block that has no
 * written block at the same place; that page is stage 4b-2.
 */

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { inferTimeDomain } from "../_shared/time-domain.ts";
import { getCorsHeaders } from "../_shared/cors.ts";
import { ARCHIVED_PROGRAM_ERROR, isLogOfArchivedProgram, isProgramDayArchived } from "../_shared/program-archive.ts";
import { type MetconBlockInput, metconPowerOutcome, powerMovements } from "../_shared/metcon-workcalc.ts";
import { computeCardioPower } from "../_shared/cardio-power.ts";
import { UNCOUNTED_BLOCK_TYPES_FILTER } from "../_shared/day-block-count.ts";
import { insertLogEntries } from "../_shared/log-counts-toward.ts";
import { loadMemberProfile, pullDayLogBlocks, pullMemberTimezone, pullWrittenMovements, pullRepSchemes, pullWrittenDayBlocks, type WrittenDayBlockRow } from "../_shared/member-record.ts";
import { memberDay } from "../_shared/account-status.ts";
import { cappedRepsOf, roundSizeOf } from "../_shared/capped-progress.ts";
import { scoreLoggedMetcon } from "../_shared/metcon-score.ts";
import { clockText, typedTimeSeconds } from "../_shared/typed-time.ts";
import { type DayLogState, dayLogState, rowBlockRxAndEffort } from "../_shared/day-log-answer.ts";
import { entriesFromTaps, type SentMovement } from "../_shared/log-form.ts";
import { dayText, writtenBlockLabel, writtenBlockText } from "../_shared/day-text.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANTHROPIC_API_KEY = Deno.env.get("ANTHROPIC_API_KEY");

const BLOCK_TYPES = [
  "warm-up",
  "mobility",
  "skills",
  "strength",
  "metcon",
  "cardio",
  "accessory",
  "active-recovery",
  "cool-down",
  "other",
] as const;
const WEIGHT_UNITS = ["lbs", "kg"] as const;
/** The blocks whose rows are the logger: Rx and effort are given per movement. */
const ROW_BLOCK_TYPES = ["strength", "skills", "accessory"];
const QUALITY_GRADES = ["A", "B", "C", "D"] as const;
const DISTANCE_UNITS = ["ft", "m"] as const;
const WORKOUT_TYPES = [
  "for_time",
  "amrap",
  "emom",
  "strength",
  "other",
] as const;

interface Entry {
  movement: string;
  sets?: number | null;
  reps?: number | null;
  weight?: number | null;
  weight_unit?: "lbs" | "kg";
  rpe?: number | null;
  scaling_note?: string | null;
  set_number?: number | null;
  reps_completed?: number | null;
  hold_seconds?: number | null;
  distance?: number | null;
  distance_unit?: "ft" | "m";
  /** Calorie-counted work (cal row/bike/ski) — its own field, never reps. */
  calories?: number | null;
  quality?: "A" | "B" | "C" | "D" | null;
  variation?: string | null;
  faults_observed?: string[] | null;
  completed?: boolean | null;
  skip_reason?: string | null;
  // Prescription snapshot (Step 18 of v3 UX roadmap)
  prescribed_weight?: number | null;
  prescribed_reps?: number | null;
  prescribed_hold_seconds?: number | null;
  prescribed_rpe?: number | null;
  /** What the member tapped for this set's movement: done as written, or
   *  changed. Stored with the set; the block's Rx flag is worked out from it. */
  claim?: "rx" | "mod" | null;
  /** The written movement the set belongs to. Set by this save, never sent. */
  program_movement_id?: string | null;
}

interface SaveBlockBody {
  /** Existing in-progress log id (null on first block save for a day) */
  log_id?: string | null;
  /** Required when creating the log row for the first time */
  source_id?: string | null;
  /** Sent by older pages; not used. The save works out the member's date. */
  workout_date?: string;
  /** The day's text, sent by older pages and by pages that log something
   *  other than a program day. The day page sends none: the save builds it
   *  from the written day (day-text.ts). */
  workout_text?: string;
  workout_type?: string;
  /** The block data */
  block: {
    label?: string;
    type?: string;
    text?: string;
    score?: string | null;
    rx?: boolean;
    notes?: string | null;
    sort_order: number;
    /** The sets, built by an older page. The day page sends `movements`. */
    entries?: Entry[];
    /** What was tapped and typed for each written movement (log-form.ts).
     *  When sent, the save builds the sets itself from the written block. */
    movements?: SentMovement[];
    /** A metcon's own tap: "rx", "mod" or none. */
    claim?: string | null;
    capped?: boolean | null;
    capped_reps?: number | null;
    /** How far a capped member got, as typed: "4+7" or a total. */
    capped_progress?: string | null;
    /** Block-level effort (1-10) — the one RPE signal per block. */
    rpe?: number | null;
    percentile?: number | null;
    performance_tier?: string | null;
    median_benchmark?: string | null;
    excellent_benchmark?: string | null;
    block_scheme?: string | null;
    time_cap_seconds?: number | null;
    // Cardio blocks only — machine-displayed average watts + work time.
    cardio_avg_watts?: number | null;
    /** The average watts as the member typed them; read here. */
    cardio_watts?: string | null;
    cardio_work_seconds?: number | null;
    /** The work time as the member typed it ("12:30", or "12" for minutes). */
    cardio_work_time?: string | null;
    cardio_modality?: string | null;
    time_domain?: string | null;
  };
}

/** The time domain a written block's benchmark was worked out for. */
function benchmarkDomain(benchmark: unknown): "short" | "medium" | "long" | null {
  const d = (benchmark as { time_domain?: unknown } | null)?.time_domain;
  return d === "short" || d === "medium" || d === "long" ? d : null;
}

Deno.serve(async (req) => {
  const cors = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...cors, "Content-Type": "application/json" },
      });
    }

    const supa = createClient(SUPABASE_URL, SUPABASE_KEY);
    const token = authHeader.replace("Bearer ", "");
    const {
      data: { user },
      error: authErr,
    } = await supa.auth.getUser(token);
    if (authErr || !user) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...cors, "Content-Type": "application/json" },
      });
    }

    const body = (await req.json()) as SaveBlockBody;
    const { block } = body;

    if (!block || block.sort_order == null) {
      return new Response(JSON.stringify({ error: "Missing block data" }), {
        status: 400,
        headers: { ...cors, "Content-Type": "application/json" },
      });
    }

    // The date trained is the member's own date, worked out here from their
    // saved time zone (owner, 2026-12-16). A date sent by a page is not used.
    // Before this a new block took the database's date, which is UTC: a block
    // saved in a member's evening was dated the next day. A zone that cannot
    // be read stops the save with nothing changed.
    const zoneRead = await pullMemberTimezone(supa, user.id);
    if (!zoneRead.ok) {
      console.error(JSON.stringify({ tag: "timezone_read_failed", fn: "save-workout-block", user: user.id, error: zoneRead.error }));
      return new Response(JSON.stringify({ error: "Could not read your account. Nothing was saved." }), {
        status: 500,
        headers: { ...cors, "Content-Type": "application/json" },
      });
    }
    const dateStr = memberDay(zoneRead.timezone).date;

    // ── 1. Ensure parent workout_logs row exists ──────────────────
    let logId = body.log_id ?? null;

    let preExistingStatus: "in_progress" | "completed" | null = null;

    if (logId) {
      // Verify ownership. We allow editing logs in either status — completed
      // logs are editable via the "Edit logged workout" flow, in-progress logs
      // via the normal resume flow.
      const { data: existing } = await supa
        .from("workout_logs")
        .select("id, status")
        .eq("id", logId)
        .eq("user_id", user.id)
        .in("status", ["in_progress", "completed"])
        .single();
      if (!existing) {
        return new Response(
          JSON.stringify({ error: "Workout log not found" }),
          { status: 404, headers: { ...cors, "Content-Type": "application/json" } }
        );
      }
      preExistingStatus = existing.status as "in_progress" | "completed";
    }

    // Archived programs are view only (2026-11-21): no new block saved
    // against one of their days, and no edit to a session already logged.
    if (logId ? await isLogOfArchivedProgram(supa, logId) : await isProgramDayArchived(supa, body.source_id ?? null)) {
      return new Response(
        JSON.stringify({ error: ARCHIVED_PROGRAM_ERROR, code: "PROGRAM_ARCHIVED" }),
        { status: 409, headers: { ...cors, "Content-Type": "application/json" } }
      );
    }

    // The written blocks of the day, read before anything is written: a read
    // that fails stops the save with nothing changed.
    const writtenDay: WrittenDayBlockRow[] = body.source_id ? await pullWrittenDayBlocks(supa, body.source_id) : [];
    // A capped result typed as rounds and reps needs the written piece's
    // round size: read here too, before anything is written.
    const cappedTyped = block.capped === true && typeof block.capped_progress === "string" ? block.capped_progress : null;
    const cappedBlock = cappedTyped != null ? writtenDay.find((w) => w.sort_order === block.sort_order && w.block_type === "metcon") ?? null : null;
    const cappedRoundSize = cappedBlock ? roundSizeOf(await pullRepSchemes(supa, [cappedBlock.id])) : null;

    const blockType = BLOCK_TYPES.includes(
      (block.type ?? "other") as (typeof BLOCK_TYPES)[number]
    )
      ? (block.type ?? "other")
      : "other";

    // Athlete profile — the member's unit, and body mass for the power
    // numbers. From the member record, read before anything is written.
    const profileRead = await loadMemberProfile(supa, user.id);
    if (profileRead.status === "failed") {
      console.error(JSON.stringify({ tag: "profile_read_failed", fn: "save-workout-block", user: user.id, log_id: logId, effect: "saved without power numbers", error: profileRead.error ?? null }));
    }
    const apr = profileRead.data as { bodyweight?: number; units?: string; gender?: string } | null;
    const memberUnits: "lbs" | "kg" = apr?.units === "kg" ? "kg" : "lbs";

    // The written block this save belongs to: the one at the same place in
    // the day, of the same kind.
    const written = writtenDay.find((w) => w.sort_order === block.sort_order && w.block_type === blockType) ?? null;

    // The day page sends what was tapped and typed for each written movement;
    // the sets are built here from the written block (log-form.ts). An Rx tap
    // saves the written sets. All of it is read before anything is written:
    // a block that is no longer written as the page showed it, or a member
    // whose unit cannot be read, stops the save with nothing changed.
    let builtEntries: Entry[] | null = null;
    if (Array.isArray(block.movements)) {
      if (!written) {
        return new Response(
          JSON.stringify({ error: "This block has changed since the page loaded. Reload the day and log it again.", code: "BLOCK_CHANGED" }),
          { status: 409, headers: { ...cors, "Content-Type": "application/json" } },
        );
      }
      if (profileRead.status === "failed") {
        return new Response(JSON.stringify({ error: "Could not read your profile. Nothing was saved." }), {
          status: 500,
          headers: { ...cors, "Content-Type": "application/json" },
        });
      }
      const movements = await pullWrittenMovements(supa, [written.id]);
      builtEntries = entriesFromTaps({
        block: { id: written.id, sort_order: written.sort_order, block_type: written.block_type, scheme_format: written.scheme_format, movements },
        sent: block.movements,
        claim: block.claim ?? null,
        rpe: block.rpe ?? null,
        units: memberUnits,
      }) as Entry[];
    }
    const blockEntries: Entry[] = builtEntries ?? block.entries ?? [];

    // A save from the day page takes the block's label, text, scheme and time
    // cap from the written block, and the day's text from the written day
    // (day-text.ts). The page sends none of them. An older page, or one that
    // logs something other than a program day, still sends its own.
    const fromWritten = builtEntries ? written : null;
    const savedLabel = fromWritten ? writtenBlockLabel(fromWritten) : (block.label?.trim() || null);
    const blockText = fromWritten ? writtenBlockText(fromWritten) : (block.text?.trim() || "");
    // A scheme and a cap are stored with a metcon only, as the page sent them.
    const savedScheme = fromWritten
      ? (blockType === "metcon" ? (fromWritten.block_scheme?.trim() || null) : null)
      : (block.block_scheme?.trim() || null);
    const sentCap = fromWritten ? (blockType === "metcon" ? fromWritten.time_cap_seconds : null) : block.time_cap_seconds;
    const savedCap = typeof sentCap === "number" && sentCap > 0 ? sentCap : null;
    // The day's text is stored when the day's log is first made.
    let builtDayText: string | null = null;
    if (!logId && fromWritten) {
      const dayMovements = await pullWrittenMovements(supa, writtenDay.map((w) => w.id));
      builtDayText = dayText(
        writtenDay.map((w) => ({ ...w, movements: dayMovements.filter((m) => m.block_id === w.id) })),
        memberUnits,
      );
    }

    if (!logId) {
      // Create a new in-progress log
      const workoutText = builtDayText ?? (body.workout_text?.trim() || "");
      const workoutType = WORKOUT_TYPES.includes(
        (body.workout_type ?? "other") as (typeof WORKOUT_TYPES)[number]
      )
        ? body.workout_type
        : "other";

      const { data: newLog, error: logErr } = await supa
        .from("workout_logs")
        .insert({
          user_id: user.id,
          workout_date: dateStr,
          workout_text: workoutText,
          workout_type: workoutType,
          source_id: body.source_id ?? null,
          notes: null,
          status: "in_progress",
        })
        .select("id")
        .single();

      if (logErr || !newLog) {
        console.error("save-workout-block: log insert error", logErr);
        return new Response(
          JSON.stringify({ error: "Failed to create workout log" }),
          { status: 500, headers: { ...cors, "Content-Type": "application/json" } }
        );
      }
      logId = newLog.id;
    }

    // ── 2. Delete any existing block at this sort_order, then insert ──
    // (This acts as an upsert keyed on log_id + sort_order)
    // First preserve the block's original performed_date across the upsert, so
    // editing a block on a later day doesn't move when it was actually done. A new
    // block (no prior row) takes the member's own date.
    const { data: priorBlk } = await supa
      .from("workout_log_blocks")
      .select("performed_date")
      .eq("log_id", logId)
      .eq("sort_order", block.sort_order)
      .maybeSingle();
    const priorPerformedDate = (priorBlk as { performed_date?: string | null } | null)?.performed_date ?? null;

    await supa
      .from("workout_log_blocks")
      .delete()
      .eq("log_id", logId)
      .eq("sort_order", block.sort_order);

    const isCapped = block.capped === true;
    // What the member typed is read here. The older page still sends a total.
    const cappedReps = !isCapped
      ? null
      : cappedTyped != null
      ? cappedRepsOf(cappedTyped, cappedRoundSize)
      : typeof block.capped_reps === "number" && Number.isFinite(block.capped_reps)
      ? Math.max(0, Math.floor(block.capped_reps))
      : null;

    // A typed work time is read here; the older page still sends seconds.
    const cardioWorkSeconds = typeof block.cardio_work_time === "string"
      ? typedTimeSeconds(block.cardio_work_time)
      : block.cardio_work_seconds;

    // Typed watts are read here too; the older page still sends a number.
    const typedWatts = typeof block.cardio_watts === "string" ? parseFloat(block.cardio_watts.trim()) : NaN;
    const cardioWatts = typeof block.cardio_watts === "string"
      ? (Number.isFinite(typedWatts) ? typedWatts : null)
      : block.cardio_avg_watts;

    // Cardio power is pure arithmetic (machine watts × time) — computed inline,
    // not via the async metcon pass. Null for non-cardio blocks.
    const cardioPower =
      blockType === "cardio"
        ? computeCardioPower(cardioWatts, cardioWorkSeconds, apr?.bodyweight ?? null, apr?.units ?? null)
        : null;

    // A capped result's score is the written time cap.
    const savedScore = isCapped && written?.time_cap_seconds != null && written.time_cap_seconds > 0
      ? clockText(written.time_cap_seconds)
      : block.score?.trim() || null;

    // A metcon of a written day is scored here, against its written block.
    // With no written block at this place (the older logging page), what the
    // page sent is kept.
    const sentPercentile = !isCapped && block.percentile != null && block.percentile >= 1 && block.percentile <= 99 ? block.percentile : null;
    const scored = written && blockType === "metcon"
      ? scoreLoggedMetcon({ result: savedScore, capped: isCapped, format: written.scheme_format?.format ?? null, benchmark: written.expected_benchmark })
      : {
        percentile: sentPercentile,
        performance_tier: isCapped ? null : block.performance_tier?.trim() || null,
        median_benchmark: block.median_benchmark?.trim() || null,
        excellent_benchmark: block.excellent_benchmark?.trim() || null,
      };

    // A row block's Rx flag and effort come from its sets when the page says
    // what was tapped for each; otherwise as sent.
    const sentEntries = blockEntries.filter((e) => e.movement?.trim());
    const fromSets = ROW_BLOCK_TYPES.includes(blockType) && sentEntries.some((e) => e.claim != null)
      ? rowBlockRxAndEffort(sentEntries)
      : null;
    // A metcon's Rx flag is its own tap; an older page sends the flag itself.
    const savedRx = fromSets ? fromSets.rx : builtEntries ? block.claim === "rx" : (block.rx ?? false);
    const savedRpe = fromSets ? fromSets.rpe : (block.rpe != null && block.rpe >= 1 && block.rpe <= 10 ? block.rpe : null);

    const { data: insertedBlock, error: blockErr } = await supa
      .from("workout_log_blocks")
      .insert({
        log_id: logId,
        block_type: blockType,
        block_label: savedLabel,
        block_text: blockText,
        // A capped for-time score is the cap itself — the client sends it so a
        // capped workout is distinguishable from an unlogged one.
        score: savedScore,
        rx: savedRx,
        rpe: savedRpe,
        notes: block.notes?.trim().slice(0, 1000) || null,
        sort_order: block.sort_order,
        // A re-saved block keeps its original date; a new one takes the
        // member's own date.
        performed_date: priorPerformedDate ?? dateStr,
        capped: isCapped,
        capped_reps: cappedReps,
        percentile: scored.percentile,
        performance_tier: scored.performance_tier,
        median_benchmark: scored.median_benchmark,
        excellent_benchmark: scored.excellent_benchmark,
        // A result is filed where it was scored: the written block's
        // benchmark domain. With no benchmark, the rule that reads the
        // block's text (owner, 2026-12-17). A domain sent by a page is not used.
        time_domain: blockType === "metcon"
          ? (benchmarkDomain(written?.expected_benchmark) ?? (blockText ? inferTimeDomain(blockText) : null))
          : null,
        block_scheme: savedScheme,
        time_cap_seconds: savedCap,
        // Cardio power columns — populated inline for cardio blocks; null
        // otherwise. (Metcon power is filled by the async pass below.)
        cardio_modality: blockType === "cardio" ? (block.cardio_modality?.trim() || null) : null,
        work_seconds: cardioPower?.work_seconds ?? null,
        joules: cardioPower?.joules ?? null,
        avg_power_watts: cardioPower?.avg_power_watts ?? null,
        avg_w_per_kg: cardioPower?.avg_w_per_kg ?? null,
        body_mass_kg: cardioPower?.body_mass_kg ?? null,
      })
      .select("id")
      .single();

    if (blockErr) {
      console.error("save-workout-block: block insert error", blockErr);
      return new Response(
        JSON.stringify({ error: "Failed to save block" }),
        { status: 500, headers: { ...cors, "Content-Type": "application/json" } }
      );
    }

    // ── 2b. The log's date follows its latest block ─────────────────
    // A log is created on the first save (an accidental tap days early
    // included) and its workout_date never moved: a session trained on the
    // 10th sat under the 9th, and the athlete re-logged it, making a
    // duplicate (2026-11-15). Each block keeps its own performed_date; the
    // log is filed under the latest of them — the day the session was
    // actually finished.
    try {
      const { data: perf } = await supa
        .from("workout_log_blocks")
        .select("performed_date")
        .eq("log_id", logId);
      const latest = ((perf as { performed_date: string | null }[] | null) ?? [])
        .map((r) => r.performed_date)
        .filter((d): d is string => !!d)
        .sort()
        .pop();
      if (latest) {
        const { data: logRow } = await supa.from("workout_logs").select("workout_date").eq("id", logId).maybeSingle();
        const current = (logRow as { workout_date?: string | null } | null)?.workout_date ?? null;
        if (!current || latest > current) {
          await supa.from("workout_logs").update({ workout_date: latest }).eq("id", logId);
        }
      }
    } catch (e) {
      console.warn("save-workout-block: workout_date reconcile skipped:", e instanceof Error ? e.message : String(e));
    }

    // ── 3. Delete old entries for this block, insert new ones ─────
    // First delete any entries that had the old block at this sort_order
    // We need to delete by block_id if the old block existed
    if (insertedBlock) {
      // Delete entries that reference blocks at this sort_order for this log
      // Since we already deleted the old block, cascade should handle this,
      // but let's also clean up any orphaned entries for this log + block_label
      const blockLabel = savedLabel;
      if (blockLabel) {
        await supa
          .from("workout_log_entries")
          .delete()
          .eq("log_id", logId)
          .eq("block_label", blockLabel);
      }
    }

    const entries = blockEntries
      .filter((e) => e.movement?.trim())
      .map((entry, i) => ({
        log_id: logId,
        movement: entry.movement.trim(),
        sets: entry.sets ?? null,
        reps: entry.reps ?? null,
        weight: entry.weight ?? null,
        // No unit sent: the member's own, not pounds (owner, 2026-12-16).
        weight_unit: WEIGHT_UNITS.includes(entry.weight_unit as (typeof WEIGHT_UNITS)[number])
          ? entry.weight_unit as "lbs" | "kg"
          : memberUnits,
        rpe:
          entry.rpe != null && entry.rpe >= 1 && entry.rpe <= 10
            ? entry.rpe
            : null,
        scaling_note: entry.scaling_note?.trim() || null,
        sort_order: i,
        block_label: savedLabel,
        block_id: insertedBlock?.id ?? null,
        set_number:
          entry.set_number != null && entry.set_number > 0
            ? entry.set_number
            : null,
        reps_completed:
          entry.reps_completed != null && entry.reps_completed >= 0
            ? entry.reps_completed
            : null,
        hold_seconds:
          entry.hold_seconds != null && entry.hold_seconds > 0
            ? entry.hold_seconds
            : null,
        calories:
          entry.calories != null && entry.calories > 0 && entry.calories < 100000
            ? entry.calories
            : null,
        distance:
          entry.distance != null && entry.distance > 0 ? entry.distance : null,
        distance_unit: DISTANCE_UNITS.includes(
          (entry.distance_unit ?? "") as (typeof DISTANCE_UNITS)[number]
        )
          ? entry.distance_unit!
          : null,
        quality: QUALITY_GRADES.includes(
          (entry.quality ?? "") as (typeof QUALITY_GRADES)[number]
        )
          ? entry.quality!
          : null,
        variation: entry.variation?.trim() || null,
        faults_observed:
          Array.isArray(entry.faults_observed) && entry.faults_observed.length > 0
            ? entry.faults_observed.map((f) => String(f).trim()).filter(Boolean)
            : null,
        completed: entry.completed === false ? false : true,
        skip_reason:
          entry.completed === false ? (entry.skip_reason?.trim() || null) : null,
        prescribed_weight:
          typeof entry.prescribed_weight === "number" ? entry.prescribed_weight : null,
        prescribed_reps:
          typeof entry.prescribed_reps === "number" ? entry.prescribed_reps : null,
        prescribed_hold_seconds:
          typeof entry.prescribed_hold_seconds === "number" ? entry.prescribed_hold_seconds : null,
        prescribed_rpe:
          typeof entry.prescribed_rpe === "number" ? entry.prescribed_rpe : null,
        // What was tapped, and the written movement the set belongs to: what
        // the logger opens with next time (log-form.ts).
        claim: entry.claim === "rx" || entry.claim === "mod" ? entry.claim : null,
        program_movement_id: typeof entry.program_movement_id === "string" ? entry.program_movement_id : null,
      }));

    if (entries.length > 0) {
      // Each entry carries what its movement counts toward (2026-11-25).
      const entriesErr = await insertLogEntries(supa, entries, body.source_id ?? null);
      if (entriesErr) {
        // The block row is saved and its sets are not: say so, so the page
        // shows the save as failed and a second tap saves it whole.
        console.error("save-workout-block: entries insert error", entriesErr);
        return new Response(
          JSON.stringify({ error: "The block's sets could not be saved. Tap save again." }),
          { status: 500, headers: { ...cors, "Content-Type": "application/json" } },
        );
      }
    }

    // ── 4. Auto-complete: if all loggable blocks are saved, mark completed ──
    // Skip when editing a log that was already completed — we don't want a
    // partial save during edit to flip status, and the log is already done.
    let autoCompleted = false;
    const sourceId = body.source_id ?? null;
    if (sourceId && preExistingStatus !== "completed") {
      // Count saved blocks for this log (only the types that count: day-block-count.ts)
      const { count: savedCount } = await supa
        .from("workout_log_blocks")
        .select("id", { count: "exact", head: true })
        .eq("log_id", logId)
        .not("block_type", "in", UNCOUNTED_BLOCK_TYPES_FILTER);

      // Count total program blocks for this workout (same list)
      const { count: totalCount } = await supa
        .from("program_blocks_v2")
        .select("id", { count: "exact", head: true })
        .eq("program_workout_id", sourceId)
        .not("block_type", "in", UNCOUNTED_BLOCK_TYPES_FILTER);

      if (
        savedCount != null &&
        totalCount != null &&
        totalCount > 0 &&
        savedCount >= totalCount
      ) {
        await supa
          .from("workout_logs")
          .update({ status: "completed" })
          .eq("id", logId);
        autoCompleted = true;
      }
    }

    // Background: compute metcon power (joules/watts) for this block when it
    // is a metcon. Best-effort — never affects the response.
    if (ANTHROPIC_API_KEY && insertedBlock?.id && block.type === "metcon") {
      const apiKey = ANTHROPIC_API_KEY;
      const savedBlockId = insertedBlock.id;
      const task = (async () => {
        const metconInput: MetconBlockInput = {
          block_scheme: fromWritten ? savedScheme : (block.block_scheme ?? null),
          block_text: fromWritten ? blockText : (block.text ?? null),
          score: savedScore,
          capped: block.capped ?? null,
          capped_reps: cappedReps,
          time_cap_seconds: fromWritten ? savedCap : (block.time_cap_seconds ?? null),
          movements: powerMovements(blockEntries),
        };
        try {
          const outcome = await metconPowerOutcome(
            metconInput,
            { bodyweight: apr?.bodyweight ?? null, units: apr?.units ?? null, gender: apr?.gender ?? null },
            apiKey,
          );
          if (outcome.ok) {
            const power = outcome.power;
            await supa
              .from("workout_log_blocks")
              .update({
                joules: power.joules,
                avg_power_watts: power.avg_power_watts,
                avg_w_per_kg: power.avg_w_per_kg,
                body_mass_kg: power.body_mass_kg,
                work_seconds: Math.round(power.work_seconds),
                body_mass_was_default: power.body_mass_was_default,
              })
              .eq("id", savedBlockId);
          } else {
            // No power: the reason is stored, with the movements involved.
            const reply = outcome.detail.reply;
            const fits = reply == null || JSON.stringify(reply).length <= 4000;
            await supa
              .from("workout_log_blocks")
              .update({ power_skip_reason: outcome.reason, power_skip_detail: fits ? outcome.detail : { ...outcome.detail, reply: "too long to store" } })
              .eq("id", savedBlockId);
          }
        } catch (e) {
          console.error(`[save-workout-block] metcon power failed for block ${savedBlockId}:`, e);
        }
      })();
      EdgeRuntime.waitUntil(task);
    }

    // Where the day now stands, for the page to show. The block is saved by
    // now: a read that fails here must not report the save as failed, so the
    // answer goes without it and the page reads it again (day-log).
    let state: DayLogState | null = null;
    if (writtenDay.length > 0) {
      try {
        const [rows, movements] = await Promise.all([
          pullDayLogBlocks(supa, logId as string),
          pullWrittenMovements(supa, writtenDay.map((w) => w.id)),
        ]);
        state = dayLogState({ written: writtenDay, movements, rows, units: memberUnits });
      } catch (e) {
        console.error(JSON.stringify({ tag: "day_state_read_failed", fn: "save-workout-block", user: user.id, log_id: logId, error: e instanceof Error ? e.message : String(e) }));
      }
    }

    return new Response(
      JSON.stringify({
        log_id: logId,
        block_id: insertedBlock?.id ?? null,
        auto_completed: autoCompleted,
        blocks: state?.blocks ?? null,
        forms: state?.forms ?? null,
        ticks: state?.ticks ?? null,
        day: state?.day ?? null,
      }),
      { status: 200, headers: { ...cors, "Content-Type": "application/json" } }
    );
  } catch (e) {
    console.error("save-workout-block error:", e);
    return new Response(JSON.stringify({ error: (e as Error).message }), {
      status: 500,
      headers: { ...cors, "Content-Type": "application/json" },
    });
  }
});
