/**
 * v2-output-schema.ts
 *
 * The structured output contract for the v2 generate-program writer LLM.
 * Lives in two forms:
 *
 *   1. TypeScript types — what our edge-fn code sees after parsing the
 *      Claude response. Mirrors `workout_log_entries` field semantics so
 *      logging can reuse the same shape on the other side of the loop.
 *
 *   2. Anthropic tool-use schema — the JSON Schema we hand to the
 *      Claude API via the `tools` parameter. Enforces structure at
 *      decode time (block_type enum, required fields, type constraints).
 *      Invalid output is rejected before our code sees it.
 *
 * Locked rules encoded here:
 *   - 8 canonical block_type values (no `other`, no archetype field).
 *   - Movement strings free at the schema level (display_name match
 *     enforced by audit rule #7 against the per-call vocabulary list).
 *   - At least one of {sets, reps, weight, time_seconds, distance}
 *     required per movement (audit rule #4 will reject empty entries).
 *   - 4 weeks × N days exact (audit rule #5).
 */

// ============================================================
// TypeScript types
// ============================================================

import { COUNTS_TOWARD_INSTRUCTION, COUNTS_TOWARD_VALUES, PROFILE_LIFT_KEYS } from "./counts-toward.ts";

export type BlockType =
  | "warm-up"
  | "mobility"
  | "skills"
  | "strength"
  | "accessory"
  | "metcon"
  | "cardio"
  | "active-recovery"
  | "cool-down"
  | "other";

/** Block types a written week may hold. 'cardio' is here so that a month
 *  planned before 2026-12-01 with a cardio block still has it written; no new
 *  plan contains one (see PLAN_BLOCK_TYPES in v3-output-schema.ts). */
export const BLOCK_TYPES: BlockType[] = [
  "warm-up",
  "mobility",
  "skills",
  "strength",
  "accessory",
  "metcon",
  "cardio",
  "active-recovery",
  "cool-down",
];

/**
 * Ingestion block types — the generation set plus 'other' (the escape hatch
 * for rest days / unclassifiable blocks). preprocess-program classifies into
 * this wider set.
 */
export const INGEST_BLOCK_TYPES: BlockType[] = [
  ...BLOCK_TYPES,
  "other",
];

/**
 * Single prescribed movement. Field names mirror `workout_log_entries`
 * so the logging side can read the same shape back. Every field except
 * `movement` is optional, but at least one of {sets, reps, weight,
 * time_seconds, distance} must be populated (audit rule #4).
 */
