/**
 * strength-plan_test.ts — the strength block is planned from the athlete's
 * own lifts and goal, with the reference comparisons as plain facts, not from
 * the coach state's ranking (founder, 2026-11-28).
 */
import { assert, assertEquals } from "jsr:@std/assert";
import { standingLine, standingsText, STANDINGS_TITLE } from "./standings.ts";
import { BUILDER_SECTIONS, COACH_SECTIONS } from "./member-record-text.ts";
import { plannerDocument } from "./planner-inputs.ts";
import { buildTrainingDesignInput } from "./training-design-input.ts";
import { V3_SKELETON_SYSTEM_PROMPT, V3_SKELETON_SYSTEM_PROMPT_CLASS } from "./v3-skeleton-prompt.ts";
import { checkAllocationInvariants } from "./training-design-invariants.ts";
import { CROSSFIT_PACK } from "./domain-packs/crossfit/index.ts";
import { auditSkeletonBlocksAccountedFor as machineRowM8 } from "./v3-skeleton-audits.ts";
import { buildEmitSkeletonTool } from "./v3-output-schema.ts";
import { BLOCK_TYPES } from "./v2-output-schema.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

const TDI: Any = {
  priorities: [
    { focus: "upper_body_pressing", rank: 1, confidence: "medium" },
    { focus: "aerobic_capacity", rank: 2, confidence: "medium" },
    { focus: "gymnastics_pulling", rank: 3, confidence: "medium" },
    { focus: "powerlifting_strength", rank: 4, confidence: "medium" },
  ],
  maintain: ["olympic_lifting", "midline", "mixed_modal_conditioning"],
  deprioritize: ["posterior_chain", "skill_coordination", "anaerobic_capacity"],
  recovery_stance: "conservative", strength_emphasis: "absolute_strength",
  days_per_week: 5, equipment: {}, do_not_program: [], vocabulary: [], lifts: {},
};

// What a gym owner's settings look like (a group class). An individual
// program's planner input holds none of the first five.
const CLASS_TDI: Any = TDI;
const MEMBER_TDI = buildTrainingDesignInput({
  days_per_week: 5, session_length_minutes: 60, equipment: {}, do_not_program: [], vocabulary: [], lifts: {}, previous_cycle: null,
});

Deno.test("an individual program's planner input holds the member's training constraints and nothing from the evaluation", () => {
  assertEquals(Object.keys(MEMBER_TDI).sort(), ["days_per_week", "do_not_program", "equipment", "lifts", "previous_cycle", "session_length_minutes", "vocabulary"]);
  const src = Deno.readTextFileSync(new URL("./training-design-input.ts", import.meta.url));
  for (const gone of ["coachState", "dedicated_cardio", "cardio_allowed", "coach_state_version"]) assert(!src.includes(gone), `${gone} is still in the planner input`);
  // The build hands the planner the member's file and never the evaluation.
  const gen = Deno.readTextFileSync(new URL("../generate-program-v3/index.ts", import.meta.url));
  assert(gen.includes("plannerDocument(memberFileFor(rs), rs.payload!, plannerArticles)"));
  assert(gen.includes("const trainingDesignInput = plannerInputFor(payloadForBuild);"));
  for (const gone of ["tdiForPlanner", "rs.coachState", "stripCardioBlocks", "auditCardioPlan", "cardioAllowed", "user_entitlements"]) assert(!gen.includes(gone), `the build still has ${gone}`);
  // No build makes a coach state (2026-12-03) or asks for a month in review (2026-12-08).
  assert(!gen.includes("generateAndPersistCoachState"));
  assert(!gen.includes("askForMonthReview"));
});

