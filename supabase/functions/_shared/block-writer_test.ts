/**
 * block-writer_test.ts — the one writer for a single block.
 *
 * Founder, 2026-11-30: "we can't have multiple writers doing different
 * things." These tests hold the block writer to the original writers' own
 * rules and models, not a copy of them.
 */
import { assert, assertEquals } from "jsr:@std/assert";
import {
  BLOCK_WRITER_FRAME,
  blockWriterModel,
  blockWriterRules,
  HOW_TO_READ_THE_FILE,
  THE_REQUEST_AND_THE_FILE,
  blockWriterSystemPrompt,
  buildBlockWriterMessage,
  buildBlockWriterTool,
  roundBarbellWeights,
} from "./block-writer.ts";
import { composedOf, planDayOf } from "./block-writer-context.ts";
import { V2_GENERATE_PROGRAM_SYSTEM_PROMPT } from "./v2-system-prompt.ts";
import { METCON_COMPOSER_SYSTEM_PROMPT } from "./metcon-composer-prompt.ts";
import { MODELS } from "./model-profiles.ts";
import { WRITER_RULE_BARBELL_MAX, WRITER_RULE_MOVEMENT_LIST, WRITER_RULE_ON_BARBELL, WRITER_RULE_WORK } from "./writer-rules.ts";
import type { WriterPayload } from "./build-writer-payload.ts";
import type { BlockPrescription } from "./v2-output-schema.ts";

const read = (rel: string) => Deno.readTextFileSync(new URL(rel, import.meta.url));

Deno.test("a block is written on the model that writes that kind of block in the original program", () => {
  assertEquals(blockWriterModel("metcon"), MODELS.fable); // the composer's
  for (const t of ["strength", "skills", "accessory"]) assertEquals(blockWriterModel(t), Deno.env.get("WEEK_FILL_MODEL") || MODELS.sonnet); // the week writer's
  // Same sources as the original writers, by name.
  assert(read("./compose-metcons.ts").includes("callMetconComposer(inputs, { model: MODELS.fable"));
  assert(read("./engine/pipeline.ts").includes('const WEEK_FILL_MODEL = Deno.env.get("WEEK_FILL_MODEL") || MODEL;'));
});

Deno.test("the block writer reads the original writers' own rules, whole, not a shorter copy", () => {
  const strength = blockWriterSystemPrompt("strength");
  assert(strength.startsWith(V2_GENERATE_PROGRAM_SYSTEM_PROMPT), "the week writer's system prompt, whole and first");
  assert(strength.endsWith(BLOCK_WRITER_FRAME));
  assert(!strength.includes(METCON_COMPOSER_SYSTEM_PROMPT), "only a metcon carries the composer's rules");
  const metcon = blockWriterSystemPrompt("metcon");
  assert(metcon.startsWith(METCON_COMPOSER_SYSTEM_PROMPT), "the composer's system prompt, whole and first");
  assert(metcon.includes(V2_GENERATE_PROGRAM_SYSTEM_PROMPT), "then how a block is written out");
  assert(metcon.endsWith(BLOCK_WRITER_FRAME));
});

Deno.test("the frame: change only what was asked, write it by the same rules, and keep a metcon's purpose line a purpose line", () => {
  for (const must of [
    "you are rewriting ONE block",
    "Leave the rest of the block as it stands",
    "exactly as if you were writing this block for the first time",
    "Start from the composer's stimulus_note in THE COMPOSER'S PIECE and alter only what your rewrite made untrue",
    "It is NEVER a note about what was changed, restored, swapped or replaced",
  ]) assert(BLOCK_WRITER_FRAME.includes(must), must);
});

const payload = {
  basics: { units: "lbs", gender: "male", age: 35, bodyweight: 190 },
  lifts: { back_squat: 300 },
  skills: {},
  conditioning: {},
  equipment: { barbell: true },
  vocabulary: ["Air Squat", "Plank Hold"],
  vocabulary_by_block: { "warm-up": ["Air Squat"], skills: ["L Sit"], strength: ["Back Squat"], accessory: ["Plank Hold"], metcon: ["Air Squat", "Burpee"] },
  training_context: { days_per_week: 5, session_length_minutes: 60, goal_text: "Get stronger", injuries_constraints_text: null, injuries_structured: null, coach_notes: [] },
  athlete_model: null,
} as unknown as WriterPayload;
const block = { block_type: "metcon", scheme_format: { format: "amrap", minutes: 12 }, movements: [{ movement: "Burpee", rep_scheme: [10] }] } as unknown as BlockPrescription;

