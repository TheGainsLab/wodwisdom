/**
 * skills-plan.ts — how the SKILLS block is planned (founder, 2026-11-28).
 *
 * Before: the coach state reduced the athlete's 20 skill ratings to four
 * broad areas (gymnastics pulling, gymnastics pressing, midline, skill
 * coordination), marked each develop / maintain / set aside, and the planner
 * could only work inside that. Measured on 31 members' latest month: 18 had
 * one or two skill areas for the whole month, a set-aside area got no skills
 * time at all, and 404 low-rated skills drew 29 direct lines. Founder: "the
 * coach state worked against the athlete."
 *
 * Now, for individual programs:
 *   - the planner is NOT given the four skill areas in any list (develop,
 *     maintain or set aside), so no skill is switched off;
 *   - it reads the athlete's own rating of every skill, their goal in their
 *     own words and their equipment in the member's file, and its
 *     instructions say what each rating means and how often each skill
 *     appears on the CrossFit main site;
 *   - it decides each day's skills itself. Two things matter most: a skill
 *     named in the goal and a skill rated low. Frequency is a third
 *     consideration;
 *   - each skills day NAMES its skills in a typed field (skill_names: one or
 *     two, from PLAN_SKILL_OPTIONS). The form accepts nothing else, so a
 *     broad area cannot be written there.
 *
 * Unchanged: a skills block on every training day, no barbell work in it,
 * and the writer picks the drills and the dose from the rating.
 *
 * NO EXAMPLES of an athlete here (founder, 2026-11-26). Pure, no IO.
 */

import { SKILL_RATING_MEANINGS } from "./conditioning-definitions.ts";

/**
 * What a skills day may name. The profile's skills, with two differences:
 * kipping and butterfly pull-ups are one option, "Pull-Ups" (we do not use
 * those words in a plan), and "Midline" stands for general midline work
 * (allowed for now; it may move to the accessory block).
 */
export const PLAN_SKILL_OPTIONS = [
  "Pull-Ups",
  "Strict Pull-Ups",
  "Chest-to-Bar Pull-Ups",
  "Muscle-Ups",
  "Bar Muscle-Ups",
  "Strict Ring Muscle-Ups",
  "Ring Dips",
  "HSPU",
  "Strict HSPU",
  "Deficit HSPU",
  "Wall-Facing HSPU",
  "Handstand Walk",
  "Toes-to-Bar",
  "GHD Sit-Ups",
  "L-Sit",
  "Rope Climbs",
  "Legless Rope Climbs",
  "Double-Unders",
  "Pistols",
  "Midline",
] as const;
export type PlanSkill = typeof PLAN_SKILL_OPTIONS[number];

/**
 * How many of the 6,684 CrossFit main site workouts (2001-2025) contain each
 * skill. Counted 2026-11-28 from the library; the order is reliable, the
 * numbers approximate (the page text includes scaling notes). The main site
 * does not say "kipping" or "butterfly": those are inside Pull-Ups.
 */
export const MAINSITE_SKILL_FREQUENCY: Array<[PlanSkill, number]> = [
  ["Pull-Ups", 1653],
  ["HSPU", 491],
  ["Double-Unders", 400],
  ["Muscle-Ups", 381],
  ["Toes-to-Bar", 328],
  ["Rope Climbs", 319],
  ["GHD Sit-Ups", 262],
  ["L-Sit", 233],
  ["Ring Dips", 229],
  ["Strict Pull-Ups", 185],
  ["Chest-to-Bar Pull-Ups", 173],
  ["Pistols", 159],
  ["Handstand Walk", 105],
  ["Bar Muscle-Ups", 74],
  ["Strict HSPU", 64],
  ["Legless Rope Climbs", 55],
  ["Strict Ring Muscle-Ups", 38],
  ["Deficit HSPU", 22],
  ["Wall-Facing HSPU", 8],
];

/**
 * For the planner's instructions: what each rating means and how often each
 * skill appears on the main site. Nothing here is about a member: their
 * ratings, goal and equipment are in their file.
 */
export const SKILLS_PLANNING_REFERENCE = [
  "What each rating means, in the wording of the athlete's profile (a rating belongs to that ONE skill and says nothing about any other):",
  ...(Object.entries(SKILL_RATING_MEANINGS) as Array<[string, string]>).map(([r, m]) => `  - ${r}: ${m}`),
  'On the skill list, "Pull-Ups" covers the Kipping Pull-Ups and Butterfly Pull-Ups ratings.',
  "How often each skill appears on the CrossFit main site (workouts containing it, of 6,684):",
  "  " + MAINSITE_SKILL_FREQUENCY.map(([s, n]) => `${s} ${n}`).join(" · "),
].join("\n");

interface SkillsDay { day_num: number; block_types?: string[]; skill_names?: unknown }
/** Skills days that name no skill, or name something off the list. One line
 *  each. Sent back to the planner once with the metcon mix; never fails a job. */
export function auditSkeletonSkillNames(
  skeleton: { weeks?: Array<{ week_num: number; days?: SkillsDay[] }> },
  fromWeek = 1,
): string[] {
  const out: string[] = [];
  for (const wk of skeleton.weeks ?? []) {
    if (wk.week_num < fromWeek) continue;
    for (const d of wk.days ?? []) {
      if (!(d.block_types ?? []).includes("skills")) continue;
      const names = Array.isArray(d.skill_names) ? d.skill_names : [];
      const bad = names.filter((n) => !(PLAN_SKILL_OPTIONS as readonly unknown[]).includes(n));
      if (names.length === 0) {
        out.push(`Week ${wk.week_num} Day ${d.day_num}: the skills block names no skill — set skill_names (one or two skills from the list).`);
      } else if (names.length > 2) {
        out.push(`Week ${wk.week_num} Day ${d.day_num}: skill_names has ${names.length} skills — one or two.`);
      } else if (bad.length) {
        out.push(`Week ${wk.week_num} Day ${d.day_num}: skill_names has a value that is not on the list (${bad.join(", ")}).`);
      }
    }
  }
  return out;
}
