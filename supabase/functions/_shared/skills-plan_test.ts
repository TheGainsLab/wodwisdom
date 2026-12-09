/**
 * skills-plan_test.ts — the skills block is planned from the athlete's own
 * skill ratings, not from the coach state's skill areas (founder, 2026-11-28).
 */
import { assert, assertEquals } from "jsr:@std/assert";
import {
  auditSkeletonSkillNames,
  MAINSITE_SKILL_FREQUENCY,
  PLAN_SKILL_OPTIONS,
  SKILLS_PLANNING_REFERENCE,
} from "./skills-plan.ts";
import { planCounts, plannerDocument } from "./planner-inputs.ts";
import { V3_SKELETON_SYSTEM_PROMPT, V3_SKELETON_SYSTEM_PROMPT_CLASS } from "./v3-skeleton-prompt.ts";
import { weekWriterSystemPrompt } from "./v2-system-prompt.ts";
import { buildEmitSkeletonTool } from "./v3-output-schema.ts";
import { CROSSFIT_PACK } from "./domain-packs/crossfit/index.ts";
import { deriveMetconSlots } from "./metcon-composer.ts";
import { planForBlock } from "./metcon-dry-run-text.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const read = (rel: string) => Deno.readTextFileSync(new URL(rel, import.meta.url));

Deno.test("the planner's instructions say what each rating means and how often each skill appears; nothing about the member is beside their file", () => {
  for (const want of [
    "  - none: can't do it yet",
    "  - beginner: small sets only, not consistent",
    "  - intermediate: can do it comfortably in workouts",
    "  - advanced: big unbroken sets even under fatigue",
    "Pull-Ups 1653 · HSPU 491 · Double-Unders 400",
    '"Pull-Ups" covers the Kipping Pull-Ups and Butterfly Pull-Ups ratings.',
  ]) {
    assert(SKILLS_PLANNING_REFERENCE.includes(want), want);
    assert(V3_SKELETON_SYSTEM_PROMPT.includes(want), `the planner's instructions are missing: ${want}`);
  }
  // The member's ratings, goal and equipment are in their file and are not sent again.
  const doc = plannerDocument("THE FILE TEXT", "ARTICLE");
  for (const gone of ["ATHLETE'S SKILLS", "Their goal, in their own words", "Equipment they do NOT have", "Their own rating of each skill"]) assert(!doc.includes(gone), gone);
  for (const gone of ["ATHLETE'S SKILLS", "previous_cycle", "TRAINING DESIGN INPUT", "days_per_week", "do_not_program"]) assert(!V3_SKELETON_SYSTEM_PROMPT.includes(gone), `the planner is still told about ${gone}`);
  assert(!read("./skills-plan.ts").includes("buildSkillsBrief"));
});

Deno.test("a skills day names one or two skills from a fixed list; kipping and butterfly are not on it, midline is", () => {
  const day = (buildEmitSkeletonTool(5).input_schema as Any).properties.weeks.items.properties.days.items.properties;
  assertEquals(day.skill_names.maxItems, 2);
  assertEquals(day.skill_names.minItems, 1);
  assertEquals(day.skill_names.items.enum, [...PLAN_SKILL_OPTIONS]);
  for (const gone of ["Kipping Pull-Ups", "Butterfly Pull-Ups", "gymnastics_pulling"]) assert(!(PLAN_SKILL_OPTIONS as readonly string[]).includes(gone), gone);
  for (const on of ["Pull-Ups", "Strict Pull-Ups", "Chest-to-Bar Pull-Ups", "Midline", "L-Sit", "Double-Unders"]) assert((PLAN_SKILL_OPTIONS as readonly string[]).includes(on), on);
  assertEquals(PLAN_SKILL_OPTIONS.length, 20);
  // Every skill with a main site count is one the planner can name.
  for (const [s] of MAINSITE_SKILL_FREQUENCY) assert((PLAN_SKILL_OPTIONS as readonly string[]).includes(s), s);
});