Deno.test("a reference comparison is stated as a plain fact, for a strong lift as well as a weak one", () => {
  assertEquals(standingLine("bench_to_bodyweight", { value: 1.111, threshold: 1.46, target_estimate: 330 }, "lbs"),
    "- bench ÷ bodyweight: 1.11 against a standard of 1.46 (reached at about 330 lbs) — 24% under the standard");
  assertEquals(standingLine("deadlift_to_bodyweight", { value: 2.378, threshold: 2.5, target_estimate: 565 }, "lbs"),
    "- deadlift ÷ bodyweight: 2.38 against a standard of 2.50 (reached at about 565 lbs) — 5% under the standard");
  assertEquals(standingLine("overhead_squat_to_snatch", { value: 1.085, threshold: 0.95 }, "kg"),
    "- overhead squat ÷ snatch: 1.08 against a standard of 0.95 — 14% over the standard");
  assertEquals(standingLine("x", { value: null, threshold: 1 }, "lbs"), "");
  assertEquals(standingLine("x", null, "lbs"), "");
});

Deno.test("the value that meets the standard is given only on a line that is under it", () => {
  // Founder, 2026-12-09: on a line that was over, an AI read the figure as a
  // target for the other lift on the line.
  const t = { target_estimate: 150 };
  assert(standingLine("snatch_to_power_snatch", { value: 1.0, threshold: 1.05, ...t }, "lbs").includes("(reached at about 150 lbs)"));
  assertEquals(standingLine("snatch_to_power_snatch", { value: 1.21, threshold: 1.05, ...t }, "lbs"),
    "- snatch ÷ power snatch: 1.21 against a standard of 1.05 — 15% over the standard");
  assertEquals(standingLine("snatch_to_power_snatch", { value: 1.05, threshold: 1.05, ...t }, "lbs"),
    "- snatch ÷ power snatch: 1.05 against a standard of 1.05 — level with the standard");
});

const ROW: Any = {
  age: 51, gender: "male", units: "lbs", bodyweight: 200, height: 70,
  lifts: {
    back_squat: 300, front_squat: 250, deadlift: 400, snatch: 150, clean_and_jerk: 200, overhead_squat: 140,
    press: 120, bench_press: 220, power_snatch: 140, power_clean: 180, clean: 205, jerk: 210, push_press: 160, push_jerk: null,
  },
  skills: {}, conditioning: { "2k_row": "7:30", "5k_row": "20:00", "1_mile_run": "6:45", "5k_run": "22:30", "10min_bike_cals": 180 }, equipment: {},
};

Deno.test("where their numbers stand: every comparison the member's numbers allow, in one section of the member's text", () => {
  const lines = standingsText(ROW).split("\n");
  // Eleven lift against lift, four against bodyweight, two paces held over distance, the bike test.
  assertEquals(lines.length, 18);
  for (const name of [
    "snatch ÷ back squat", "clean jerk ÷ back squat", "snatch ÷ clean jerk", "front squat ÷ back squat", "overhead squat ÷ snatch", "deadlift ÷ back squat",
    "jerk ÷ clean", "snatch ÷ power snatch", "clean ÷ power clean", "push press ÷ press", "jerk ÷ push press",
    "back squat ÷ bodyweight", "deadlift ÷ bodyweight", "press ÷ bodyweight", "bench ÷ bodyweight",
    "row 2k ÷ 5k retention", "run mile ÷ 5k retention", "10 min bike calories ÷ bodyweight",
  ]) assertEquals(lines.filter((l) => l.startsWith(`- ${name}: `)).length, 1, name);
  assert(lines.includes("- 10 min bike calories ÷ bodyweight: 0.90 against a standard of 1.00 — 10% under the standard"));
  // Facts only: no label and no ranking from code.
  for (const label of ["well_below", "position", "priority", "at the bar", "weak", "strength"]) assert(!standingsText(ROW).includes(label), label);
  // A line is written when both of its numbers are entered, and not otherwise.
  const few = standingsText({ ...ROW, bodyweight: null, lifts: { back_squat: 300, deadlift: 400 }, conditioning: {} }).split("\n");
  assertEquals(few, ["- deadlift ÷ back squat: 1.33 against a standard of 1.30 — 3% over the standard"]);
  assertEquals(standingsText({ ...ROW, bodyweight: null, lifts: {}, conditioning: {} }), "");
  assertEquals(standingsText(null), "");
  // Every reader of the member's text reads the section, straight after the profile.
  assertEquals(BUILDER_SECTIONS.slice(0, 2), ["profile", "standings"]);
  assertEquals(COACH_SECTIONS.slice(0, 2), ["profile", "standings"]);
  assert(STANDINGS_TITLE.startsWith("WHERE THEIR NUMBERS STAND"));
});