export interface MovementPrescription {
  /** Must match a string in the per-call vocabulary list. */
  movement: string;
  sets?: number;
  reps?: number;
  /**
   * Per-iteration reps breakdown. Each entry is one round / pass through
   * the workout's structure. Examples:
   *   - Chipper "21-15-9":       [21, 15, 9]
   *   - 3 RFT, 15 reps/round:    [15, 15, 15]
   *   - Single-pass "100 burpees": [100]
   *   - AMRAP 10 reps/round:     [10]   (one structural unit; rounds open)
   * Required for any movement that has a reps prescription. Code computes
   * `reps = sum(rep_scheme)` at save time — the LLM never does arithmetic.
   */
  rep_scheme?: number[];
  /**
   * Per-round calories when the rounds VARY — the rep_scheme mirror for
   * calorie-counted movements. "21-15-9 cal bike" → [21, 15, 9]. Code
   * derives calories = sum(cal_scheme) at save time. Uniform rounds use
   * calories (per-round) + sets instead.
   */
  cal_scheme?: number[];
  /**
   * Per-round distance when the rounds VARY — "row 500-400-300m" →
   * [500, 400, 300] (requires distance_unit). Code derives
   * distance = sum(distance_scheme) at save time. Uniform rounds use
   * distance (per-round) + sets instead.
   */
  distance_scheme?: number[];
  /**
   * "As many reps/cals as possible in the remaining window" — the movement's
   * own quantity is unbounded; the block's clock does the capping. When true,
   * no volume specifier is set (never invent a number). Metcon blocks with a
   * bounded clock only, last movement only, at most one per block (enforced
   * by auditMaxEffort).
   */
  max_effort?: boolean;
  weight?: number;
  /** True when `weight` is loaded on a barbell (rounded to plates at save);
   *  false for a fixed implement or machine, whose weight is kept exactly.
   *  Decided by the writer. Absent on blocks written before 2026-11-24. */
  on_barbell?: boolean;
  /** Which of the athlete's profile lifts or skills this movement counts
   *  toward: a key from counts-toward.ts, or "none". Decided by the AI that
   *  wrote the movement; code reads it and never the name (2026-11-25).
   *  Absent on movements written before then, until they are labelled. */
  counts_toward?: string;
  /** Women's RX load when it differs (library/Open prescriptions carry
   *  the men's load in `weight`; the engine's gender slots split here —
   *  merged from workout_signatures.loads_women at measure time, or set
   *  directly on in-memory prescriptions). Same unit as weight_unit. */
  weight_women?: number;
  weight_unit?: "lbs" | "kg";
  rpe?: number;
  /** Duration prescription (e.g., "row 5 min" → 300). */
  time_seconds?: number;
  distance?: number;
  distance_unit?: "ft" | "m";
  /** Optional cue for scaling (e.g., "if HSPU unavailable, sub pike push-ups"). */
  scaling_note?: string;
  /**
   * The percentage of a lift's max the writer chose (72.5 for "@70-75%").
   * Every barbell weight is worked out from it by the server
   * (written-loads.ts, D98); the writer never writes the weight.
   */
  target_pct_1rm?: number;
  /** The profile lift whose max target_pct_1rm is a percentage of. Left out
   *  when the movement's own counts_toward is that lift. */
  load_lift?: string;
  /**
   * Cardio machine for a monostructural movement (e.g. an erg inside a
   * metcon). Ingestion only — generated programs leave this null.
   */
  cardio_modality?: string;
  /** Calorie count for calorie-based cardio movements ("30 cal row"). Ingestion only. */
  calories?: number;
}

/** The typed workout-format vocabulary. Free-text schemes are retired for
 *  generated blocks: the model fills these fields and code renders the
 *  header (compose-block-scheme.ts), so the header and the movement rows
 *  cannot disagree — the one-copy rule as a type, not a rule. */
export const SCHEME_FORMATS = [
  "amrap", // as many rounds as possible in `minutes`
  "emom", // every minute on the minute for `minutes`; optional `stations`
  "rft", // `rounds` rounds for time
  "for_time", // single pass for time; `rounds_pattern` for 21-15-9-style
  "intervals", // `rounds` × (`work_seconds` on / `rest_seconds` off)
  "steady", // steady-state cardio; optional pace_note
  "work_sets", // strength fixed work sets across
  "work_up", // build to a heavy top set (row carries target)
  "complex", // N sets of a bracketed barbell complex
  "straight_sets", // accessory straight sets
  "rounds_ntf", // `rounds` quality rounds, not for time
] as const;
export type SchemeFormatName = typeof SCHEME_FORMATS[number];

export interface SchemeFormat {
  format: SchemeFormatName;
  /** Total clock minutes — amrap and emom. */
  minutes?: number;
  /** Rounds — rft, intervals, rounds_ntf. */
  rounds?: number;
  /** Interval work window, seconds. */
  work_seconds?: number;
  /** Interval rest window / rest between sets, seconds. */
  rest_seconds?: number;
  /** Top of a rest range ("60–90 sec") — rest_seconds is the bottom. */
  rest_seconds_max?: number;
  /** for_time ladder pattern ([21,15,9]); MUST equal the movements'
   *  varying rep_scheme/cal_scheme arrays (audited). */
  rounds_pattern?: number[];
  /** emom minute-slot assignments as movement INDEXES: [[0],[1],[2]] =
   *  min 1 → movements[0], min 2 → movements[1], min 3 → movements[2],
   *  rotating. Two slots render odd/even. */
  stations?: number[][];
  /** intervals: each work window is AMRAP-style ("AMRAP each interval"). */
  amrap_each_interval?: boolean;
  /** emom: append "Rest remainder of each minute." */
  rest_remainder?: boolean;
  /** steady/intervals cardio only: a short pace cue ("conversational pace"). */
  pace_note?: string;
}