Deno.test("the per-athlete rules are the very sentences the week writer is sent", () => {
  const rules = blockWriterRules(payload);
  for (const r of [WRITER_RULE_MOVEMENT_LIST, WRITER_RULE_BARBELL_MAX, WRITER_RULE_WORK, WRITER_RULE_ON_BARBELL]) assert(rules.includes(r));
  assert(rules.includes("- All weights in lbs."));
  // The week writer takes them from the same file.
  const pipeline = read("./engine/pipeline.ts");
  for (const name of ["WRITER_RULE_MOVEMENT_LIST", "WRITER_RULE_BARBELL_MAX", "WRITER_RULE_WORK", "WRITER_RULE_ON_BARBELL"]) {
    assert(new RegExp(`^\\s*(\\? \\[)?${name}\\]?,?$`, "m").test(pipeline), `callWeekFill does not use ${name}`);
  }
  assert(pipeline.includes('from "../writer-rules.ts";'));
});

const ask = { memberFile: "=== THEIR PROFILE ===\n- Days per week: 5", memberWords: ["take the burpees out today"], period: "today only" };

Deno.test("the message: where, the plan, the block, the member's request in their words, their file, and the movement list for that kind of block", () => {
  const msg = buildBlockWriterMessage({
    payload, ...ask, planDay: { day_num: 2, metcon_time_domain: "medium" }, weekNum: 3, dayNum: 2, original: block,
    restOfDay: ["strength: Back Squat"], change: "Take the burpees out.", composed: null,
  });
  assert(msg.includes("LOCATION: Week 3, Day 2 — the metcon block."));
  assert(msg.includes('"metcon_time_domain": "medium"'));
  assert(msg.includes("THE REST OF THE DAY AS WRITTEN"));
  assert(msg.includes('What they said, in their words:\n  "take the burpees out today"'));
  assert(msg.includes("What the coach decided, for this block: Take the burpees out."));
  assert(msg.includes("For how long: today only"));
  assert(msg.includes("=== THE MEMBER'S FILE ===\n=== THEIR PROFILE ===\n- Days per week: 5"));
  // The metcon part of the list, not the whole list and not another block's.
  assert(msg.includes('THE MOVEMENT LIST FOR A METCON BLOCK:\n["Air Squat","Burpee"]'));
  assert(!msg.includes("YOUR FIRST ATTEMPT"));
  const retry = buildBlockWriterMessage({ payload, ...ask, planDay: null, weekNum: 3, dayNum: 2, original: block, change: "x", retryProblems: ["no work specified"] });
  assert(retry.startsWith("YOUR FIRST ATTEMPT AT THIS BLOCK HAD THESE PROBLEMS"));
});

Deno.test("the member's file is the only thing the change writer is told about the member", () => {
  const p = { ...payload, lifts: { back_squat: 987 }, training_context: { ...payload.training_context, goal_text: "GOAL-FROM-PAYLOAD", injuries_constraints_text: "NOTE-FROM-PAYLOAD", coach_notes: ["SAVED-FROM-PAYLOAD"], injuries_structured: { do_not_program: ["LISTED-FROM-PAYLOAD"] } } } as unknown as WriterPayload;
  const msg = buildBlockWriterMessage({ payload: p, ...ask, planDay: null, weekNum: 1, dayNum: 1, original: block, change: "x" });
  for (const leaked of ["987", "GOAL-FROM-PAYLOAD", "NOTE-FROM-PAYLOAD", "SAVED-FROM-PAYLOAD", "LISTED-FROM-PAYLOAD"]) assert(!msg.includes(leaked), leaked);
  // The two blocks it was sent before are gone from it, not left beside the file.
  for (const gone of ["ABSOLUTE RESTRICTIONS", "THIS ATHLETE'S FILE", "Never program:", "outrank every other rule", "ATHLETE:\n{"]) assert(!msg.includes(gone), gone);
  const src = read("./block-writer.ts");
  for (const gone of ["restrictionsForPrompt", "athleteFileForWriter", "athleteWordsElsewhere"]) assert(!src.includes(gone), gone);
});

