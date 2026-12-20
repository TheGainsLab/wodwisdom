/**
 * build-writer-payload.ts
 *
 * v2 payload assembler. Produces the typed object that both the v2
 * writer LLM (program-gen) and the safety-review LLM consume. Replaces
 * what `derive-athlete-diagnostic.ts` + `reconciler.ts` + the prose
 * formatters did in v1: pre-digesting raw data into curated prose.
 *
 * v2's approach is the opposite — hand the LLM raw data and let it
 * apply coaching judgment, with the system prompt carrying the
 * conventions. This module does *nothing* but data shaping:
 *   - one SELECT against athlete_profiles
 *   - optionally one Tier 4 bundle fetch (when athlete is linked)
 *   - one SELECT against movements for the vocabulary
 *   - rag: retired 2026-08-11 (empty string; composer owns example retrieval)
 *
 * Locked design rules (see competition_history_feature_plan.md):
 *   - 9 top-level payload keys: basics, lifts, skills, conditioning,
 *     equipment, training_context, competition, vocabulary, rag.
 *   - JSONB blobs (lifts/skills/conditioning/equipment) hydrate to
 *     complete canonical-key maps; missing values = null (equipment
 *     missing = false in a non-empty record; an EMPTY record means the
 *     athlete never did the equipment review and hydrates all-true —
 *     see hydrateEquipment in tier-status.ts).
 *   - days_per_week is the saved number, limited to [2, 6]; with none saved no payload is built.
 *   - Tier 4 bundle is sliced: character_affinity + identity dropped;
 *     everything else passed through.
 *   - Vocabulary = display_name strings (Title Case) from movements
 *     WHERE competition_count > 0.
 *   - recent_training omitted from Month 1 payload entirely (folded
 *     into deferred month-to-month continuity work).
 *   - guidelines dropped — coaching judgment lives in the system
 *     prompt, not a parallel channel.
 */

import { unitsOnFile } from "./units-on-file.ts";
import { buildProblemOf } from "./build-ready.ts";
import { MemberZoneError } from "./account-status.ts";
import { activeNotes } from "./coach-notes.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  ALL_SKILL_KEYS,
  ALL_CONDITIONING_KEYS,
  ALL_LIFT_KEYS,
  SKILL_DISPLAY_NAMES,
  hydrateEquipment,
} from "./tier-status.ts";
import { computeEquipmentBlockedMovements } from "./equipment-movements.ts";
import type { Tier4Bundle } from "./fetch-tier4-bundle.ts";
import {
  computeGrid,
  computeSkillCost,
  hasBarbellEquipment,
  hasBarbellMovementNames,
  skillsInMovementNames,
  type GridRowData,
  type GridSourceRow,
  type SkillCostRow,
} from "./performance-grid.ts";
import {
  type AthleteModel,
  buildAthleteModel,
  type LoggedCompetitionResult,
  profileStaticFromRow,
} from "./athlete-model.ts";
import { trainingSummaryFromRows } from "./training-summary.ts";
import { buildOutsideTrainingFacts, outsideTrainingFromRows } from "./athlete-activities.ts";
import {
  archivedAtOf,
  engineSettingsOf,
  loadMemberRecord,
  zoneOfRecord,
  type MemberRecord,
  pullMovementBlocks,
  pullMovementNames,
  type SignatureRows,
} from "./member-record.ts";
import { BLOCK_COLUMNS, MOVEMENT_COLUMNS } from "./v3-workout-prose.ts";
import { persistAthleteModel } from "./persist-athlete-model.ts";
import { persistTrainingSummary } from "./persist-training-summary.ts";

/** Minutes per session when the athlete has never set one. Matches the profile page. */
export const DEFAULT_SESSION_LENGTH_MINUTES = 60;

// ============================================================
// Payload types
// ============================================================

export type SkillLevel = "none" | "beginner" | "intermediate" | "advanced";

export interface BasicsPayload {
  age: number | null;
  height: number | null;
  bodyweight: number | null;
  gender: string | null;
  units: "lbs" | "kg" | null;
}

export interface InjuryConstraints {
  summary: string;
  do_not_program: string[];
  suggested_subs: { instead_of: string; use: string }[];
  /**
   * Provenance for each entry in `do_not_program` (handoff Priority 2), derived at
   * merge time — NOT persisted. Injury blocks are bodily (liftable only via the
   * athlete's confirmation flow); equipment blocks are situational (a future
   * "full gym this week" toggle may lift them). A consumer that lifts blocks MUST
   * consult this map and never clear `injury`/`both` movements. Absent on the raw
   * parse output; populated by build-writer-payload after the equipment merge.
   */
  blocked_by?: Record<string, "equipment" | "injury" | "both">;
}