/**
 * A block within a day. scheme_format + time_cap let the writer
 * describe metcon shape without mangling per-movement reps; code
 * renders the human header from them.
 */
export interface BlockPrescription {
  block_type: BlockType;
  /** Optional human label ("Primary Strength", "Conditioning"). */
  block_label?: string;
  /**
   * Rendered scheme header ("21-15-9 for time (7-min cap)"). MACHINE-WRITTEN
   * for generated blocks (composeBlockScheme at save/apply); the model emits
   * scheme_format instead. Still model-written on the ingest path, where
   * imported text is transcribed.
   */
  block_scheme?: string;
  /** Typed workout format — the single source the header renders from. */
  scheme_format?: SchemeFormat;
  /**
   * The block's clock window in seconds — a stated time cap OR a fixed
   * duration. Always set for AMRAP ("AMRAP 12" → 720) and EMOM
   * ("EMOM 10" → 600); their duration IS the clock. For for-time / RFT
   * metcons, set only when a cap is stated.
   */
  time_cap_seconds?: number;
  /** Optional block-level notes for the athlete. */
  block_notes?: string;
  /**
   * Cardio machine for a `cardio` block. Ingestion only — null on
   * generated blocks.
   */
  cardio_modality?: string;
  movements: MovementPrescription[];
}

export interface DayPrescription {
  /** 1-based day index within the week (1..days_per_week). */
  day_num: number;
  blocks: BlockPrescription[];
}

export interface WeekPrescription {
  /** 1..4 — month is always 4 weeks. */
  week_num: number;
  days: DayPrescription[];
}

/**
 * The plan-first scaffold the writer emits BEFORE the daily program.
 * Locked design rule: the writer should outline the 4-week arc up
 * front so the daily blocks have a coherent macro shape.
 */
export interface MonthPlan {
  /** Per-week intent — e.g., ["build", "build", "build", "deload"]. Length 4. */
  weekly_intent: string[];
  /** Brief prose describing the progression scheme on foundational lifts. */
  strength_progression: string;
  /** Where deload lands and why (could be week 4, week 1, or other). */
  deload_placement: string;
  /**
   * Optional brief notes on programming priorities — e.g., "athlete
   * has snatch_technical_gap; weekly snatch progression in Skills
   * blocks", "DL/BS ratio low — posterior chain accessory bias".
   */
  programming_priorities?: string;
  /** The planner's own words to the member about what the month is built
   *  around (individual programs planned from 2026-12-01). Shown on their
   *  profile page under the month. Older months and classes have none. */
  for_the_member?: string;
}

/**
 * Top-level structured program. Generation emits it with a `month_plan`
 * (the 4-week-arc outline); ingestion (preprocess-program) emits it WITHOUT
 * one — a coach's pasted program carries no structured arc rationale.
 */
export interface WriterOutput {
  month_plan?: MonthPlan;
  weeks: WeekPrescription[];
}

// ============================================================
// Anthropic tool-use schema (JSON Schema dialect)
// ============================================================

/**
 * Build the per-movement schema with weight_unit locked to the
 * athlete's measurement system. distance_unit is intentionally left
 * open (ft or m) — CrossFit convention picks by movement, not by
 * athlete unit preference (rowing is always meters; running is meters
 * or miles; carries/lunges follow the athlete's units). The system
 * prompt enforces the convention.
 */