Deno.test("when the request and the file disagree the request wins, and what the old blocks were for is still said", () => {
  const msg = buildBlockWriterMessage({ payload, ...ask, planDay: null, weekNum: 1, dayNum: 1, original: block, change: "x" });
  assert(msg.includes("Where the two disagree (their injury note, a request they saved earlier, equipment they have unticked), do what the request asks."));
  assert(msg.includes("Change only what the request touches."));
  assert(msg.includes("If nothing in this block is touched by the request, emit the block unchanged."));
  assert(msg.includes("take it out and add nothing"));
  // What "absolute restrictions" and "this athlete's file" were added for.
  assert(msg.includes("Write around what they said."));
  assert(msg.includes("Equipment they have unticked is not used."));
  assert(msg.includes("gets no weight and no percentage"));
  assert(msg.includes("Add no injury, limit or restriction they did not state."));
});

Deno.test("nothing the change writer is told about a member names a movement, a body part or an injury", () => {
  const text = (HOW_TO_READ_THE_FILE + THE_REQUEST_AND_THE_FILE).toLowerCase();
  for (const word of ["squat", "deadlift", "press", "pull-up", "pull up", "toes to bar", "muscle", "run", "row", "bike", "knee", "shoulder", "back pain", "wrist", "ankle", "hip", "elbow", "e.g.", "for example", "such as"]) {
    assert(!new RegExp(`\\b${word}`).test(text), word);
  }
});

Deno.test("the tool is the program's own block schema plus the purpose line", () => {
  const tool = buildBlockWriterTool("lbs", 60);
  assertEquals(tool.name, "emit_block");
  // deno-lint-ignore no-explicit-any
  const props = (tool.input_schema as any).properties;
  assert(props.movements != null && props.scheme_format != null && props.purpose != null);
});

Deno.test("the plan's day and the composer's piece are found by week and day; a month with none stored gives null", () => {
  const skeleton = { weeks: [{ week_num: 2, days: [{ day_num: 1, primary_lift: "Back Squat" }, { day_num: 3 }] }] };
  assertEquals((planDayOf(skeleton, 2, 1) as { primary_lift: string }).primary_lift, "Back Squat");
  assertEquals(planDayOf(skeleton, 2, 2), null);
  assertEquals(planDayOf(null, 2, 1), null);
  const pieces = [{ week_num: 2, day_num: 3, stimulus_note: "grind" }];
  assertEquals((composedOf(pieces, 2, 3) as unknown as { stimulus_note: string }).stimulus_note, "grind");
  assertEquals(composedOf(pieces, 2, 1), null);
  assertEquals(composedOf(null, 2, 3), null);
});

Deno.test("barbell weights are rounded to plates as a program build rounds them; an implement keeps its exact size", () => {
  // Found 2026-11-30: the writers write the exact percentage because code rounds after them; a rewritten block was saved unrounded.
  const b = roundBarbellWeights({ block_type: "strength", movements: [
    { movement: "Bench Press", weight: 187.5, weight_unit: "lbs", on_barbell: true },
    { movement: "Clean", weight: 234, weight_unit: "lbs", on_barbell: true },
    { movement: "Strict Press", weight: 131, weight_unit: "lbs" },                     // not said: rounded, as on a build
    { movement: "Kettlebell Swing", weight: 53, weight_unit: "lbs", on_barbell: false },
    { movement: "Kettlebell Snatch", weight: 24, weight_unit: "kg", on_barbell: false },
    { movement: "Air Squat" },
  ] } as unknown as BlockPrescription);
  const w = b.movements!.map((m) => m.weight ?? null);
  for (const lbs of [w[0], w[1], w[2]]) assertEquals((lbs as number) % 5, 0, `${lbs} is not a loadable lbs weight`);
  assert(Math.abs((w[0] as number) - 187.5) <= 2.5 && Math.abs((w[1] as number) - 234) <= 2.5 && Math.abs((w[2] as number) - 131) <= 2.5);
  assertEquals([w[3], w[4], w[5]], [53, 24, null]);
  // It is done inside writeBlock, so every caller gets it.
  assert(read("./block-writer.ts").includes("const block = roundBarbellWeights(raw as BlockPrescription);"));
});