export interface TrainingContextPayload {
  /** User-specified or default 5; clamped to [3, 6]. */
  days_per_week: 2 | 3 | 4 | 5 | 6;
  /** The athlete's per-session time budget in minutes (profile slider).
   *  Null when never set — the skeleton then plans without a time budget.
   *  The gym cohort envelope sets it from the cohort config instead. */
  session_length_minutes?: number | null;
  /** Raw user free-text — NOT parsed. */
  goal_text: string | null;
  /** "Tell your coach" notes active for Programming (founder, 2026-11-12):
   *  what the athlete asked for, in their words, for the next generation.
   *  Shape emphasis and movement choice within the month's structure; never
   *  the day count, never over an injury. Empty when none. */
  coach_notes?: string[];
  /** Raw user free-text — NOT parsed. */
  injuries_constraints_text: string | null;
  /**
   * The movements not to program, worked out by computeMergedAvoidance from
   * the equipment the member doesn't have, and from nothing else. The name is
   * from when an AI made this list out of the injury note; that list was
   * retired on 2026-12-01 and its columns are no longer read (2026-12-06).
   * The injury note itself is injuries_constraints_text, read as written.
   */
  injuries_structured: InjuryConstraints | null;
  self_perception_level: string | null;
}

/**
 * Tier 4 slice the writer consumes. Bundle's `character_affinity` and
 * `identity` are deliberately dropped per the locked design.
 */
export interface CompetitionPayload {
  competition_summary: Tier4Bundle["competition_summary"];
  movement_affinity: Tier4Bundle["movement_affinity"];
  time_domain_modality_breakdown: Tier4Bundle["time_domain_modality_breakdown"];
  recent_raw_results: Tier4Bundle["recent_raw_results"];
  /** Per-workout career history. Optional — dropped from the program-generator
   *  payload (the aggregates carry enough signal) but kept for the evaluator. */
  all_results?: NonNullable<Tier4Bundle["all_results"]>;
  movement_competency: NonNullable<Tier4Bundle["movement_competency"]>;
  fitness_signature: NonNullable<Tier4Bundle["fitness_signature"]>;
  /** Competition power as the member's screens show it, worked out once
   *  when the record is read (competition-power.ts powerForReaders). Null
   *  when the record carries none. */
  power: NonNullable<Tier4Bundle["power_shown"]> | null;
}

/** The duration x barbell-presence performance grid + skill-cost list
 *  (founder spec, 2026-10-03) - the honest per-event aggregation that
 *  replaced the service's closable_gaps on the admin card and MetCons tab.
 *  Columns short/medium/long/all; rows all/barbell/no_barbell; every cell
 *  an event-weighted percentile average with its count. Counts are the
 *  evidence size: small-n cells are hints, not findings. */
export interface PerformanceGridPayload {
  /** Cohort percentile across the athlete's competition events. */
  competition: { grid: GridRowData[]; skill_cost: SkillCostRow[]; scored: number } | null;
}

export interface WriterPayload {
  basics: BasicsPayload;
  /** All 14 canonical lift keys; null when user hasn't entered. */
  lifts: Record<string, number | null>;
  /** All canonical skill keys; null when user hasn't rated. */
  skills: Record<string, SkillLevel | null>;
  /** All 7 conditioning benchmark keys; null when user hasn't entered. */
  conditioning: Record<string, string | number | null>;
  /** All canonical equipment keys; false when absent from a non-empty
   *  record. Empty record = unreviewed = all true (hydrateEquipment). */
  equipment: Record<string, boolean>;
  training_context: TrainingContextPayload;
  /** Deterministic Athlete Model (coaching-state Step 1) — the authoritative,
   *  precomputed fact-sheet every LLM stage consumes instead of re-deriving:
   *  strength ratios, bodyweight multipliers, normative positions, recovery
   *  class. Always present (generation never depends on persistence; an
   *  unpersisted fallback carries version 0). FACTS only — no priority labels;
   *  "what to train" is Coaching Strategy's call. */
  athlete_model: AthleteModel;
  /** Tier 4 slice when linked + fetch succeeded; null otherwise. */
  competition: CompetitionPayload | null;
  /** See PerformanceGridPayload. null only when neither source has a
   *  scored workout. */
  performance_grid: PerformanceGridPayload | null;
  /** The member trains the Engine: a track chosen, Engine access, at least
   *  2 completed sessions in the last 28 days and the latest within 21.
   *  Only the metcon writer asks (includeEngineTraining); false otherwise. */
  engine_active: boolean;
  /** display_name strings — the whole movement list. */
  vocabulary: string[];
  /** The same list by training block (movements.blocks): which movements are
   *  offered for a warm-up, skills, strength, accessory or metcon block. Each
   *  AI is shown the part for the block it writes. A guide, never a check.
   *  Null when the list has no block marks (or could not be read): every
   *  reader then falls back to the whole list. NOT set by buildWriterPayload
   *  (the payload also goes to the evaluation and the chat coach, which do not
   *  need it): the program build adds it after the coach state is read. */
  vocabulary_by_block?: MovementsByBlock | null;
  /** Latest COMPLETE profile evaluation narrative (profile_evaluations.analysis).
   *  The coach's synthesized fitness judgment. Read on EVERY generation (month 1
   *  and continuation) — the profile/eval can change between cycles. NULL when the
   *  athlete has no completed evaluation yet, or the read soft-failed. */
  profile_evaluation: string | null;
  /** Concatenated RAG context (TODO: wire to v1's searchChunks chain). */
  rag: string;
  /** Fitted capability profile (Workout Signatures athlete layer) when one
   *  is persisted; null otherwise. The two-card discipline is applied HERE
   *  (limiters = evidence-backed only; unknowns = width-driven), so the
   *  coach LLM can only cite what the fit earned — the same narrator-
   *  barrier principle as the athlete display. Optional so existing
   *  payload constructors/fixtures stay valid. */
  signature_profile?: SignatureProfilePayload | null;
}