export function buildMovementSchema(units: "lbs" | "kg") {
  return {
    type: "object",
    properties: {
      movement: { type: "string", description: "The movement's name only, nothing appended. Use the spelling from the movement list when the movement is on it; the list is a guide, never a limit." },
      sets: { type: "integer", minimum: 1, maximum: 30, description: "Strength/accessory: the sets count. Calorie/distance movement in a multi-round metcon: the ROUNDS count (per-round scalar × sets = total work)." },
      reps: { type: "integer", minimum: 1, maximum: 500, description: "DO NOT compute manually. Code derives this from sum(rep_scheme) at save time." },
      rep_scheme: {
        type: "array",
        items: { type: "integer", minimum: 1, maximum: 200 },
        minItems: 1,
        maxItems: 20,
        description: "Per-iteration reps breakdown. Required for every rep-counted movement. Chipper '21-15-9' → [21,15,9]. 3 RFT 15 reps/round → [15,15,15]. Single-pass '100 burpees' → [100]. AMRAP 10 reps/round → [10] (one structural unit). Just copy the numbers from block_scheme — DO NOT do arithmetic.",
      },
      cal_scheme: {
        type: "array",
        items: { type: "integer", minimum: 1, maximum: 500 },
        minItems: 2,
        maxItems: 20,
        description: "Per-round calories when rounds VARY — the rep_scheme mirror for calorie-counted movements. '21-15-9 cal bike' → [21,15,9]. Leave calories and sets null (code derives the total). Uniform rounds use calories + sets instead, never this.",
      },
      distance_scheme: {
        type: "array",
        items: { type: "integer", minimum: 1, maximum: 50000 },
        minItems: 2,
        maxItems: 20,
        description: "Per-round distance when rounds VARY — 'row 500-400-300m' → [500,400,300], with distance_unit set. Leave distance and sets null (code derives the total). Uniform rounds use distance + sets instead, never this.",
      },
      max_effort: { type: "boolean", description: "TRUE only for 'as many reps/cals as possible in the remaining window' (a finisher inside a bounded clock). Set NO volume fields with it — never invent a number. Metcon blocks only, LAST movement only, at most one per block, never in AMRAPs (AMRAP movements have fixed per-round reps via rep_scheme)." },
      weight: {
        type: "number",
        minimum: 0,
        description:
          "ONLY for a fixed implement or a machine (on_barbell false): the size, as it exists. " +
          "NEVER for a barbell: leave it out and give load_lift and target_pct_1rm; the app multiplies and writes the weight. A weight you write on a barbell movement is not kept.",
      },
      weight_unit: { type: "string", enum: [units] },
      on_barbell: {
        type: "boolean",
        description:
          "SET THIS ON EVERY LOADED MOVEMENT. TRUE when the load goes on a BARBELL (you then give load_lift and target_pct_1rm and no weight). " +
          "FALSE when it is a fixed implement or a machine — dumbbell, kettlebell, wall ball / medicine ball, sandbag, weight vest, sled, machine stack, carry handles: " +
          "its weight is kept EXACTLY as you write it, so write a size that exists (a 24 kg kettlebell, a 9 kg wall ball, a 22.5 kg dumbbell).",
      },
      counts_toward: { type: "string", enum: [...COUNTS_TOWARD_VALUES], description: "SET THIS ON EVERY MOVEMENT. " + COUNTS_TOWARD_INSTRUCTION },
      rpe: { type: "integer", minimum: 1, maximum: 10 },
      time_seconds: { type: "integer", minimum: 1, maximum: 7200 },
      distance: { type: "number", minimum: 0, description: "PER-ROUND distance for distance-counted movements ('3 RFT: Row 250m' → 250, with sets: 3). Single-pass → the full distance, sets omitted." },
      distance_unit: { type: "string", enum: ["ft", "m"] },
      calories: { type: "number", minimum: 0, description: "For calorie-based cardio (e.g. '15 cal bike'). Use THIS field — never reps/rep_scheme — for Cal Row / Cal Bike / Cal Ski-erg. PER-ROUND calories, like distance ('4 rounds of 15 cal' → calories: 15, sets: 4) — NEVER the summed total across rounds." },
      cardio_modality: { type: "string", description: "Machine for a monostructural movement (e.g. an erg inside a metcon)." },
      scaling_note: { type: "string", maxLength: 240, description: "EMPTY by default — leave null. NO coaching cues, notes, or guidance (all of that lives in the Coach panel). Populate ONLY with a bare hard-prescription spec that has no other field — box height ('24-inch box'), band, or deficit — spec text only, no coaching words. Most movements have none." },
      target_pct_1rm: {
        type: "number",
        minimum: 30,
        maximum: 110,
        description: "The percentage of load_lift's one-rep max you chose for this barbell movement (72.5 for '@70-75%'). The app works the weight out from it. Never on a fixed implement.",
      },
      load_lift: {
        type: "string",
        enum: [...PROFILE_LIFT_KEYS],
        description: "The lift on the athlete's file whose one-rep max target_pct_1rm is a percentage of. May be left out only when this movement's counts_toward is that same lift.",
      },
    },
    required: ["movement", "counts_toward"],
    additionalProperties: false,
  };
}

