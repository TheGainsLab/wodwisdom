/**
 * domain-packs/crossfit — the CrossFit domain pack, id "crossfit@3".
 *
 * Wires the existing sport-coupled modules behind the DomainPack interface. This
 * is where CrossFit lives; the Engine core imports the interface, this pack, or
 * the registry — never these modules directly. Consolidating the CrossFit content
 * that is still split across repos (competition/physics in the data service) is
 * tracked in ENGINE_EXTRACTION.md; this is the wodwisdom-side consolidation.
 *
 * Behavior-preserving: every binding here is the same module generate-program-v3
 * used before the pack seam, so routing through the pack changes nothing.
 */

import type { DomainPack } from "../types.ts";
import { V3_SKELETON_SYSTEM_PROMPT } from "../../v3-skeleton-prompt.ts";
import { weekWriterSystemPrompt } from "../../v2-system-prompt.ts";
import { plannerMovementList } from "../../planner-inputs.ts";
import { buildEmitSkeletonTool } from "../../v3-output-schema.ts";
import { buildEmitWeekTool } from "../../v2-output-schema.ts";
import {
  runSkeletonAudits,
  formatSkeletonViolationsForRetry,
  summarizeSkeletonAuditRun,
} from "../../v3-skeleton-audits.ts";
import {
  clampLoadSanity,
  stripInternalMarkers,
  enforceNoLabelOnCoachedBlocks,
} from "../../programmatic-fixes.ts";
import { attachBenchmarksToWriterOutput } from "../../compute-block-benchmark.ts";
import { reviewSafety } from "../../safety-review.ts";
import { DISPLAY_TO_LIFT_KEY } from "../../lift-key.ts";

export const CROSSFIT_PACK: DomainPack = {
  id: "crossfit@3",
  sport: "crossfit",
  version: "3",
  writer: {
    skeletonSystemPrompt: V3_SKELETON_SYSTEM_PROMPT,
    weekFillSystemPrompt: weekWriterSystemPrompt,
    // The planner reads the member in their file. Beside it, it is sent our
    // movement list and nothing about the member.
    skeletonInput: (tdi) => plannerMovementList(tdi.vocabulary),
    buildSkeletonTool: (daysPerWeek) => buildEmitSkeletonTool(daysPerWeek, "individual"),
    buildWeekTool: (daysPerWeek, units, sessionLen, opts) =>
      buildEmitWeekTool(daysPerWeek, units, sessionLen, opts),
    // The skills block is on every training day without exception (founder,
    // 2026-11-26); this line used to allow skills on only some days.
    skeletonRuleRecap: (daysPerWeek, tdi) => [
      "=== KEY RULES (re-check before emit) ===",
      `- Output exactly 4 weeks × ${daysPerWeek} days. day_num is 1..${daysPerWeek}.`,
      // Session-budget observe phase (2026-08-31): stated only when the athlete
      // gave a budget. The skeleton REASONS the allocation (which blocks get the
      // time); nothing enforces, retries, or rescales it.
      ...(tdi.session_length_minutes && tdi.session_length_minutes > 0
        ? [
          `- SESSION TIME BUDGET: the member's session length is in their profile (Session length). For EVERY day, emit block_minutes — one {block_type, minutes} entry per entry in block_types EXCEPT the metcon — distributing the budget in service of what you built the month around. The metcon gets no minutes: its length is its time domain, and it is not stretched to fill the session. The other blocks' minutes plus the metcon's length should come to about the session length (the deload week may run lighter). YOU decide where the rest of the time goes; the fill will size each block to your allocation.`,
        ]
        : []),
      "- NO cardio block on any day: never emit the cardio block type. Aerobic work lives in the metcon time domains.",
      "- Every training day includes skills + strength + accessory + metcon block types. The skills block is on every training day, without exception.",
      "- Every day with a metcon block sets metcon_time_domain (short, medium or long). That is your only decision about the metcon.",
      "- Every day with a skills block sets skill_names: one or two skills from the list, chosen from the skill ratings in the member's file.",
      "- You choose each strength day's lift from the member's file: their maxes and WHERE THEIR NUMBERS STAND. No lift family is left out of the month unless the athlete's words, restrictions or equipment rule it out.",
      "- Every day with an accessory block sets accessory_focus: the lift it supports and what it works.",
      "- Emit STRUCTURE ONLY — no sets / reps / weight. Name a movement only in primary_lift and skill_focus; everything else is filled in subsequent per-week calls.",
      "- primary_lift uses canonical display names (Back Squat, Deadlift, Snatch, Clean and Jerk, etc.) or a complex description.",
      "- month_plan.for_the_member is REQUIRED: two to four plain sentences to the member about what this month is built around, matching what you planned.",
      "- Never pick a primary_lift or skill_focus the member's file lists under Movements not to program.",
    ].join("\n"),
  },
  audits: {
    runSkeleton: runSkeletonAudits,
    formatSkeletonViolationsForRetry,
    summarizeSkeleton: summarizeSkeletonAuditRun,
  },
  recovery: {
    clampLoadSanity,
    attachBenchmarks: attachBenchmarksToWriterOutput,
  },
  safety: {
    review: reviewSafety,
  },
  finish: {
    stripInternalMarkers,
    enforceNoLabelOnCoachedBlocks,
  },
  scaling: {
    // Exact display-name → 1RM lift key (the audit's canonical map). Movements
    // not in this map get no basis_lift — never a substring-guessed wrong lift.
    displayToLiftKey: DISPLAY_TO_LIFT_KEY,
    // Barbell plate math: 2.5 kg / 5 lb rounding.
    loadIncrement: (unit) => (unit === "kg" ? 2.5 : 5),
  },
};
