/**
 * training-design-input.ts
 *
 * What the planner is handed as typed input, besides the documents it reads.
 *
 * INDIVIDUAL PROGRAMS (2026-12-01): the planner is given the member's
 * training constraints only (days, session length, equipment, movement list,
 * maxes, last cycle). It reads the member's file and decides the month's
 * emphasis itself. Nothing from the evaluation is in here: the evaluation is
 * a document the member reads and is not an input to the program.
 *
 * GROUP CLASSES: the gym owner's own settings (what to develop, maintain and
 * set aside, the recovery stance, the strength emphasis, the weekly focus
 * split) ride in the optional fields below. They are set by
 * build-gym-cohort-envelope.ts and by nothing else.
 */

import type {
  DecisionConfidence,
  FocusArea,
  RecoveryStance,
  StrengthEmphasis,
} from "./coach-state.ts";
import type { PreviousCycleSummary } from "./build-writer-payload.ts";

/** Execution constraints Training Design needs to ALLOCATE / EXECUTE — none of
 *  these are decision-data (no facts it could use to re-rank intent). */
export interface TrainingDesignExecutionInputs {
  days_per_week: number;
  /** Session time budget. REVERSAL of the 2026-08-11 duration ruling
   *  ("session duration is not a programming concept for individual
   *  athletes"): a real athlete with an 85-minute budget received ~50-minute
   *  days and manually padded every session for weeks — duration IS a retail
   *  concept when the athlete states one (founder decision 2026-08-31,
   *  observe-only phase). Also the gym/class product's fixed time slot. */
  session_length_minutes?: number | null;
  equipment: Record<string, boolean>;
  /** The HARD ban — injuries + equipment-blocked movements, merged. */
  do_not_program: string[];
  /** Allowed-movement set for the week-fill. */
  vocabulary: string[];
  /** 1RMs — threaded for the week-fill's load math (% × 1RM). */
  lifts: Record<string, number | null>;
  previous_cycle: PreviousCycleSummary | null;
}

export interface TrainingDesignInput {
  // ── GROUP CLASSES ONLY: the gym owner's settings. Absent on an individual program. ──
  /** Develop, ranked (rank 1 = highest). */
  priorities?: Array<{ focus: FocusArea; rank: number; confidence: DecisionConfidence }>;
  /** Minimum effective dose — keep alive, don't develop. */
  maintain?: FocusArea[];
  /** No dedicated dose; incidental exposure OK. */
  deprioritize?: FocusArea[];
  recovery_stance?: RecoveryStance;
  strength_emphasis?: StrengthEmphasis;

  // ── Execution constraints ──
  days_per_week: number;
  /** Session time budget (minutes) — null when the athlete never stated one.
   *  Serialized into the skeleton prompt; drives block_minutes emission. */
  session_length_minutes?: number | null;
  equipment: Record<string, boolean>;
  do_not_program: string[];
  vocabulary: string[];
  lifts: Record<string, number | null>;
  previous_cycle: PreviousCycleSummary | null;
  /** GROUP-CLASS ONLY (crossfit_class pack): the owner's weekly focus split —
   *  how many days carry a strength vs a skills focus block. Optional +
   *  additive: no retail path sets it, and packs other than crossfit_class
   *  ignore it. */
  class_focus_split?: { strength_days: number; skills_days: number } | null;
}

/** An individual program's planner input: the member's training constraints. Pure. */
export function buildTrainingDesignInput(exec: TrainingDesignExecutionInputs): TrainingDesignInput {
  return {
    days_per_week: exec.days_per_week,
    session_length_minutes: exec.session_length_minutes ?? null,
    equipment: exec.equipment,
    do_not_program: exec.do_not_program,
    vocabulary: exec.vocabulary,
    lifts: exec.lifts,
    previous_cycle: exec.previous_cycle,
  };
}