/**
 * Cap a block's time_cap_seconds at 60% of the athlete's session length.
 * Prevents a single block (typically the metcon) from blowing the whole
 * session. When session_length_minutes is null we fall back to the static
 * 7200s ceiling.
 */
function blockTimeCapMax(sessionLengthMinutes: number | null): number {
  if (sessionLengthMinutes == null || sessionLengthMinutes <= 0) return 7200;
  const cap = Math.round(sessionLengthMinutes * 60 * 0.6);
  // Keep above the schema minimum (60s) so we never produce an empty interval.
  return Math.max(60, cap);
}

export function buildSchemeFormatSchema() {
  return {
    type: "object",
    description: "The block's workout format as TYPED fields — code renders the human header from these plus the movement rows, so never restate movement quantities anywhere. REQUIRED for strength/accessory/metcon/skills/cardio blocks. Per-format fields: amrap → minutes. emom → minutes (+ stations as movement-INDEX slots, [[0],[1],[2]] = min 1/2/3 rotating — minutes MUST be a multiple of the slot count, and EVERY movement row must appear in a station (a slot may hold two movement indexes done back to back); + rest_remainder). rft → rounds. for_time → rounds_pattern for 21-15-9-style ladders (must exactly equal the movements' varying rep_scheme/cal_scheme). intervals → rounds + work_seconds + rest_seconds (+ amrap_each_interval). steady → optional pace_note. work_sets → rest_seconds. work_up → nothing (the top-set row carries the target). complex → rest_seconds. straight_sets → rest_seconds (+ rest_seconds_max for a 60–90s range). rounds_ntf → rounds.",
    properties: {
      format: { type: "string", enum: SCHEME_FORMATS },
      minutes: { type: "integer", minimum: 1, maximum: 120 },
      rounds: { type: "integer", minimum: 1, maximum: 50 },
      work_seconds: { type: "integer", minimum: 10, maximum: 3600 },
      rest_seconds: { type: "integer", minimum: 5, maximum: 1200 },
      rest_seconds_max: { type: "integer", minimum: 10, maximum: 1200 },
      rounds_pattern: { type: "array", items: { type: "integer", minimum: 1, maximum: 200 }, minItems: 2, maxItems: 10 },
      stations: { type: "array", items: { type: "array", items: { type: "integer", minimum: 0, maximum: 19 }, minItems: 1, maxItems: 4 }, minItems: 2, maxItems: 6 },
      amrap_each_interval: { type: "boolean" },
      rest_remainder: { type: "boolean" },
      pace_note: { type: "string", maxLength: 80, description: "Cardio only — a short pace cue ('conversational pace'). NEVER numbers a movement row carries." },
    },
    required: ["format"],
    additionalProperties: false,
  };
}

function buildBlockSchema(units: "lbs" | "kg", sessionLengthMinutes: number | null, blockTypes: readonly string[] = BLOCK_TYPES) {
  return {
    type: "object",
    properties: {
      block_type: { type: "string", enum: blockTypes },
      block_label: { type: "string", maxLength: 100 },
      scheme_format: buildSchemeFormatSchema(),
      time_cap_seconds: { type: "integer", minimum: 60, maximum: blockTimeCapMax(sessionLengthMinutes) },
      block_notes: { type: "string", maxLength: 500 },
      movements: {
        type: "array",
        minItems: 1,
        items: buildMovementSchema(units),
      },
    },
    required: ["block_type", "movements"],
    additionalProperties: false,
  };
}

