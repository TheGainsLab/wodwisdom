/**
 * v3-output-schema.ts
 *
 * v3 introduces chained generation: a skeleton call decides the 4-week
 * structure (month_plan + per-day block-type assignments + primary lifts
 * + metcon/skill focus per day), and per-week fill calls populate the
 * actual movement-level prescriptions.
 *
 * This file defines the SKELETON output contract — the lighter, structural
 * intermediate that the skeleton writer emits. The per-week fill calls
 * reuse v2's WriterOutput shape (per week) since the per-day rendered
 * structure is identical between v2 and v3.
 *
 * Locked design rules (per session 2026-05-15 chained-gen discussion):
 *   - The skeleton emits month_plan + 4 weeks × N days, where each day
 *     declares which block types exist plus the strength / metcon / skill
 *     focus when those blocks are present.
 *   - The skeleton does NOT emit set/rep/weight/movement-level data —
 *     that lives in the per-week fill call.
 *   - days array is locked to the athlete's days_per_week (same per-call
 *     parameterization pattern as v2's EMIT_PROGRAM_TOOL).
 */

import { PLAN_SKILL_OPTIONS } from "./skills-plan.ts";
import { BLOCK_TYPES, MONTH_PLAN_SCHEMA, type BlockType, type MonthPlan } from "./v2-output-schema.ts";
import { FOCUS_AREAS, type FocusArea } from "./coach-state.ts";

// ============================================================
// Block intent — Step 3 "declared, not inferred" allocation. Each coaching
// block (strength / skills / accessory / metcon) declares the SINGLE coaching
// purpose it serves, so downstream never has to infer intent from the movements
// chosen. Enables exact allocation invariants + per-block explainability +
// deterministic CoachState→Program traceability.
// ============================================================

export type BlockPurpose = "develop" | "maintain" | "support";

/** Focus-bearing block types that must declare a coaching intent. Structural
 *  blocks (warm-up / mobility / cool-down / active-recovery) don't. */
export const FOCUS_BEARING_BLOCK_TYPES: BlockType[] = ["strength", "skills", "accessory", "metcon"];

export interface BlockIntent {
  /** Which block this intent describes (a focus-bearing block_type). */
  block_type: BlockType;
  /** The SINGLE primary coaching axis this block serves. */
  focus: FocusArea;
  /** Why this block exists: develop a priority, maintain a strength, or support
   *  a priority/primary lift (e.g. accessory). */
  purpose: BlockPurpose;
  /** When purpose = develop: the rank of the CoachState priority this serves
   *  (1 = highest). Optional for maintain/support. Pure traceability. */
  source_priority_rank?: number;
}

// ============================================================
// TypeScript types
// ============================================================

/**
 * One day's structural skeleton — which block types exist, plus the
 * primary intent for each present-but-structural block. No movement-
 * level data; that's filled by the per-week call later.
 */