Deno.test("a pace line is written from whatever times were entered: no range check leaves one out", () => {
  // Founder, 2026-12-09. Until then a ratio outside 0.5 to 1.15 was dropped.
  const text = standingsText({ ...ROW, conditioning: { "2k_row": "9:00", "5k_row": "18:00" } });
  assert(text.includes("- row 2k ÷ 5k retention: 1.25 against a standard of 0.95 — 32% over the standard"));
  const src = Deno.readTextFileSync(new URL("./athlete-model.ts", import.meta.url));
  assert(!src.includes("plausible"));
});

Deno.test("the planner's document is the member's file, the skills section and the article: no lifts block, nothing from the evaluation", () => {
  const payload: Any = { lifts: { back_squat: 400 }, skills: { "L-Sit": "beginner" }, equipment: {}, basics: { units: "lbs" }, athlete_model: { normative: { snatch_to_back_squat: { value: 0.5, threshold: 0.6 } } }, training_context: { goal_text: "g" } };
  const doc = plannerDocument("THE FILE TEXT", payload, "ARTICLE");
  assert(doc.startsWith("=== THE MEMBER'S FILE ===\nTHE FILE TEXT"));
  assert(doc.includes("=== HOW TO READ THE MEMBER'S FILE ==="));
  assert(doc.indexOf("ATHLETE'S SKILLS") > doc.indexOf("THE FILE TEXT"));
  assert(doc.endsWith("ARTICLE"));
  // Where each lift stands is in the file. It is not sent a second time.
  for (const gone of ["ATHLETE'S LIFTS", "against a standard of", "No max entered for", "Their maxes"]) assert(!doc.includes(gone), `the planner is still sent "${gone}" beside the file`);
  for (const gone of ["COACH STATE", '"focus"', "priorities", "deprioritize", "recovery_stance"]) assert(!doc.includes(gone), `the planner is still sent ${gone}`);
  const src = Deno.readTextFileSync(new URL("./planner-inputs.ts", import.meta.url));
  assert(!src.includes("coach-state"));
  assert(!src.includes("buildLiftsBrief"));
});