/**
 * Build the per-day schema with day_num.maximum locked to the
 * athlete's chosen days_per_week. Without this parameterization the
 * schema lets the writer emit day_num up to 7, and the day_count
 * audit (which requires 1..daysPerWeek) rejects the mismatch.
 */
function buildDaySchema(daysPerWeek: number, units: "lbs" | "kg", sessionLengthMinutes: number | null, blockTypes: readonly string[] = BLOCK_TYPES) {
  return {
    type: "object",
    properties: {
      day_num: { type: "integer", minimum: 1, maximum: daysPerWeek },
      blocks: {
        type: "array",
        minItems: 1,
        maxItems: 8,
        items: buildBlockSchema(units, sessionLengthMinutes, blockTypes),
      },
    },
    required: ["day_num", "blocks"],
    additionalProperties: false,
  };
}

/**
 * Build the per-week schema with `days` array bounds locked to the
 * athlete's chosen days_per_week. Without this parameterization the
 * schema lets the writer emit 3–6 days regardless of intake, and the
 * day_count audit rejects the mismatch.
 */
function buildWeekSchema(daysPerWeek: number, units: "lbs" | "kg", sessionLengthMinutes: number | null, blockTypes: readonly string[] = BLOCK_TYPES) {
  return {
    type: "object",
    properties: {
      week_num: { type: "integer", minimum: 1, maximum: 4 },
      days: {
        type: "array",
        minItems: daysPerWeek,
        maxItems: daysPerWeek,
        items: buildDaySchema(daysPerWeek, units, sessionLengthMinutes, blockTypes),
      },
    },
    required: ["week_num", "days"],
    additionalProperties: false,
  };
}

export const MONTH_PLAN_SCHEMA = {
  type: "object",
  properties: {
    weekly_intent: {
      type: "array",
      minItems: 4,
      maxItems: 4,
      items: { type: "string", maxLength: 100 },
      description: "Per-week intent labels for weeks 1-4 (e.g. 'build', 'build', 'build', 'deload').",
    },
    strength_progression: {
      type: "string",
      maxLength: 600,
      description: "Brief description of how foundational lifts progress across the 4 weeks.",
    },
    deload_placement: {
      type: "string",
      maxLength: 400,
      description: "Where the deload lands in the cycle and why.",
    },
    programming_priorities: {
      type: "string",
      maxLength: 800,
      description: "Optional notes on the athlete's biggest closable gaps and how the program addresses them.",
    },
  },
  required: ["weekly_intent", "strength_progression", "deload_placement"],
  additionalProperties: false,
};

/**
 * Build the tool definition we pass to Anthropic via the `tools`
 * parameter on `messages.create`. Pair with `tool_choice: { type:
 * "tool", name: "emit_program" }` to force the writer to produce this
 * structure. The `days` array bounds are locked per-call to the
 * athlete's days_per_week so the schema and the day_count audit agree.
 */
/**
 * Tool definition for the SURGICAL block-rewrite path. Used when an audit
 * trips a block-local violation and we want to rewrite that single block
 * without regenerating the full program. Same BlockPrescription schema as
 * the writer emits, just wrapped in a different tool.
 *
 * Pair with `tool_choice: { type: "tool", name: "emit_block" }` to force
 * the model to produce a single block.
 */
export function buildEmitBlockTool(units: "lbs" | "kg", sessionLengthMinutes: number | null) {
  return {
    name: "emit_block",
    description:
      "Emit ONE corrected block to replace a block that failed an audit. Use the same schema as blocks in the writer's full program output — block_type from the canonical enum, optional block_label / block_scheme / time_cap_seconds / block_notes, and movements[] with movement names (use the spelling from the movement list when a movement is on it; the list is a guide, never a limit).",
    input_schema: buildBlockSchema(units, sessionLengthMinutes),
  };
}

/**
 * Tool for the v3 PER-WEEK fill — emit a single week (week_num + days[]).
 * Splitting the monolithic 4-week fill into one call per week keeps each call
 * small + fast (well under the timeout) and individually retryable. Pair with
 * `tool_choice: { type: "tool", name: "emit_week" }`. The assembled weeks become
 * a WriterOutput (month_plan supplied from the skeleton).
 */