export interface SignatureProfilePayload {
  level_mean: number;
  level_sd: number;
  cohort: string;
  n_evidence: number;
  depth_band: "shallow" | "mid" | "deep";
  fitted_at: string;
  /** relative-to-own-level dials, percentile points */
  dials: Record<string, { mean: number; sd: number }>;
  /** evidence-backed only (mean < -0.5*sd, posterior mass >= 12%, depth
   *  band mid+) — ranked, max 2. Empty = no limiter is earned. */
  limiters: Array<{ axis: string; p: number }>;
  /** width-driven unknowns (dial still mostly at the prior) — the axes a
   *  targeted assessment would resolve; never to be read as weaknesses. */
  unknowns: string[];
}

/** The stored signature profile with the display rulings applied (two-card
 *  split, shallow suppression). Null when there is none. */
function signatureProfileFromRows(rows: SignatureRows): SignatureProfilePayload | null {
  const { header, vectors } = rows;
  if (!header || !vectors || vectors.length === 0) return null;
  const h = header as unknown as {
    level_mean: number; level_sd: number; cohort: string | null;
    limiter: Array<{ axis: string; p: number }> | null;
    n_evidence: number; fitted_at: string;
  };
  const n = h.n_evidence;
  const band = n < 10 ? "shallow" : n < 20 ? "mid" : "deep";
  const dials: SignatureProfilePayload["dials"] = {};
  const unknowns: string[] = [];
  for (const v of vectors as unknown as Array<{ axis: string; mean_pct: number; sd_pct: number; prior_sd_pct: number | null }>) {
    const mean = Number(v.mean_pct);
    const sd = Number(v.sd_pct);
    dials[v.axis] = { mean, sd };
    if (v.prior_sd_pct !== null && Number(v.prior_sd_pct) > 0 &&
        1 - sd / Number(v.prior_sd_pct) < 0.35) {
      unknowns.push(v.axis);
    }
  }
  const limiters = band === "shallow" ? [] : (h.limiter ?? [])
    .filter((l) => {
      const d = dials[l.axis];
      return d && d.mean < -0.5 * d.sd && l.p >= 0.12;
    })
    .slice(0, 2);
  return {
    level_mean: h.level_mean,
    level_sd: h.level_sd,
    cohort: h.cohort ?? "open_rx_general",
    n_evidence: n,
    depth_band: band,
    fitted_at: h.fitted_at,
    dials,
    limiters,
    unknowns,
  };
}

// ============================================================
// Helpers — coercion / hydration
// ============================================================

export function clampDaysPerWeek(n: number | null | undefined): 2 | 3 | 4 | 5 | 6 {
  // No days per week on file: nothing is built and no number is assumed
  // (owner, 2026-12-19, D108). The builder refuses before it gets here.
  if (n == null || !Number.isFinite(n)) throw new Error("days per week is not on file: a program cannot be built without it");
  const r = Math.round(n);
  // Floor 2 (2026-10-05): honor the athlete's 2 instead of silently
  // handing them a 3-day program. 1 rounds up.
  if (r <= 2) return 2;
  if (r >= 6) return 6;
  return r as 2 | 3 | 4 | 5 | 6;
}

/** A line for the generation log when the days used are not the days the
 *  athlete saved: a saved number outside 2 to 6. null when they match, and
 *  when none is saved (nothing is built then; owner, 2026-12-19, D108). */
export function daysPerWeekLogLine(saved: number | null | undefined): string | null {
  if (saved == null || !Number.isFinite(saved)) return null;
  const used = clampDaysPerWeek(saved);
  if (saved !== used) return `days_per_week: profile says ${saved}; built with ${used} days (the range is 2 to 6).`;
  return null;
}

// Exported so the cohort roster builder resolves member 1RMs by the EXACT same rule
// retail uses (this coercion decides prescribed weights and must not drift).
export function asLiftValue(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
}

function asSkillLevel(v: unknown): SkillLevel | null {
  if (typeof v !== "string") return null;
  const s = v.trim().toLowerCase();
  if (s === "none" || s === "beginner" || s === "intermediate" || s === "advanced") {
    return s;
  }
  return null;
}

function asConditioningValue(v: unknown): string | number | null {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
  if (typeof v === "string" && v.trim() !== "") return v.trim();
  return null;
}