Deno.test("the individual planner decides the month from the member's file; the class planner still allocates the owner's settings", () => {
  const p = V3_SKELETON_SYSTEM_PROMPT;
  for (const want of [
    "YOU DECIDE WHAT THE MONTH IS BUILT AROUND — FROM THE FILE",
    "Nobody has ranked this member's needs for you, and there is no list of priorities to allocate.",
    "What the member asked for comes first: their goal in their own words, and what they have asked the coach to keep.",
    "Add no injury, limit or need the file does not show.",
    "THE STRENGTH BLOCK — FROM THE ATHLETE'S OWN LIFTS",
    "Two things matter most, and both matter: a lift or a kind of lifting the athlete named in their goal, and a lift that is a real weakness for them.",
    "Read the comparisons as facts to weigh, not as a ranking to follow.",
    "never drop a lift because it is strong",
    "No lift family is left out of a month",
    "THE ARC OF THE MONTH — YOURS TO DECIDE, FROM THE FILE",
    "for_the_member: REQUIRED.",
    "It must match what you actually planned.",
    "STRENGTH PRESCRIPTION — VOLUME OVER INTENSITY",
  ]) assert(p.includes(want), want);
  for (const gone of [
    "STRENGTH EMPHASIS — how to bias", "strength_emphasis", "MAINTAIN PRIMARIES", "absolute_strength", "olympic_lifting · powerlifting_strength",
    "RECOVERY STANCE", "recovery_stance", "COACH STATE", "ALLOCATE", "deprioritize", "maintain:", "block_intents", "source_priority_rank", "TrainingDesignInput", "FIXED",
  ]) assert(!p.includes(gone), `individual planner still says "${gone}"`);
  const c = V3_SKELETON_SYSTEM_PROMPT_CLASS;
  assert(c.includes("STRENGTH EMPHASIS — how to bias the strength block") && c.includes("MAINTAIN PRIMARIES") && c.includes("RECOVERY STANCE — shape the arc") && c.includes("ALLOCATE, DO NOT REINTERPRET"));
  assert(!c.includes("YOURS TO DECIDE") && !c.includes("THE MEMBER'S FILE"));
  const recap = CROSSFIT_PACK.writer.skeletonRuleRecap(5, { days_per_week: 5 } as Any);
  assert(recap.includes("You choose each strength day's lift from the member's file: their maxes and WHERE THEIR NUMBERS STAND."));
  assert(p.includes("a lift not listed among their 1RM lifts has no max"));
  for (const gone of ["ATHLETE'S LIFTS"]) assert(!p.includes(gone) && !recap.includes(gone), `the planner is still told of "${gone}"`);
  assert(recap.includes("month_plan.for_the_member is REQUIRED"));
  for (const gone of ["priorities/maintain/deprioritize", "block_intents", "DEDICATED CARDIO"]) assert(!recap.includes(gone), `the recap still says ${gone}`);
});

Deno.test("no plan is offered a cardio block: not in the instructions, not on the form", () => {
  for (const text of [V3_SKELETON_SYSTEM_PROMPT, V3_SKELETON_SYSTEM_PROMPT_CLASS]) {
    assert(!text.includes("· cardio ·") && !text.includes("ONLY when authorized") && !text.includes("dedicated_cardio"));
  }
  assert(V3_SKELETON_SYSTEM_PROMPT.includes("No day contains a standalone cardio block, for any member, whatever the file says."));
  assert(CROSSFIT_PACK.writer.skeletonRuleRecap(5, { days_per_week: 5 } as Any).includes("NO cardio block on any day"));
  for (const kind of ["individual", "class"] as const) {
    const day = (buildEmitSkeletonTool(5, kind).input_schema as Any).properties.weeks.items.properties.days.items.properties;
    assert(!day.block_types.items.enum.includes("cardio"), `${kind} form offers cardio`);
    assert(day.block_types.items.enum.includes("metcon"));
  }
  // A week of a month planned earlier with cardio is still written: the week form keeps the type.
  assert(BLOCK_TYPES.includes("cardio" as Any));
});

Deno.test("the individual plan form has no area tags and requires the planner's words to the member; the class form is as it was", () => {
  const ind = buildEmitSkeletonTool(5, "individual").input_schema as Any;
  const indDay = ind.properties.weeks.items.properties.days.items;
  assertEquals("block_intents" in indDay.properties, false);
  assertEquals(indDay.required, ["day_num", "day_intent", "block_types"]);
  assert(ind.properties.month_plan.required.includes("for_the_member"));
  assert(ind.properties.month_plan.properties.for_the_member.description.includes("Written TO the member"));
  const cls = buildEmitSkeletonTool(5, "class").input_schema as Any;
  const clsDay = cls.properties.weeks.items.properties.days.items;
  assert("block_intents" in clsDay.properties && clsDay.required.includes("block_intents"));
  assertEquals("for_the_member" in cls.properties.month_plan.properties, false);
  // The default is the individual form.
  assertEquals(JSON.stringify(buildEmitSkeletonTool(5)), JSON.stringify(buildEmitSkeletonTool(5, "individual")));
});