export function buildEmitWeekTool(
  daysPerWeek: number,
  units: "lbs" | "kg",
  sessionLengthMinutes: number | null,
  // When the week's metcons are already written (by the composer), the form
  // does not offer a metcon block: the writer cannot write one.
  opts: { metconsAlreadyWritten?: boolean } = {},
) {
  const blockTypes = opts.metconsAlreadyWritten ? BLOCK_TYPES.filter((t) => t !== "metcon") : BLOCK_TYPES;
  return {
    name: "emit_week",
    description:
      "Emit ONE week of the structured program: week_num plus days[] (one entry per training day, day_num 1..N), each day with blocks[] from the canonical block_type enum and movements[] using movement names (use the spelling from the movement list when a movement is on it; the list is a guide, never a limit). Fill ONLY the requested week, honoring that week's skeleton structure.",
    input_schema: buildWeekSchema(daysPerWeek, units, sessionLengthMinutes, blockTypes),
  };
}

export function buildEmitProgramTool(daysPerWeek: number, units: "lbs" | "kg", sessionLengthMinutes: number | null) {
  return {
    name: "emit_program",
    description:
      "Emit the structured 4-week training program for this athlete. Begin with the month_plan outline (4-week arc, strength progression, deload placement). Then weeks[] with one entry per week (week_num 1..4), each containing days[] (one entry per training day, day_num 1..N). Each day has blocks[] using the canonical block_type enum. Each block has movements[] using movement names (use the spelling from the movement list when a movement is on it; the list is a guide, never a limit).",
    input_schema: {
      type: "object",
      properties: {
        month_plan: MONTH_PLAN_SCHEMA,
        weeks: {
          type: "array",
          minItems: 4,
          maxItems: 4,
          items: buildWeekSchema(daysPerWeek, units, sessionLengthMinutes),
        },
      },
      required: ["month_plan", "weeks"],
      additionalProperties: false,
    },
  };
}

// ============================================================
// Ingestion tool — preprocess-program parsing an external program
// ============================================================

/**
 * Tool for INGESTING an externally-authored program (preprocess-program).
 *
 * Unlike buildEmitProgramTool (generation — locked to exactly 4 weeks ×
 * N days, month_plan required, 8 block types), an ingested program is
 * whatever the coach wrote: a variable number of weeks, irregular day
 * counts, no month_plan, and block types that include 'cardio' and
 * 'other'. The output still conforms to WriterOutput, so saveProgramV3
 * persists it with no special-casing.
 */
export function buildIngestProgramTool() {
  const movement = {
    type: "object",
    properties: {
      movement: { type: "string", description: "Movement name (canonical/display name)." },
      sets: { type: "integer", minimum: 1, maximum: 50 },
      reps: { type: "integer", minimum: 1, maximum: 1000 },
      weight: { type: "number", minimum: 0 },
      weight_unit: { type: "string", enum: ["lbs", "kg"] },
      rpe: { type: "integer", minimum: 1, maximum: 10 },
      time_seconds: { type: "integer", minimum: 1, maximum: 14400 },
      distance: { type: "number", minimum: 0 },
      distance_unit: { type: "string", enum: ["ft", "m"] },
      calories: { type: "number", minimum: 0, description: "For calorie-based cardio (e.g. '30 cal row'). Per-round in multi-round blocks (sets carries the rounds count)." },
      cardio_modality: { type: "string", description: "Machine for a monostructural movement; from the modality list in the user message." },
      scaling_note: { type: "string", maxLength: 240, description: "EMPTY by default — leave null. NO coaching cues, notes, or guidance (all of that lives in the Coach panel). Populate ONLY with a bare hard-prescription spec that has no other field — box height ('24-inch box'), band, or deficit — spec text only, no coaching words. Most movements have none." },
    },
    required: ["movement"],
    additionalProperties: false,
  };
  const block = {
    type: "object",
    properties: {
      block_type: { type: "string", enum: INGEST_BLOCK_TYPES },
      block_label: { type: "string", maxLength: 100 },
      block_scheme: { type: "string", maxLength: 200 },
      time_cap_seconds: { type: "integer", minimum: 1, maximum: 14400 },
      block_notes: { type: "string", maxLength: 500 },
      cardio_modality: { type: "string", description: "Machine for a 'cardio' block; from the modality list in the user message." },
      movements: { type: "array", items: movement },
    },
    required: ["block_type", "movements"],
    additionalProperties: false,
  };
  const day = {
    type: "object",
    properties: {
      day_num: { type: "integer", minimum: 1, maximum: 7 },
      blocks: { type: "array", minItems: 1, items: block },
    },
    required: ["day_num", "blocks"],
    additionalProperties: false,
  };
  const week = {
    type: "object",
    properties: {
      week_num: { type: "integer", minimum: 1, maximum: 52 },
      days: { type: "array", minItems: 1, items: day },
    },
    required: ["week_num", "days"],
    additionalProperties: false,
  };
  return {
    name: "emit_ingested_program",
    description:
      "Emit the structured program parsed from the athlete's pasted or uploaded text. weeks[] holds one entry per week present in the source (use the week number as written, or 1 when the source is unlabelled); each week's days[] holds one entry per training day. Preserve the program exactly as written — do not invent, add, drop, or reorder days, blocks, or movements.",
    input_schema: {
      type: "object",
      properties: {
        weeks: {
          type: "array",
          minItems: 1,
          items: week,
        },
      },
      required: ["weeks"],
      additionalProperties: false,
    },
  };
}