function asString(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

function asNumber(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function asUnits(v: unknown): "lbs" | "kg" | null {
  const s = asString(v);
  return s === "lbs" || s === "kg" ? s : null;
}

// ============================================================
// Do-not-program merge — the ONE precedence rule for movements the AI
// must never prescribe. Shared by program generation (buildWriterPayload)
// and the chat's block changes (block-edit.ts) so the two paths cannot drift.
// ============================================================

/**
 * The equipment checklist, filled in, and the movements not to program:
 * every movement that needs equipment the member doesn't have. `blocked_by`
 * says why each is on the list, and today the only reason is "equipment".
 *
 * Nothing about an injury is in here. The member's injury note is read as
 * they wrote it, by the AI, wherever the profile is given.
 */
export function computeMergedAvoidance(profile: {
  equipment?: Record<string, unknown> | null;
}): { equipment: Record<string, boolean>; injuries_structured: InjuryConstraints } {
  // Empty record = never reviewed = assume fully equipped (see hydrateEquipment) —
  // otherwise an unreviewed profile would block EVERY equipment movement here.
  const equipment = hydrateEquipment(profile.equipment);
  const equipmentBlocked = computeEquipmentBlockedMovements(equipment);

  // The list an AI made from the injury note is retired (founder,
  // 2026-12-01): every writer reads the member's own words in their file
  // instead. The avoid list is the equipment list and nothing else.
  const base: InjuryConstraints = { summary: "", do_not_program: [], suggested_subs: [] };
  const injuryBlocked: string[] = [];

  const injurySet = new Set(injuryBlocked);
  const equipSet = new Set(equipmentBlocked);
  const mergedDoNotProgram = Array.from(new Set([...injurySet, ...equipSet])).sort();
  const blockedBy: Record<string, "equipment" | "injury" | "both"> = {};
  for (const m of mergedDoNotProgram) {
    const inj = injurySet.has(m);
    const eq = equipSet.has(m);
    blockedBy[m] = inj && eq ? "both" : inj ? "injury" : "equipment";
  }
  return {
    equipment,
    injuries_structured: { ...base, do_not_program: mergedDoNotProgram, blocked_by: blockedBy },
  };
}

// ============================================================
// Tier 4 bundle slicer — drops character_affinity + identity; passes
// everything else through. NonNullable fallbacks return empty
// structures so the writer reads stable shapes regardless of which
// `?include=` flags the upstream returned data for.
// ============================================================

function sliceTier4Bundle(bundle: Tier4Bundle, includeAllResults: boolean): CompetitionPayload {
  const sliced: CompetitionPayload = {
    competition_summary: bundle.competition_summary,
    movement_affinity: bundle.movement_affinity,
    time_domain_modality_breakdown: bundle.time_domain_modality_breakdown,
    recent_raw_results: bundle.recent_raw_results,
    movement_competency: bundle.movement_competency ?? [],
    fitness_signature: bundle.fitness_signature ?? {
      closable_gaps: [],
      stage_progression: [],
      stimulus_breakdown: {
        overall: { all: { n_workouts: 0, cohort_percentile: 0, worldwide_percentile: 0 } },
        modality: {},
        load_class: {},
        skill_gated: {},
        time_domain: {},
      },
    },
    power: bundle.power_shown ?? null,
  };
  if (includeAllResults) {
    // Per result, the service's wattage at its standard body mass is left
    // out: the one power a reader is given is `power` above, the figures the
    // member's screens show (owner, 2026-12-20).
    sliced.all_results = (bundle.all_results ?? []).map((e) => {
      const { joules: _j, joules_bodyweight_component: _b, avg_power_watts: _w, avg_w_per_kg: _k, body_mass_basis: _m, ...result } = e.result;
      return { ...e, result } as NonNullable<Tier4Bundle["all_results"]>[number];
    });
  }
  return sliced;
}

/**
 * The athlete's enriched Try-It throwbacks (competition_workout_results, with
 * the catalog metadata log-throwback captured), as the record read them →
 * typed LoggedCompetitionResult[]. Most recent first, capped — this is
 * supplementary evidence, not the backbone.
 */
function loggedCompetitionResultsFromRows(rows: Array<Record<string, unknown>>): LoggedCompetitionResult[] {
  return rows.map((raw) => {
    const r = raw as Record<string, unknown>;
    return {
      workout_name: typeof r.workout_name === "string" && r.workout_name ? r.workout_name : "Competition workout",
      movements: Array.isArray(r.movements) ? (r.movements as string[]) : [],
      time_domain: (r.time_domain as string | null) ?? null,
      classification: (r.classification as string | null) ?? null,
      score_type: String(r.score_type ?? ""),
      score_value: typeof r.score_value === "number" ? r.score_value : 0,
      finished: (r.finished as boolean | null) ?? null,
      worldwide_percentile: (r.worldwide_percentile as number | null) ?? null,
      cohort_percentile: (r.cohort_percentile as number | null) ?? null,
      avg_power_watts: (r.avg_power_watts as number | null) ?? null,
      avg_w_per_kg: (r.avg_w_per_kg as number | null) ?? null,
      performed_at: String(r.performed_at ?? ""),
    };
  });
}

// ============================================================
// Vocabulary fetch — display_name strings for the ENTIRE curated movements
// catalog (no competition_count filter). The writer's allowed-movement set.
// competition_count is a relevance signal, not an inclusion gate: filtering on
// it hid the whole support/accessory catalog (RDL, Strict Press, rows, etc.),
// which made the writer substitute the nearest competition movement. Suitability
// is already guarded by the curated table + do-not-program list + safety review.
// ============================================================

// Retail path: soft-fails to [] on error (audit rule #7 then rejects any movement
// string — a self-limiting degradation). The cohort cron passes { onError: "signal" }
/** The blocks a movement can be marked for (movements.blocks). */
export const MOVEMENT_BLOCKS = ["warm-up", "skills", "strength", "accessory", "metcon"] as const;
export type MovementBlock = typeof MOVEMENT_BLOCKS[number];
export type MovementsByBlock = Record<MovementBlock, string[]>;

/** Pure: rows of the movement list grouped by the blocks each is marked for.
 *  Null when no row carries a mark, so readers fall back to the whole list. */
export function groupMovementsByBlock(
  rows: Array<{ display_name?: unknown; blocks?: unknown }>,
): MovementsByBlock | null {
  const out = Object.fromEntries(MOVEMENT_BLOCKS.map((b) => [b, [] as string[]])) as MovementsByBlock;
  let marked = 0;
  for (const r of rows) {
    const name = typeof r.display_name === "string" ? r.display_name.trim() : "";
    if (!name || !Array.isArray(r.blocks)) continue;
    for (const b of r.blocks) {
      if ((MOVEMENT_BLOCKS as readonly string[]).includes(b as string) && !out[b as MovementBlock].includes(name)) {
        out[b as MovementBlock].push(name);
        marked++;
      }
    }
  }
  if (marked === 0) return null;
  for (const b of MOVEMENT_BLOCKS) out[b].sort((x, y) => x.localeCompare(y));
  return out;
}

/** The movement list by block. Null on any failure (including a database that
 *  does not have the blocks column yet): the build goes on with the whole list. */
export async function fetchMovementsByBlock(supa: SupabaseClient): Promise<MovementsByBlock | null> {
  try {
    return groupMovementsByBlock(await pullMovementBlocks(supa));
  } catch (e) {
    console.warn("[build-writer-payload] movement list by block not read (using the whole list):", e instanceof Error ? e.message : String(e));
    return null;
  }
}

/** The movement names an AI writing `blocks` is shown: those blocks' part of
 *  the list, or the whole list when there are no block marks. */
export function movementListFor(
  payload: { vocabulary: string[]; vocabulary_by_block?: MovementsByBlock | null },
  blocks: MovementBlock[],
): string[] {
  const by = payload.vocabulary_by_block;
  if (!by) return payload.vocabulary;
  const names = [...new Set(blocks.flatMap((b) => by[b] ?? []))].sort((x, y) => x.localeCompare(y));
  return names.length > 0 ? names : payload.vocabulary;
}

// so it can ABORT before a paid LLM run instead of generating against an empty vocab
// (which would burn the surgical recovery passes). Both share this one query + coercion.
export async function fetchVocabulary(supa: SupabaseClient): Promise<string[]>;
export async function fetchVocabulary(
  supa: SupabaseClient,
  opts: { onError: "signal" },
): Promise<{ vocabulary: string[]; error: string | null }>;
export async function fetchVocabulary(
  supa: SupabaseClient,
  opts?: { onError: "signal" },
): Promise<string[] | { vocabulary: string[]; error: string | null }> {
  let rows: Array<{ display_name: unknown }> = [];
  let error: string | null = null;
  try {
    rows = await pullMovementNames(supa);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  const vocabulary = vocabularyFromRows(rows);

  if (opts?.onError === "signal") {
    return { vocabulary, error };
  }
  if (error) {
    console.warn(
      "[build-writer-payload] vocabulary fetch failed; proceeding with empty list. Audit rule #7 will reject any movement strings.",
      error,
    );
    return [];
  }
  return vocabulary;
}

/** Pure: the names on the movement list, blanks dropped. */
function vocabularyFromRows(rows: Array<{ display_name: unknown }>): string[] {
  return rows
    .map((row) => row.display_name)
    .filter((s): s is string => typeof s === "string" && s.trim() !== "");
}

// ============================================================
// RAG context — delegates to _shared/build-rag-context.ts (the
// extracted v1 chain). Takes the hydrated lifts + skills maps so
// the RAG builder doesn't have to re-walk the raw athlete_profiles
// row. Same queries, same dedup, same "REFERENCE …" prefix v1
// emits; soft-fails to "" when OPENAI_API_KEY is missing.
// ============================================================

// ============================================================
// Profile row shape — exactly the columns we SELECT.
// ============================================================

interface AthleteProfileRow {
  age: number | null;
  height: number | null;
  bodyweight: number | null;
  gender: string | null;
  units: string | null;
  lifts: Record<string, unknown> | null;
  skills: Record<string, unknown> | null;
  conditioning: Record<string, unknown> | null;
  equipment: Record<string, unknown> | null;
  days_per_week: number | null;
  session_length_minutes: number | null;
  goal: string | null;
  injuries_constraints: string | null;
  self_perception_level: string | null;
  competition_athlete_id: string | null;
  updated_at: string | null;
  engine_program_version: string | null;
  engine_current_day: number | null;
  engine_ai_sequencing?: boolean | null;
  engine_goal: string | null;
}


// ============================================================
// Main entry point.
// ============================================================

export interface BuildWriterPayloadOptions {
  /**
   * Include the per-workout `all_results` career array in the competition
   * slice. Defaults to true (preserves eval behavior). The program-generator
   * sets this to false — the aggregates (movement_affinity, fitness_signature,
   * movement_competency, closable_gaps) carry enough signal and the raw
   * career array adds ~50–100k tokens of noise.
   */
  includeAllResults?: boolean;
  /**
   * The program being written, when there is one (an append or a week fill).
   * With monthNumber it says which month's 'this_month' notes apply
   * (coach-notes.ts). A new program has none, so it reads none.
   */
  programId?: string | null;
  /**
   * Build the file without saving anything (a dry run). The athlete model is
   * built the same way but not stored as a new version.
   */
  readOnly?: boolean;
  /**
   * Surface the coaching evaluations (profile_evaluation always; training_
   * evaluation for month >= 2) in the payload. ONLY the program GENERATOR
   * should set this. The profile EVALUATOR (profile-analysis-v2) also builds
   * this payload to PRODUCE an evaluation — feeding it the latest evaluation
   * would be circular — so it leaves this false. Defaults to false.
   */
  includeEvaluations?: boolean;
  /**
   * Month being generated (1 for first cycle, >= 2 for continuation). Gates the
   * training evaluation read (month >= 2 only; month 1 has no training history).
   * Only consulted when includeEvaluations is true. Defaults to 1.
   */
  monthNumber?: number;
  /**
   * Work out engine_active (see WriterPayload). Only the metcon writer
   * sets this. Defaults to false.
   */
  includeEngineTraining?: boolean;
  /**
   * Programming archive (2026-11-21). Only matters for an athlete with a
   * cut-off (athlete_profiles.programs_archived_at): the build THROWS when no
   * complete evaluation exists since the archive, instead of going ahead
   * without one. Set by the generator for a NEW program only — a returner
   * builds from a fresh evaluation or not at all. Defaults to false (an old
   * evaluation is still never read; the payload just carries none).
   */
  requireFreshEvaluation?: boolean;
  /**
   * The member's record, when the caller has already read it (a program build
   * reads it once and uses it at every stage). Without it the record is read
   * here.
   */
  record?: MemberRecord;
}

/** Everything the bundle is made of, worked out from the member's record.
 *  Pure: it reads nothing and saves nothing. `payload.athlete_model` is the
 *  unsaved fact sheet (version 0); buildWriterPayload saves it. */
export interface WriterPayloadFromRecord {
  payload: WriterPayload;
  modelContent: ReturnType<typeof buildAthleteModel>;
  profileStatic: ReturnType<typeof profileStaticFromRow>;
  trainingSummary: ReturnType<typeof trainingSummaryFromRows>;
}

export function writerPayloadFromRecord(
  record: MemberRecord,
  options: BuildWriterPayloadOptions = {},
): WriterPayloadFromRecord {
  const userId = record.userId;
  const sections = record.sections;
  const includeAllResults = options.includeAllResults ?? true;
  const includeEvaluations = options.includeEvaluations ?? false;
  const monthNumber = options.monthNumber ?? 1;
  const includeEngineTraining = options.includeEngineTraining ?? false;

  // 1. Athlete profile row — hard requirement.
  if (sections.profile.status === "failed") {
    throw new Error(
      `[build-writer-payload] athlete_profiles fetch failed for ${userId}: ${sections.profile.error ?? "read failed"}`,
    );
  }
  const profile = sections.profile.data as unknown as AthleteProfileRow | null;
  if (!profile) {
    throw new Error(
      `[build-writer-payload] athlete_profiles row not found for user ${userId}`,
    );
  }
  // Programming archive cut-off (2026-11-21): null for anyone never archived.
  // When set, evaluations and logs from before it belong to an archived
  // program; the record did not read them.
  const archiveCutoff = archivedAtOf(sections.profile.data);

  // 2. Tier 4 bundle — only when linked. Null when the competition service
  // did not answer.
  let competition: CompetitionPayload | null = null;
  let gridCompetition: PerformanceGridPayload["competition"] = null;
  {
    // all_results is always read: the performance grid computes from raw
    // events. Whether the RAW events ride into the payload is still gated on
    // includeAllResults (size), as before.
    const bundle = sections.competition_linked.data;
    if (bundle) {
      competition = sliceTier4Bundle(bundle, includeAllResults);
      try {
        const compRows: GridSourceRow[] = (bundle.all_results ?? [])
          .filter((r) => r?.result?.valid && typeof r.result.cohort_percentile === "number")
          .map((r): GridSourceRow => {
            const bucket = r.workout?.time_domain?.bucket;
            const movements = Array.isArray(r.workout?.movements) ? r.workout.movements : [];
            return {
              timeDomain: bucket === "short" || bucket === "medium" || bucket === "long" ? bucket : null,
              percentile: r.result.cohort_percentile,
              hasBarbell: hasBarbellEquipment(movements.map((m) => (Array.isArray((m as { equipment?: string[] }).equipment) ? (m as { equipment: string[] }).equipment : []))),
              skills: skillsInMovementNames(movements.map((m) => String(m?.name ?? ""))),
              label: String(r.workout_name ?? ""),
            };
          });
        const scored = compRows.filter((r) => r.timeDomain !== null).length;
        if (scored > 0) {
          gridCompetition = { grid: computeGrid(compRows), skill_cost: computeSkillCost(compRows), scored };
        }
      } catch (err) {
        console.warn(`[build-writer-payload] competition performance grid failed for ${userId}:`, err);
      }
    }
  }


  // 2b. Self-logged Try-It throwbacks (competition_workout_results, enriched at
  // log time). Surfaced on the Athlete Model (below) — independent of whether the
  // athlete linked official history — so CoachState (→ the eval) and, via
  // CoachState, the generator read them the same way imported results are read.
  const loggedResults = loggedCompetitionResultsFromRows(sections.competition_logged.data);

  // (No training performance grid: a program metcon is given no percentile
  // since 2026-12-17. Benchmarks are the competition service's job.)

  // 3. Vocabulary — display_name list.
  const vocabulary = vocabularyFromRows(sections.movement_list.data);

  // 3c. Coaching evaluations — GENERATOR ONLY (includeEvaluations). A missing
  // evaluation never blocks generation.
  //   - profile_evaluation: latest COMPLETE profile eval narrative.
  let profile_evaluation: string | null = null;
  if (includeEvaluations) {
    profile_evaluation = sections.evaluations.data.profile;
    // A returner's NEW program: no evaluation since the archive is a hard
    // stop, not the usual soft null (founder, 2026-11-21).
    if (archiveCutoff && options.requireFreshEvaluation && !profile_evaluation) {
      throw new Error(
        "Run a new evaluation first. (No evaluation since your previous program was archived.)",
      );
    }
  }

  // 3d. Whether the member trains the Engine (see WriterPayload.engine_active).
  const engine_active = includeEngineTraining &&
    engineSettingsOf(profile as unknown as Record<string, unknown>).track != null &&
    sections.engine.data.entitled && sections.engine.data.recent;

  // 3e. Fitted capability profile — competition + logged + intake evidence
  // synthesized by the signature layer. Soft-fails to null.
  let signature_profile: SignatureProfilePayload | null = null;
  try {
    signature_profile = signatureProfileFromRows(sections.signature.data);
  } catch (err) {
    console.warn(`[build-writer-payload] signature profile fetch failed for ${userId}:`, err);
  }

  // 4. Hydrate JSONB blobs to complete canonical-key maps. We need
  // these before the RAG call (it consumes lifts + skills directly).
  const lifts: Record<string, number | null> = {};
  for (const k of ALL_LIFT_KEYS) {
    lifts[k] = asLiftValue((profile.lifts ?? {})[k]);
  }

  // Snake_case-keyed map for the RAG builder (which expects to walk
  // canonical keys and apply its own name transforms).
  const skillsBySnakeKey: Record<string, SkillLevel | null> = {};
  for (const k of ALL_SKILL_KEYS) {
    // Every skill has a rating: one with nothing stored is "none", as the
    // profile page shows it (owner, 2026-12-18).
    skillsBySnakeKey[k] = asSkillLevel((profile.skills ?? {})[k]) ?? "none";
  }

  // Display-name-keyed map for the writer payload — the LLM reads
  // "Strict Pull-Ups" / "HSPU" / "L-Sit" directly instead of having
  // to translate from snake_case.
  const skills: Record<string, SkillLevel | null> = {};
  for (const k of ALL_SKILL_KEYS) {
    const displayName = SKILL_DISPLAY_NAMES[k] ?? k;
    skills[displayName] = skillsBySnakeKey[k];
  }

  // 5. RAG — RETIRED from generation (2026-08-11). The v1 reference block was
  // built here for three months with no v3 consumer (skeleton/fill never read
  // payload.rag). The composer is shown real main site metcons and articles
  // from metcon-library.ts. Field kept for type compat.
  const rag = "";

  // 6. Hydrate the remaining JSONB blobs.
  const conditioning: Record<string, string | number | null> = {};
  for (const k of ALL_CONDITIONING_KEYS) {
    conditioning[k] = asConditioningValue((profile.conditioning ?? {})[k]);
  }

  // Equipment normalization + the do-not-program merge live in
  // computeMergedAvoidance — shared with the chat's block changes so the
  // generate and edit paths enforce the identical avoidance rule. See the
  // helper's doc for the confirmed-list hash gate and blocked_by provenance.
  const { equipment, injuries_structured: mergedInjuriesStructured } =
    computeMergedAvoidance(profile);

  // 7. Athlete Model (coaching-state Step 1) — the deterministic fact-sheet.
  // Both the eval and the generator build this payload, so both consume the
  // same fact-sheet.
  const profileStatic = profileStaticFromRow(profile);
  // Step 4: observed training evidence (empty summary when there are no logs,
  // or they could not be read → the Model stays intake-based, no-penalty).
  // Window is relative to the day the record was read.
  // The member's own date on the day the record was read (D96): their saved
  // zone and no other. With none saved the build stops; it does not count
  // their training windows from another zone's date.
  const zone = zoneOfRecord(record);
  if (!zone) {
    console.error(`[build-writer-payload] no time zone is saved for ${userId}: their training windows cannot be dated`);
    throw new MemberZoneError();
  }
  const todayISO = new Date(record.readAt).toLocaleDateString("en-CA", { timeZone: zone });
  let trainingSummary: ReturnType<typeof trainingSummaryFromRows>;
  try {
    trainingSummary = trainingSummaryFromRows(sections.logged_sets.data.rows, todayISO);
  } catch (err) {
    console.warn(`[training-summary] fetch failed for ${userId} (empty summary, no-penalty):`, err);
    trainingSummary = trainingSummaryFromRows([], todayISO);
  }
  // Athlete-logged outside training (null when none, or not read) — becomes
  // the Model's outside_training facts section for CoachState's load/recovery
  // judgment. Never a capability source.
  let outsideTraining: ReturnType<typeof buildOutsideTrainingFacts> = null;
  try {
    if (sections.outside_training.status !== "failed") {
      const rows = sections.outside_training.data;
      outsideTraining = buildOutsideTrainingFacts(outsideTrainingFromRows(rows.activities, rows.benchmarks, todayISO));
    }
  } catch (err) {
    console.warn(`[build-writer-payload] outside training fetch failed for ${userId}:`, err);
  }
  // The model reads the service's power ranks (percentiles, not wattages),
  // which are not part of the writers' payload.
  const modelContent = buildAthleteModel(profileStatic, competition && { ...competition, power_profile: sections.competition_linked.data?.power_profile ?? null }, {
    asOf: asString(profile.updated_at),
    trainingSummary,
    loggedCompetitionResults: loggedResults,
    // The notes an AI once wrote from the signup answers are not passed on
    // (D59): readers get the member's own answers, in the profile text.
    outsideTraining,
  });
  const athlete_model: AthleteModel = {
    ...modelContent,
    version: 0,
    profile_version: 0,
    created_at: new Date().toISOString(),
  };

  // "Tell your coach" notes active for Programming.
  const coachNoteTexts: string[] = activeNotes(sections.saved_requests.data, "programming", new Date(), { programId: options.programId ?? null, month: monthNumber }).map((n) => n.text);
  // A program is written in the member's own unit: with none saved nothing
  // is written in pounds in its place (D109).
  if (unitsOnFile(profile.units) == null) {
    console.error(`[build-writer-payload] no weight unit is saved for ${userId}`);
    throw new Error("units are not on file: a program cannot be written without knowing whether the member lifts in lbs or kg");
  }
  // Nor from a saved value the profile form no longer allows (D126): it is
  // not rounded to one that is.
  const problem = buildProblemOf(profile);
  if (problem && problem.code.endsWith("_OUT_OF_RANGE")) {
    console.error(`[build-writer-payload] ${problem.code} for ${userId}`);
    throw new Error(`the profile cannot be written from: ${problem.message}`);
  }
  const payload: WriterPayload = {
    basics: {
      age: asNumber(profile.age),
      height: asNumber(profile.height),
      bodyweight: asNumber(profile.bodyweight),
      gender: asString(profile.gender),
      units: asUnits(profile.units),
    },
    lifts,
    skills,
    conditioning,
    equipment,
    training_context: {
      days_per_week: clampDaysPerWeek(profile.days_per_week),
      // An empty session length is 60 minutes — what the profile screen has
      // always shown for an untouched slider. Passing null through meant NO
      // time budget at all (2026-11-23: an 80-minute first session for an
      // athlete who believed he had chosen 60).
      session_length_minutes: asNumber(profile.session_length_minutes) ?? DEFAULT_SESSION_LENGTH_MINUTES,
      goal_text: asString(profile.goal),
      coach_notes: coachNoteTexts,
      injuries_constraints_text: asString(profile.injuries_constraints),
      injuries_structured: mergedInjuriesStructured,
      self_perception_level: asString(profile.self_perception_level),
    },
    athlete_model,
    competition,
    performance_grid: gridCompetition ? { competition: gridCompetition } : null,
    engine_active,
    signature_profile,
    vocabulary,
    profile_evaluation,
    rag,
  };
  return { payload, modelContent, profileStatic, trainingSummary };
}

/** The bundle for one member: read their record, work the bundle out from it,
 *  and save the two things a build keeps (the fact sheet's version and the
 *  training summary). A read-only call saves neither. */
export async function buildWriterPayload(
  supa: SupabaseClient,
  userId: string,
  options: BuildWriterPayloadOptions = {},
): Promise<WriterPayload> {
  const record = options.record ??
    await loadMemberRecord(supa, userId, { blockColumns: BLOCK_COLUMNS, movementColumns: MOVEMENT_COLUMNS });
  const { payload, modelContent, profileStatic, trainingSummary } = writerPayloadFromRecord(record, options);

  // Persist a versioned snapshot (best-effort) — powers the "what changed in
  // training" diff. Skip empty summaries (no logs) so non-loggers don't get rows.
  // A read-only call (a dry run) saves no snapshot.
  if (trainingSummary.sessions_logged > 0 && !options.readOnly) {
    try {
      await persistTrainingSummary(supa, userId, trainingSummary);
    } catch (err) {
      console.warn(`[build-writer-payload] training summary persist failed for ${userId}:`, err);
    }
  }
  // Persist an immutable version of the fact-sheet (append-only-on-change).
  // BEST-EFFORT: a failure must never block generation, so we fall back to the
  // unpersisted version-0 model.
  let athlete_model: AthleteModel = payload.athlete_model;
  try {
    if (!options.readOnly) {
      const persisted = await persistAthleteModel(supa, userId, modelContent, profileStatic);
      athlete_model = persisted.model;
    }
  } catch (err) {
    console.warn(
      `[build-writer-payload] athlete model persistence failed for ${userId} (using unpersisted v0):`,
      err,
    );
  }
  return { ...payload, athlete_model };
}