Deno.test("the individual planner decides skills itself; the class planner text is unchanged", () => {
  const p = V3_SKELETON_SYSTEM_PROMPT;
  for (const want of [
    "THE SKILLS BLOCK — FROM THE ATHLETE'S OWN RATINGS",
    "Two things matter most, and both matter: a skill the athlete named in their goal, and a skill they rated low.",
    "How often a skill comes up in the sport is a third consideration",
    "ONE or TWO skills from the list",
    "Never plan a skill that needs equipment the athlete does not have.",
    "No barbell work in the skills block, ever.",
  ]) assert(p.includes(want), want);
  for (const gone of ["SKILLS BLOCK — DEVELOP vs MAINTAIN", "gymnastics_pulling", "dedicated skill emphases", "a short skill EMOM", "block_intents"]) {
    assert(!p.includes(gone), `individual planner still says "${gone}"`);
  }
  assert(V3_SKELETON_SYSTEM_PROMPT_CLASS.includes("SKILLS BLOCK — DEVELOP vs MAINTAIN"));
  assert(!V3_SKELETON_SYSTEM_PROMPT_CLASS.includes("YOURS TO DECIDE"));
  const recap = CROSSFIT_PACK.writer.skeletonRuleRecap(5, { days_per_week: 5 } as Any);
  assert(recap.includes("Every day with a skills block sets skill_names"));
});

const day = (n: number, extra: Any = {}) => ({
  day_num: n, day_intent: "x", block_types: ["warm-up", "skills", "strength", "accessory", "metcon", "cool-down"],
  primary_lift: "Bench Press", strength_scheme: "5x5 @75%", skill_focus: "transition drills", metcon_time_domain: ["short", "medium", "long"][(n - 1) % 3],
  block_intents: [
    { block_type: "strength", focus: "upper_body_pressing", purpose: "develop", source_priority_rank: 1 },
    { block_type: "metcon", focus: "aerobic_capacity", purpose: "develop", source_priority_rank: 2 },
    { block_type: "accessory", focus: "powerlifting_strength", purpose: "develop", source_priority_rank: 4 },
  ],
  ...extra,
});

Deno.test("a skills day that names no skill, too many, or one off the list goes back to the planner once with the metcon mix", () => {
  const plan: Any = { weeks: [
    { week_num: 1, weekly_intent: "build", days: [day(1, { skill_names: ["Muscle-Ups"] }), day(2), day(3, { skill_names: ["Gymnastics pulling"] })] },
    { week_num: 2, weekly_intent: "build", days: [day(1, { skill_names: ["L-Sit", "HSPU", "Pistols"], metcon_time_domain: "long" }), day(2, { skill_names: ["HSPU"], metcon_time_domain: "short" }), { day_num: 3, block_types: ["active-recovery"] }] },
  ] };
  const lines = auditSkeletonSkillNames(plan);
  assertEquals(lines.length, 3);
  assert(lines[0].startsWith("Week 1 Day 2: the skills block names no skill"));
  assert(lines[1].includes("not on the list (Gymnastics pulling)"));
  assert(lines[2].includes("has 3 skills"));
  assertEquals(auditSkeletonSkillNames(plan, 2).length, 1); // a re-plan counts only the re-planned weeks
  const counts = planCounts(plan);
  assertEquals(counts.passed, false);
  assert(counts.violations.some((v) => v.includes("names no skill")));
  const gen = read("../generate-program-v3/index.ts");
  assert(gen.includes("let mix = planCounts(skeleton, o.fromWeek);"));
  assert(gen.includes("const intentDocument = plannerDocument(memberFileFor(rs), plannerArticles);"));
});

Deno.test("the named skills reach the writer, the composer, the stored block and the dry-run text", () => {
  const w = weekWriterSystemPrompt("lbs");
  assert(w.includes("skill_names (the one or two skills, when present)"));
  assert(w.includes("a skill rated none gets progressions toward it and never the movement itself"));
  assert(w.includes("When the skeleton names two skills, the block trains both."));
  assert(!w.includes("Skills block content follows the skeleton's role tag"));
  const [slot] = deriveMetconSlots({ weeks: [{ week_num: 1, weekly_intent: "build", days: [day(1, { skill_names: ["Muscle-Ups", "L-Sit"] })] }] } as Any);
  assertEquals(slot.day_context.skill_names, ["Muscle-Ups", "L-Sit"]);
  assert(read("./save-program-v3.ts").includes("base.skills = daySkel.skill_names;"));
  assertEquals(planForBlock(day(1, { skill_names: ["Muscle-Ups", "L-Sit"] }), "skills"), "skills: Muscle-Ups + L-Sit · transition drills");
});