// ============================================================
// profile-analysis v2 — structured evaluation output
// ============================================================

/**
 * TypeScript shape of what the v2 profile-analysis writer emits.
 * Mirrors the sections in v2-profile-analysis-prompt.ts.
 */
export interface EvaluationOutput {
  /** Single-sentence summary of the athlete's current state. */
  headline_takeaway: string;
  /** 2–4 specific strengths grounded in the athlete's data. */
  strengths: string[];
  /** 3–5 biggest gaps, ordered biggest-first, each with rationale. */
  weaknesses_and_priorities: string[];
  /** 2–4 paragraphs of synthesizing prose. */
  detailed_analysis: string;
  /** 3–6 specific actionable items, ordered by priority. */
  recommendations: string[];
}

export const EMIT_EVALUATION_TOOL = {
  name: "emit_evaluation",
  description:
    "Emit a coaching evaluation of this athlete's profile. Sections: headline_takeaway (one sentence on current state), strengths (2-4 grounded in the data), weaknesses_and_priorities (3-5 ordered biggest-first with one-line rationale each), detailed_analysis (2-4 paragraphs synthesizing the picture), recommendations (3-6 specific actionable items in priority order). Use the athlete's actual numbers and ratios; coach voice, direct but not blunt.",
  input_schema: {
    type: "object",
    properties: {
      headline_takeaway: {
        type: "string",
        minLength: 20,
        maxLength: 400,
        description: "Single sentence capturing the most important thing about this athlete's current state.",
      },
      strengths: {
        type: "array",
        minItems: 2,
        maxItems: 4,
        items: { type: "string", minLength: 10, maxLength: 400 },
        description: "Specific strengths grounded in the athlete's data (lifts, skills, conditioning, comp finishes).",
      },
      weaknesses_and_priorities: {
        type: "array",
        minItems: 3,
        maxItems: 5,
        items: { type: "string", minLength: 10, maxLength: 500 },
        description: "Biggest gaps ordered biggest-first, each with a one-line rationale.",
      },
      detailed_analysis: {
        type: "string",
        minLength: 200,
        maxLength: 4000,
        description: "2-4 paragraphs of prose synthesizing the picture for the athlete.",
      },
      recommendations: {
        type: "array",
        minItems: 3,
        maxItems: 6,
        items: { type: "string", minLength: 10, maxLength: 500 },
        description: "Specific actionable items in priority order, each connecting a weakness to a concrete action.",
      },
    },
    required: [
      "headline_takeaway",
      "strengths",
      "weaknesses_and_priorities",
      "detailed_analysis",
      "recommendations",
    ],
    additionalProperties: false,
  },
};
