/**
 * stage3-machine-rows.ts — two checks of a plan against ITSELF, run on every
 * plan by runSkeletonAudits (v3-skeleton-audits.ts):
 *
 *   M6  the plan text promises a progression for a lift no day programs.
 *   M8  a strength, skills, accessory or metcon block nothing says the
 *       purpose of.
 *
 * REMOVED 2026-12-01: rows M2 to M5 and their runner. They compared a plan
 * with the evaluation's ranked lists (develop / maintain / set aside), which
 * an individual plan no longer receives; M4 was the only one a build ran, and
 * the runner had no caller outside its own tests. Pure, no IO.
 */

import { FOCUS_BEARING_BLOCK_TYPES, type SkeletonOutput } from "./v3-output-schema.ts";

export type MachineRowId = "M6" | "M8";

export interface MachineRowResult {
  id: MachineRowId;
  passed: boolean;
  violations: string[];
  warnings?: string[];
}

const M6_KNOWN_LIFTS = [
  "Clean and Jerk",
  "Overhead Squat",
  "Front Squat",
  "Back Squat",
  "Bench Press",
  "Strict Press",
  "Push Press",
  "Power Snatch",
  "Power Clean",
  "Push Jerk",
  "Split Jerk",
  "Deadlift",
  "Snatch",
  "Clean",
  "Jerk",
  "Press",
  "Thruster",
];

/** M6 — progression truthfulness: every lift the month plan PROMISES a
 *  progression for (a "<Lift>: ..." labeled segment in strength_progression)
 *  must appear as a primary_lift on some day. The plan text may not contradict
 *  the days. Incidental lift mentions inside prose (e.g. "EMOM tech work
 *  (Hang Power Clean variants)") are not promises and are not enforced.
 *
 *  INTENDED exemption (confirmed 2026-08-11): the label must EXACT-match a
 *  known lift, so qualified labels like "Back Squat (maintain touch):" or
 *  "Back Squat maintain touch:" do not count as promises. A maintain touch
 *  may legitimately live in an accessory block rather than as a primary_lift,
 *  so only clean "<Lift>:" dedicated-progression labels are enforced. */
export function machineRowM6(skeleton: SkeletonOutput): MachineRowResult {
  const violations: string[] = [];
  const progression = skeleton.month_plan?.strength_progression ?? "";

  // Promised lifts = segment labels of the form "<Lift>:" at the start of the
  // text or immediately after sentence/segment punctuation.
  const promised = new Set<string>();
  const labelRe = /(?:^|[.;\n]\s*)([A-Za-z][A-Za-z &+/-]{2,40}?):/g;
  for (const m of progression.matchAll(labelRe)) {
    const label = m[1].trim().toLowerCase();
    for (const lift of M6_KNOWN_LIFTS) {
      if (label === lift.toLowerCase()) {
        promised.add(lift);
        break;
      }
    }
  }

  const primaryLifts = [];
  for (const wk of skeleton.weeks ?? []) {
    for (const day of wk.days ?? []) {
      if (day.primary_lift) primaryLifts.push(day.primary_lift.toLowerCase());
    }
  }
  for (const lift of promised) {
    const needle = lift.toLowerCase();
    if (!primaryLifts.some((p) => p.includes(needle))) {
      violations.push(
        `strength_progression promises a "${lift}" progression but no day programs it as a primary_lift.`,
      );
    }
  }
  return { id: "M6", passed: violations.length === 0, violations };
}

/** M8 — every strength, skills, accessory and metcon block a day declares
 *  must say what it is for. A block is accounted for by the planner's own
 *  field for it: the skills block by skill_names, the strength block by
 *  primary_lift, the accessory block by accessory_focus, the metcon by
 *  metcon_time_domain. A group class (and a month planned before those
 *  fields) says it with a block_intents entry instead; either counts. */
export function machineRowM8(skeleton: SkeletonOutput): MachineRowResult {
  const violations: string[] = [];
  const focusBearing = new Set<string>(FOCUS_BEARING_BLOCK_TYPES);
  for (const wk of skeleton.weeks ?? []) {
    for (const day of wk.days ?? []) {
      const intentTypes = new Set((day.block_intents ?? []).map((bi) => bi.block_type));
      const named = (day as { skill_names?: unknown }).skill_names;
      const decided = new Set<string>([
        ...(Array.isArray(named) && named.length > 0 ? ["skills"] : []),
        ...((day.primary_lift ?? "").trim() ? ["strength"] : []),
        ...(((day as { accessory_focus?: string }).accessory_focus ?? "").trim() ? ["accessory"] : []),
        ...(day.metcon_time_domain ? ["metcon"] : []),
      ]);
      for (const bt of day.block_types ?? []) {
        if (focusBearing.has(bt) && !intentTypes.has(bt) && !decided.has(bt)) {
          violations.push(`Week ${wk.week_num} Day ${day.day_num}: block_types declares "${bt}" but nothing says what it is for.`);
        }
      }
    }
  }
  return { id: "M8", passed: violations.length === 0, violations };
}