Deno.test("only a class plan is checked against a list: the gym owner's settings", () => {
  const day = (n: number) => ({
    day_num: n, day_intent: "x", block_types: ["warm-up", "skills", "strength", "accessory", "metcon", "cool-down"],
    primary_lift: "Snatch", strength_scheme: "5x2 @75%", skill_names: ["Muscle-Ups"], skill_focus: "transitions", metcon_time_domain: "short",
  });
  const plan: Any = { weeks: [{ week_num: 1, weekly_intent: "build", days: [day(1), day(2), day(3)] }] };
  // The owner's settings still bind a class plan.
  assert(checkAllocationInvariants(CLASS_TDI, plan).violations.some((v) => v.includes("upper_body_pressing")));
  // The individual plan checks do not run the list check at all.
  const audits = Deno.readTextFileSync(new URL("./v3-skeleton-audits.ts", import.meta.url));
  const run = audits.slice(audits.indexOf("export function runSkeletonAudits("));
  assert(!run.slice(0, run.indexOf("export function formatSkeletonViolationsForRetry")).includes("auditSkeletonAllocation("));
});

Deno.test("an individual plan with no area tags passes EVERY hard plan check; a block nothing accounts for is still caught", () => {
  const day = (n: number, extra: Any = {}) => ({
    day_num: n, day_intent: "day intent text", block_types: ["warm-up", "skills", "strength", "accessory", "metcon", "cool-down"],
    primary_lift: ["Snatch", "Bench Press", "Back Squat", "Clean and Jerk", "Deadlift"][n - 1], strength_scheme: "5x2 @75%",
    skill_names: ["Muscle-Ups"], skill_focus: "transition drills", accessory_focus: "the day's lift: upper back", metcon_time_domain: ["short", "medium", "long", "medium", "long"][n - 1],
    ...extra,
  });
  const plan = (days: Any[]): Any => ({
    month_plan: { weekly_intent: ["build", "build", "build", "deload"], strength_progression: "Snatch: 5x2 @75% → 5x2 @78% → 5x1 @82% → deload", deload_placement: "Week 4", programming_priorities: "x", for_the_member: "This month is built around your lifts." },
    weeks: [1, 2, 3, 4].map((w) => ({ week_num: w, weekly_intent: w === 4 ? "deload" : "build", days })),
  });
  const good = CROSSFIT_PACK.audits.runSkeleton({ skeleton: plan([1, 2, 3, 4, 5].map((n) => day(n))), daysPerWeek: 5, trainingDesignInput: MEMBER_TDI });
  assertEquals(good.failures.map((f: Any) => [f.rule, f.violations[0]]), []);
  assertEquals(good.all.some((r: Any) => r.rule === "allocation_intent" || r.rule === "machine_row_m4"), false);
  // A skills block that names no skill is still caught.
  const bad = CROSSFIT_PACK.audits.runSkeleton({ skeleton: plan([1, 2, 3, 4, 5].map((n) => day(n, n === 3 ? { skill_names: [] } : {}))), daysPerWeek: 5, trainingDesignInput: MEMBER_TDI });
  const m8 = bad.failures.find((f: Any) => f.rule === "blocks_accounted_for");
  assert(m8 && m8.violations.every((v: string) => v.includes('declares "skills" but nothing says what it is for')));
  assertEquals(m8!.violations.length, 4);
});

// ── Accessory supports the strength work (founder, 2026-11-28) ──