export interface DaySkeleton {
  /** 1-based day index within the week (1..days_per_week). */
  day_num: number;
  /**
   * One-line summary of the day's intent — primary stimulus + secondary
   * work. The fill call reads this when deciding movement selection.
   * E.g., "heavy back squat + posterior accessory + medium mixed-modal metcon".
   */
  day_intent: string;
  /** Which of the 8 block types exist on this day, in the order they'll be programmed. */
  block_types: BlockType[];
  /** If a strength block is present: the primary lift's display name. */
  primary_lift?: string;
  /**
   * If a strength block is present: the scheme to use. Free-form description
   * the fill call will translate into concrete sets/reps/weight.
   * E.g., "5x5 @75%", "Build to 90% single", "Snatch complex: 5x (Hang Power Snatch + Snatch)".
   */
  strength_scheme?: string;
  /**
   * If a metcon block is present: its time domain. The planner's ONE decision
   * about the metcon (founder, 2026-11-27): it sets how long the piece is, and
   * the composer writes it. No pace word, no focus label, no minutes.
   */
  metcon_time_domain?: "short" | "medium" | "long";
  /**
   * A text line about the metcon. Individual programs: no longer written by
   * the planner; code sets it to the time domain so the screens and checks
   * that read it keep working (normalizeMetconTimeDomains). Months planned
   * before 2026-11-27 hold the old line ("medium · build, sustained · …").
   * Gym classes still write it, with the metcon's minutes.
   */
  metcon_focus?: string;
  /**
   * If a skills block is present: the one or two skills it trains, from the
   * fixed list (skills-plan.ts PLAN_SKILL_OPTIONS). Individual programs,
   * planned from 2026-11-28; older months and gym classes have none.
   */
  skill_names?: string[];
  /**
   * If a skills block is present: the skill or family being trained.
   * E.g., "Deficit HSPU progression", "Ring MU technique", "Skill maintenance EMOM".
   */
  skill_focus?: string;
  /**
   * If an accessory block is present: the lift it supports and what it works
   * (founder, 2026-11-28: accessory supports the strength work). Individual
   * programs; older months and gym classes have none.
   */
  accessory_focus?: string;
  /**
   * DECLARED coaching intent — one entry per focus-bearing block this day
   * (strength / skills / accessory / metcon). Each names the single FocusArea it
   * serves + its purpose (develop / maintain / support), so allocation is
   * explicit, not inferred. GROUP CLASSES only (the areas are the gym owner's
   * settings). An individual program planned from 2026-12-01 has none: its
   * planner decides each block and says so in the block's own field.
   */
  block_intents?: BlockIntent[];
  /**
   * Time allocation (2026-08-31 session-budget observe phase): one entry per
   * entry in block_types, sizing the day against the athlete's stated session
   * budget. OPTIONAL in schema — the crossfit pack's rule recap requests it
   * only when the athlete has a budget; emissions are OBSERVED (logged, stored
   * in block_intent) and never enforced, retried, or rescaled in this phase.
   */
  block_minutes?: Array<{ block_type: string; minutes: number }>;
}

/**
 * One week of the skeleton — 4 weeks × days_per_week days.
 */
export interface WeekSkeleton {
  /** 1..4 — month is always 4 weeks. */
  week_num: number;
  /**
   * Brief intent label: "build", "build", "build", "deload" or whatever
   * the athlete needs. Matches the order in month_plan.weekly_intent.
   */
  weekly_intent: string;
  /** One entry per training day. Length = athlete's days_per_week. */
  days: DaySkeleton[];
}

/**
 * Top-level v3 skeleton output — what the skeleton writer emits.
 * The per-week fill calls will read this and produce v2-shaped WriterOutput
 * per week.
 */
export interface SkeletonOutput {
  month_plan: MonthPlan;
  weeks: WeekSkeleton[];
}

// ============================================================
// Anthropic tool-use schema
// ============================================================

/** What a plan is for: one member, or a gym's class. */
export type PlanKind = "individual" | "class";

/** The block types a NEW plan may contain. No cardio block is planned for
 *  anyone (founder, 2026-12-01: conditioning beyond the metcon is the Engine
 *  program). Months planned earlier keep the cardio blocks they have. */
export const PLAN_BLOCK_TYPES = BLOCK_TYPES.filter((t) => t !== "cardio");

/** An individual program's month plan: the shared fields plus the planner's
 *  own words to the member about what the month is built around. */
const MEMBER_MONTH_PLAN_SCHEMA = {
  ...MONTH_PLAN_SCHEMA,
  properties: {
    ...MONTH_PLAN_SCHEMA.properties,
    for_the_member: {
      type: "string",
      minLength: 40,
      maxLength: 700,
      description:
        "REQUIRED. Written TO the member, who reads it on their profile page under this month: what this month's training is built around and why, in plain words, in two to four sentences. Speak to them as \"you\". No internal terms, no field names, no percentages, no week-by-week detail.",
    },
  },
  required: [...MONTH_PLAN_SCHEMA.required, "for_the_member"],
};

function buildDaySkeletonSchema(daysPerWeek: number, kind: PlanKind) {
  const forClass = kind === "class";
  const day = {
    type: "object",
    properties: {
      day_num: { type: "integer", minimum: 1, maximum: daysPerWeek },
      day_intent: { type: "string", minLength: 5, maxLength: 400 },
      block_types: {
        type: "array",
        minItems: 1,
        maxItems: 8,
        items: { type: "string", enum: PLAN_BLOCK_TYPES },
      },
      primary_lift: { type: "string", maxLength: 80 },
      strength_scheme: { type: "string", maxLength: 300 },
      metcon_time_domain: {
        type: "string",
        enum: ["short", "medium", "long"],
        description: "REQUIRED on every day that has a metcon block: the metcon's time domain. This is your one decision about the metcon.",
      },
      metcon_focus: {
        type: "string",
        maxLength: 300,
        description: "Leave out unless the KEY RULES ask for it (group classes state the metcon's minutes here).",
      },
      skill_names: {
        type: "array",
        minItems: 1,
        maxItems: 2,
        description: "Individual programs: REQUIRED on every day that has a skills block. The one or two skills the block trains.",
        items: { type: "string", enum: [...PLAN_SKILL_OPTIONS] },
      },
      skill_focus: { type: "string", maxLength: 300 },
      accessory_focus: {
        type: "string",
        maxLength: 200,
        description: "Individual programs: REQUIRED on every day that has an accessory block. One line: the lift this block supports, and what it works to support it.",
      },
      block_intents: {
        type: "array",
        description:
          "One entry per focus-bearing block this day (strength / skills / accessory / metcon). Each declares the SINGLE FocusArea it serves + its purpose. develop must trace to a priority in the input via source_priority_rank.",
        items: {
          type: "object",
          properties: {
            block_type: { type: "string", enum: ["strength", "skills", "accessory", "metcon"] },
            focus: { type: "string", enum: [...FOCUS_AREAS] },
            purpose: { type: "string", enum: ["develop", "maintain", "support"] },
            source_priority_rank: { type: "integer", minimum: 1, maximum: 5 },
          },
          required: ["block_type", "focus", "purpose"],
          additionalProperties: false,
        },
      },
      block_minutes: {
        type: "array",
        description:
          "Time allocation for this day: one {block_type, minutes} entry per entry in block_types except the metcon (its length is its time domain), distributing the session budget. Emit when a SESSION TIME BUDGET is stated in the rules.",
        items: {
          type: "object",
          properties: {
            block_type: { type: "string", enum: PLAN_BLOCK_TYPES },
            minutes: { type: "integer", minimum: 3, maximum: 60 },
          },
          required: ["block_type", "minutes"],
          additionalProperties: false,
        },
      },
    },
    required: forClass ? ["day_num", "day_intent", "block_types", "block_intents"] : ["day_num", "day_intent", "block_types"],
    additionalProperties: false,
  };
  // An individual plan has no area tags: the form does not offer the field.
  if (!forClass) delete (day.properties as Record<string, unknown>).block_intents;
  return day;
}

function buildWeekSkeletonSchema(daysPerWeek: number, kind: PlanKind) {
  return {
    type: "object",
    properties: {
      week_num: { type: "integer", minimum: 1, maximum: 4 },
      weekly_intent: { type: "string", minLength: 1, maxLength: 80 },
      days: {
        type: "array",
        minItems: daysPerWeek,
        maxItems: daysPerWeek,
        items: buildDaySkeletonSchema(daysPerWeek, kind),
      },
    },
    required: ["week_num", "weekly_intent", "days"],
    additionalProperties: false,
  };
}

/**
 * Build the tool definition for the v3 skeleton writer call. Pair with
 * `tool_choice: { type: "tool", name: "emit_skeleton" }` to force this
 * shape. The days array is locked per-call to the athlete's days_per_week.
 */
export function buildEmitSkeletonTool(daysPerWeek: number, kind: PlanKind = "individual") {
  return {
    name: "emit_skeleton",
    description:
      "Emit the structural skeleton for this 4-week training cycle. The skeleton declares the 4-week month plan plus, for each training day, which block types exist + the primary lift / metcon time domain / skill focus when applicable" +
      (kind === "class" ? ", AND block_intents — the declared coaching purpose (focus + develop/maintain/support) of each focus-bearing block" : "") +
      ". Do NOT emit movement-level data (sets, reps, weight) — those are filled by subsequent per-week calls. Keep the skeleton tight and structural; this is the decision layer that constrains the per-week fills.",
    input_schema: {
      type: "object",
      properties: {
        month_plan: kind === "class" ? MONTH_PLAN_SCHEMA : MEMBER_MONTH_PLAN_SCHEMA,
        weeks: {
          type: "array",
          minItems: 4,
          maxItems: 4,
          items: buildWeekSkeletonSchema(daysPerWeek, kind),
        },
      },
      required: ["month_plan", "weeks"],
      additionalProperties: false,
    },
  };
}