Deno.test("the planner names the lift each accessory block supports, and gymnastics skill work leaves accessory", async () => {
  const p = V3_SKELETON_SYSTEM_PROMPT;
  for (const want of [
    "THE ACCESSORY BLOCK — IT SUPPORTS THE STRENGTH WORK",
    "Set accessory_focus on every day that has an accessory block",
    "It supports that day's lift, or another lift you are building this cycle",
    "Gymnastics skill work belongs in the skills block, not here. Midline work is allowed in both.",
  ]) assert(p.includes(want), want);
  assert(!p.includes("The accessory block complements the day's primary lift + supports the priorities."));
  assert(!V3_SKELETON_SYSTEM_PROMPT_CLASS.includes("THE ACCESSORY BLOCK — IT SUPPORTS"));
  const { V2_GENERATE_PROGRAM_SYSTEM_PROMPT: w } = await import("./v2-system-prompt.ts");
  assert(w.includes("Accessory SUPPORTS THE STRENGTH WORK. The skeleton's accessory_focus names the lift the block supports"));
  assert(w.includes("Gymnastics skill work (pull-up, muscle-up, handstand, dip and rope skills) belongs in the Skills block, not here."));
  assert(w.includes("Midline work is allowed here as well as in Skills"));
  assert(!w.includes("Don't re-derive the athlete's gaps here"));
  assert(!w.includes("Skills-style accessory"));
  const { buildEmitSkeletonTool } = await import("./v3-output-schema.ts");
  const day = (buildEmitSkeletonTool(5).input_schema as Any).properties.weeks.items.properties.days.items.properties;
  assertEquals(day.accessory_focus.type, "string");
});

Deno.test("an accessory block is accounted for by its accessory_focus; with neither a tag nor the field it is caught", () => {
  const day = (extra: Any = {}) => ({
    day_num: 1, day_intent: "day intent text", block_types: ["warm-up", "skills", "strength", "accessory", "metcon", "cool-down"],
    primary_lift: "Deadlift", strength_scheme: "4x4 @75%", skill_names: ["L-Sit"], skill_focus: "holds", metcon_time_domain: "short",
    accessory_focus: "Supports the deadlift: hamstrings",
    ...extra,
  });
  const plan = (d: Any): Any => ({ weeks: [{ week_num: 1, weekly_intent: "build", days: [d] }] });
  assertEquals(machineRowM8(plan(day())).violations, []);
  const r = machineRowM8(plan(day({ accessory_focus: "  " })));
  assertEquals(r.violations.length, 1);
  assert(r.violations[0].includes('declares "accessory" but nothing says what it is for'));
});

Deno.test("what the accessory block supports reaches the composer, the stored block and the dry-run text; the writer reads the lifts from the file", async () => {
  const { deriveMetconSlots } = await import("./metcon-composer.ts");
  const { planForBlock } = await import("./metcon-dry-run-text.ts");
  const d: Any = {
    day_num: 1, block_types: ["strength", "accessory", "metcon"], primary_lift: "Deadlift", metcon_time_domain: "short",
    accessory_focus: "Supports the deadlift: hamstrings", block_intents: [{ block_type: "accessory", focus: "posterior_chain", purpose: "support" }],
  };
  const [slot] = deriveMetconSlots({ weeks: [{ week_num: 1, weekly_intent: "build", days: [d] }] } as Any);
  assertEquals(slot.day_context.accessory_focuses, ["Supports the deadlift: hamstrings"]);
  // A month planned before the field: the old tag is still passed on.
  const [old] = deriveMetconSlots({ weeks: [{ week_num: 1, weekly_intent: "build", days: [{ ...d, accessory_focus: undefined }] }] } as Any);
  assertEquals(old.day_context.accessory_focuses, ["posterior_chain"]);
  assert(planForBlock(d, "accessory").startsWith("Supports the deadlift: hamstrings"));
  const read = (rel: string) => Deno.readTextFileSync(new URL(rel, import.meta.url));
  assert(read("./save-program-v3.ts").includes("if (daySkel.accessory_focus) base.focus = daySkel.accessory_focus;"));
  const pipe = read("./engine/pipeline.ts");
  // Where each lift stands is in the member's file: the week writer is not sent it a second time.
  for (const gone of ["liftsBlock", "buildLiftsBrief", "ATHLETE'S LIFTS"]) assert(!pipe.includes(gone), `the week writer still has ${gone}`);
  assert(read("./v2-system-prompt.ts").includes("When the member's file has WHERE THEIR NUMBERS STAND, read it to see where this athlete's weak link in that lift is."));
});
