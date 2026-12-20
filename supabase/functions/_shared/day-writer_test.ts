/**
 * The day writer: the one writer of a change to a program that is already
 * written (2026-12-01). It reads the days of one week a change covers, each
 * whole as written now, with the member's file and their request, changes
 * what the request touches and reports it. One call per week (2026-12-12).
 */
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import type { WriterPayload } from "./build-writer-payload.ts";
import type { BlockPrescription } from "./v2-output-schema.ts";
import {
  buildDayWriterMessage, buildDayWriterTool, dayWriterContent, loweredLine, CHANGE_RULE_MINUTES, CHANGE_RULE_PLAN, CHANGE_RULE_SAVED_REQUESTS, CHANGE_RULE_WHAT_THEY_DID, DAY_WRITER_FRAME, DAY_WRITER_TIMEOUT_MS, dayWriterModel, dayWriterRules, dayWriterSystemPrompt,
  readDayChanges, roundBarbellWeights, THE_REQUEST_AND_THE_FILE,
} from "./day-writer.ts";
import { blockRulesForAChange, weekWriterSystemPrompt } from "./v2-system-prompt.ts";
import { metconComposerSystemPrompt } from "./metcon-composer-prompt.ts";
import { MODELS } from "./model-profiles.ts";
import { HOW_TO_READ_THE_FILE, memberFileBlock, WRITER_RULE_BARBELL_MAX, WRITER_RULE_MOVEMENT_LIST, WRITER_RULE_ON_BARBELL, WRITER_RULE_SKILL_CAPS_FIRST, WRITER_RULE_WORK, EFFORT_NOTE } from "./writer-rules.ts";

const read = (rel: string) => Deno.readTextFileSync(new URL(rel, import.meta.url));
const payload = {
  basics: { units: "lbs" },
  lifts: { back_squat: 987 },
  vocabulary: ["Air Squat"],
  vocabulary_by_block: { "warm-up": ["Air Squat"], metcon: ["Burpee"] },
  training_context: { days_per_week: 5, session_length_minutes: 60, goal_text: "GOAL-FROM-PAYLOAD", injuries_constraints_text: "NOTE-FROM-PAYLOAD", injuries_structured: { do_not_program: ["LISTED-FROM-PAYLOAD"] }, coach_notes: ["SAVED-FROM-PAYLOAD"] },
} as unknown as WriterPayload;
const warmup = { block_type: "warm-up", movements: [{ movement: "Air Squat", reps: 10 }] } as unknown as BlockPrescription;
const metcon = { block_type: "metcon", scheme_format: { format: "amrap", minutes: 12 }, movements: [{ movement: "Burpee", rep_scheme: [10] }] } as unknown as BlockPrescription;
const blocks = [{ id: "w1", original: warmup, purposeNow: "" }, { id: "m1", original: metcon, purposeNow: "Steady pace." }];
const input = { payload, memberFile: "=== THEIR PROFILE ===\n- Days per week: 5", memberWords: ["take the burpees out today"], request: "Take the burpees out.", period: "today only", weekNum: 3, days: [{ dayNum: 2, blocks }] };
// A second day of the same week, for a change that covers more than one.
const accessory = { block_type: "accessory", movements: [{ movement: "Burpee", reps: 12 }] } as unknown as BlockPrescription;
const day4 = { dayNum: 4, blocks: [{ id: "a4", original: accessory, purposeNow: "" }] };
const weekInput = { ...input, days: [...input.days, day4] };

Deno.test("every change is written on the top model, by the rules the program was written with", () => {
  assertEquals(dayWriterModel(), MODELS.fable);
  const system = dayWriterSystemPrompt();
  assert(system.includes(blockRulesForAChange("lbs")) && system.includes(metconComposerSystemPrompt("lbs")) && system.endsWith(DAY_WRITER_FRAME));
  // The change writer rewrites any block, the metcon included. It is given the
  // week writer's block rules WITHOUT "the metcon is not yours to write"
  // (found 2026-12-02: sharing the week writer's text whole would have told
  // the change writer never to write a metcon block).
  for (const notForIt of ["THE METCON IS NOT YOURS TO WRITE", "Never write a metcon block", "you never write one"]) {
    assert(!system.includes(notForIt), `the change writer is told: ${notForIt}`);
    assert(weekWriterSystemPrompt("lbs").includes(notForIt), `the week writer is no longer told: ${notForIt}`);
  }
  // Apart from those two passages the two texts are the same rules.
  assertEquals(blockRulesForAChange("lbs").length < weekWriterSystemPrompt("lbs").length, true);
  assert(blockRulesForAChange("lbs").includes("STRENGTH EXECUTION") && blockRulesForAChange("lbs").includes("ACCESSORY DESIGN"));
  // A kilogram member's change is written with the kilogram weights.
  assert(dayWriterSystemPrompt("kg").includes("Generally 22.5 kg for men") && !dayWriterSystemPrompt("kg").includes("50 lbs for men"));
  const rules = dayWriterRules(payload);
  for (const r of [WRITER_RULE_MOVEMENT_LIST, WRITER_RULE_BARBELL_MAX, WRITER_RULE_WORK, WRITER_RULE_ON_BARBELL]) assert(rules.includes(r));
  // The unit is in the member's profile, in their file: no rule says it again.
  assert(!rules.some((r) => r.includes("All weights in")));
});

Deno.test("the writer is given the whole day as written now: every block, of every type, with the line under it", () => {
  const msg = buildDayWriterMessage(input);
  assert(msg.includes("LOCATION: Week 3, Day 2."));
  assert(msg.includes("--- BLOCK w1 · warm-up ---") && msg.includes("--- BLOCK m1 · metcon ---"));
  assert(msg.indexOf("BLOCK w1") < msg.indexOf("BLOCK m1"));
  assert(msg.includes("THE LINE THE MEMBER READS UNDER IT: Steady pace."));
  assert(msg.includes("THE LINE THE MEMBER READS UNDER IT: (none)"));
  assert(msg.includes('What they said, in their words:\n  "take the burpees out today"'));
  assert(msg.includes("What the coach passed on: Take the burpees out.") && !msg.includes("What the coach decided"));
  assert(msg.includes("For how long: today only"));
  assert(msg.includes(memberFileBlock(input.memberFile)));
  assert(msg.includes(THE_REQUEST_AND_THE_FILE));
  assert(msg.includes('THE MOVEMENT LIST BY BLOCK:\n{"warm-up":["Air Squat"],"metcon":["Burpee"]}'));
  const retry = buildDayWriterMessage({ ...input, retryProblems: ["Day 2 metcon: no work specified"] });
  assert(retry.startsWith("YOUR FIRST ATTEMPT HAD THESE PROBLEMS (fix every one):\n  - Day 2 metcon: no work specified"));
});

Deno.test("one call covers every named day of a week: each day whole and labelled, in order, in one message", () => {
  const msg = buildDayWriterMessage(weekInput);
  assert(msg.includes("LOCATION: Week 3, Days 2 and 4."));
  assert(msg.includes("THE DAYS AS THEY ARE WRITTEN NOW (every block of each, in order):"));
  assert(msg.includes("===== WEEK 3 DAY 2 =====") && msg.includes("===== WEEK 3 DAY 4 ====="));
  assert(msg.indexOf("WEEK 3 DAY 2") < msg.indexOf("BLOCK w1") && msg.indexOf("BLOCK m1") < msg.indexOf("WEEK 3 DAY 4") && msg.indexOf("WEEK 3 DAY 4") < msg.indexOf("BLOCK a4"));
  assert(buildDayWriterMessage({ ...weekInput, days: [...weekInput.days, { dayNum: 5, blocks: [] }] }).includes("LOCATION: Week 3, Days 2, 4 and 5."));
  // The member's file and the rules are sent once, not once per day.
  assertEquals(msg.split(memberFileBlock(input.memberFile)).length, 2);
  assertEquals(msg.split("=== KEY RULES (re-check before emit) ===").length, 2);
  // The frame says so, and no longer says the call is one day.
  assert(DAY_WRITER_FRAME.includes("You are given the days of one week that the request covers, each as it is written now"));
  assert(DAY_WRITER_FRAME.includes("It may be one day or several."));
  assert(!DAY_WRITER_FRAME.includes("ONE day") && !DAY_WRITER_FRAME.includes("ONE DAY"));
  // The call: one request for the week, with room for a whole week of blocks.
  const src = read("./day-writer.ts");
  assert(src.includes("max_tokens: 32000,"));
  assert(src.includes("signal: AbortSignal.timeout(input.timeoutMs ?? DAY_WRITER_TIMEOUT_MS),"));
  assertEquals(DAY_WRITER_TIMEOUT_MS, 300_000);
  // A reply cut off at the size limit is not whole: nothing is taken from it.
  assert(src.includes('if (data.stop_reason === "max_tokens") return { changed: [], nothing: {}, model, error: "the reply was cut off at the size limit" };'));
});

Deno.test("the member's file is the only thing the writer is told about the member; the plan is in it, and no original design is shown", () => {
  const msg = buildDayWriterMessage(input);
  for (const leaked of ["987", "GOAL-FROM-PAYLOAD", "NOTE-FROM-PAYLOAD", "SAVED-FROM-PAYLOAD", "LISTED-FROM-PAYLOAD"]) assert(!msg.includes(leaked), leaked);
  const src = read("./day-writer.ts");
  for (const gone of ["planDay", "program_month_skeletons", "composed_metcons", "ComposedMetcon"]) assert(!src.includes(gone), gone);
  // It reads the month's plan in the member's file, as every writer does
  // (founder, 2026-12-12). It is no longer told it is not shown the plan.
  assert(DAY_WRITER_FRAME.includes("THE MONTH'S PLAN is in their file, under THEIR PROGRAM: it says what each day was built to do."));
  assert(!DAY_WRITER_FRAME.includes("you are not shown how the month was planned") && !DAY_WRITER_FRAME.includes("the only version there is"));
  assert(DAY_WRITER_FRAME.includes("You are not shown how any block was first written, and you never restore an earlier version of a block."));
});

Deno.test("the checklist carries the week writer's lines on the plan, the time allocation, what the member did and their saved requests", () => {
  const rules = dayWriterRules(payload);
  for (const r of [CHANGE_RULE_PLAN, CHANGE_RULE_MINUTES, WRITER_RULE_SKILL_CAPS_FIRST, CHANGE_RULE_WHAT_THEY_DID, CHANGE_RULE_SAVED_REQUESTS]) assert(rules.includes(r), r);
  assert(buildDayWriterMessage(input).includes(CHANGE_RULE_PLAN));
  // The member's request outranks the plan and an earlier saved request.
  assert(CHANGE_RULE_PLAN.includes("Honor THE MONTH'S PLAN for each day you change") && CHANGE_RULE_PLAN.endsWith("unless THE MEMBER'S REQUEST asks otherwise."));
  assert(CHANGE_RULE_SAVED_REQUESTS.endsWith("Where it disagrees with THE MEMBER'S REQUEST, the request wins."));
  assert(CHANGE_RULE_WHAT_THEY_DID.includes("WHAT THE ATHLETE ACTUALLY DID") && CHANGE_RULE_WHAT_THEY_DID.includes("not what was planned"));
  // The time lines are sent only when the member has a session length, as for the week writer.
  const noLength = dayWriterRules({ ...payload, training_context: { ...payload.training_context, session_length_minutes: null } } as unknown as WriterPayload);
  assert(!noLength.includes(CHANGE_RULE_MINUTES) && !noLength.includes(WRITER_RULE_SKILL_CAPS_FIRST) && noLength.includes(CHANGE_RULE_PLAN));
  // The skill-caps line is the week writer's own sentence, from one place.
  const fill = read("./engine/pipeline.ts");
  assert(fill.includes("WRITER_RULE_SKILL_CAPS_FIRST,") && !fill.includes("PRECEDENCE: skill volume caps beat time-fill"));
  assert(WRITER_RULE_SKILL_CAPS_FIRST.startsWith("- PRECEDENCE: skill volume caps beat time-fill."));
  // No line names a movement, a body part or an injury.
  const text = [CHANGE_RULE_PLAN, CHANGE_RULE_MINUTES, CHANGE_RULE_WHAT_THEY_DID, CHANGE_RULE_SAVED_REQUESTS].join(" ").toLowerCase();
  for (const word of ["squat", "deadlift", "press", "pull-up", "knee", "shoulder", "e.g.", "for example", "such as"]) assert(!text.includes(word), word);
});

Deno.test("the frame: any block can be touched, only what the request touches changes, and an untouched day is said to be untouched", () => {
  for (const must of [
    "A request can touch any block of a day: warm-up, mobility, skills, strength, accessory, metcon, cardio or cool-down.",
    "Rewrite ONLY the blocks the request touches",
    "A block the request does not touch is NOT emitted.",
    "emit no block for that day and say why, in one plain sentence, in nothing_applies",
    "add it inside the block where it belongs and keep everything that block already has. Never replace a block's work to make room.",
    "You cannot add a block to a day or remove one.",
    "It is NEVER a note about what was changed, restored, swapped or replaced",
    "what_changed, for each block you emit: one plain sentence of fact",
  ]) assert(DAY_WRITER_FRAME.includes(must), must);
  assert(THE_REQUEST_AND_THE_FILE.includes("do what the request asks"));
  assert(THE_REQUEST_AND_THE_FILE.includes("take it out and add nothing"));
});

Deno.test("nothing the writer is told about a member names a movement, a body part or an injury", () => {
  const text = (HOW_TO_READ_THE_FILE + THE_REQUEST_AND_THE_FILE).toLowerCase();
  for (const word of ["squat", "deadlift", "press", "pull-up", "pull up", "toes to bar", "muscle", "run", "row", "bike", "knee", "shoulder", "back pain", "wrist", "ankle", "hip", "elbow", "e.g.", "for example", "such as"]) {
    assert(!new RegExp(`\\b${word}`).test(text), word);
  }
});

Deno.test("the tool: changed blocks fenced to the named days' own ids, each whole, with what changed; a reason for each untouched day", () => {
  const tool = buildDayWriterTool("lbs", 60, ["w1", "m1", "a4"], [2, 4]);
  assertEquals(tool.name, "emit_day_changes");
  // deno-lint-ignore no-explicit-any
  const item = (tool.input_schema as any).properties.changed.items;
  assertEquals(item.properties.block_id.enum, ["w1", "m1", "a4"]);
  assertEquals(item.required, ["block_id", "block", "purpose", "what_changed"]);
  assert(item.properties.block.properties.movements != null);
  // deno-lint-ignore no-explicit-any
  assertEquals((tool.input_schema as any).required, ["changed"]);
  // deno-lint-ignore no-explicit-any
  const none = (tool.input_schema as any).properties.nothing_applies;
  assertEquals([none.type, none.items.properties.day.enum, none.items.required], ["array", [2, 4], ["day", "why"]]);
});

Deno.test("reading the reply: a block keeps its type, an id that is not on a named day is dropped, a repeat is dropped, barbell loads are rounded", () => {
  const out = readDayChanges({
    changed: [
      { block_id: "m1", block: { block_type: "strength", movements: [{ movement: "Thruster", reps: 10, weight: 97, weight_unit: "lbs", on_barbell: true }] }, purpose: " Go steady. ", what_changed: "Burpees out, thrusters in." },
      { block_id: "m1", block: { block_type: "metcon", movements: [] }, purpose: "", what_changed: "" },
      { block_id: "zz", block: { block_type: "metcon", movements: [] }, purpose: "", what_changed: "" },
      { block_id: "w1" },
    ],
    nothing_applies: [],
  }, input.days);
  assertEquals(out.changed.length, 1);
  assertEquals(out.changed[0].block.block_type, "metcon");
  assertEquals(out.changed[0].block.movements?.[0].weight, 95);
  assertEquals([out.changed[0].purpose, out.changed[0].what_changed], ["Go steady.", "Burpees out, thrusters in."]);
  // One reply for a week: a block of any named day is read, and each untouched
  // day keeps its own reason. A reason for a day that was not sent is dropped.
  const week = readDayChanges({
    changed: [{ block_id: "a4", block: { block_type: "accessory", movements: [{ movement: "Air Squat", reps: 12 }] }, purpose: "Legs.", what_changed: "Burpees out, air squats in." }],
    nothing_applies: [{ day: 2, why: " No burpees on this day. " }, { day: 9, why: "Not a day that was sent." }, { day: 4 }],
  }, weekInput.days);
  assertEquals(week.changed.map((c) => c.block_id), ["a4"]);
  assertEquals(week.nothing, { 2: "No burpees on this day." });
  assertEquals(readDayChanges(null, input.days), { changed: [], nothing: {}, lowered: [], loadProblems: [] });
  assertEquals(roundBarbellWeights({ block_type: "metcon", movements: [{ movement: "Kettlebell Swing", weight: 53, weight_unit: "lbs", on_barbell: false }] } as unknown as BlockPrescription).movements?.[0].weight, 53);
});

Deno.test("it is sent the composer's reference articles and example workouts, in the composer's order; the articles are kept between calls", () => {
  const withLibrary = { ...input, articles: "REFERENCE ARTICLES (background)\n\nZZ-ARTICLE", examples: "EXAMPLE WORKOUTS (100 real)\n\nZZ-EXAMPLE" };
  const content = dayWriterContent(withLibrary);
  // The articles first, in a part of their own that the provider keeps.
  assertEquals(content.length, 2);
  assertEquals([content[0].text, content[0].cache_control], ["REFERENCE ARTICLES (background)\n\nZZ-ARTICLE", { type: "ephemeral" }]);
  // Then the examples, ahead of everything about the member. Nothing else is kept: it changes with every call.
  assertEquals(content[1].cache_control, undefined);
  const msg = content[1].text;
  assert(msg.startsWith("EXAMPLE WORKOUTS (100 real)") && !msg.includes("ZZ-ARTICLE"));
  assert(msg.indexOf("ZZ-EXAMPLE") < msg.indexOf("LOCATION: Week 3, Day 2.") && msg.indexOf("LOCATION:") < msg.indexOf("=== THE MEMBER'S FILE ==="));
  // A library that could not be read: the change is written without it.
  const none = dayWriterContent({ ...input, articles: "", examples: "" });
  assertEquals(none.length, 1);
  assert(none[0].text.startsWith("LOCATION: Week 3, Day 2."));
  assertEquals(dayWriterContent(input).length, 1);
  // Its instructions are the composer's, which say it is given both.
  assert(dayWriterSystemPrompt().includes("REFERENCE ARTICLES: background on how CrossFit programming and conditioning work.") && dayWriterSystemPrompt().includes("EXAMPLE WORKOUTS: real CrossFit main site metcons"));
  // The request sends that content, and the callers load the library as a program build does.
  assert(read("./day-writer.ts").includes('messages: [{ role: "user", content: dayWriterContent(input) }],'));
  for (const f of ["../chat/index.ts", "../metcon-dry-run/index.ts"]) {
    const src = read(f);
    assert(src.includes("loadExampleBlock(supa),") && src.includes("loadArticleBlock(supa, COMPOSER_ARTICLES),"), f);
  }
  assert(read("../chat/index.ts").includes("request: change, period, articles, examples, weekNum,"));
});

Deno.test("a weight above the member's max is lowered to it, as a program build lowers one; a max attempt is left alone", () => {
  const strength = { block_type: "strength", movements: [{ movement: "Back Squat", sets: 5, reps: 3, weight: 300, weight_unit: "lbs" }] } as unknown as BlockPrescription;
  const days = [{ dayNum: 2, blocks: [{ id: "s1", original: strength, purposeNow: "" }, { id: "s2", original: strength, purposeNow: "" }, { id: "s3", original: strength, purposeNow: "" }] }];
  // The writer gives a percentage; the app writes the weight from the max on file (D98).
  const squat = (pct: number, notes?: string) => ({ block_type: "strength", ...(notes ? { block_notes: notes } : {}), movements: [{ movement: "Back Squat", sets: 5, reps: 3, target_pct_1rm: pct, on_barbell: true, counts_toward: "back_squat" }] });
  const reply = { changed: [
    { block_id: "s1", block: squat(104.5), purpose: "", what_changed: "" },
    { block_id: "s2", block: squat(87), purpose: "", what_changed: "" },
    { block_id: "s3", block: squat(104.5, "1RM attempt"), purpose: "", what_changed: "" },
  ] };
  const out = readDayChanges(structuredClone(reply), days, { lifts: { back_squat: 287 }, weekNum: 3, units: "lbs" });
  // 104.5% of 287 is 300 on the bar: lowered to the max, down to loadable plates. 87% is 250, under it. The attempt is left.
  assertEquals(out.changed.map((c) => c.block.movements?.[0].weight), [285, 250, 300]);
  assertEquals(out.loadProblems, []);
  assertEquals(out.lowered.length, 1);
  assert(out.lowered[0].includes("Week 3 Day 2") && out.lowered[0].includes("Back Squat") && out.lowered[0].includes("300lbs → 285lbs"));
  // It is the build's own check, not a second copy of it.
  const src = read("./day-writer.ts");
  assert(src.includes('import { clampLoadSanity } from "./programmatic-fixes.ts";') && src.includes("clampLoadSanity({ weeks:"));
  // No max on file for the lift: no weight is written, and the member is told how to choose one.
  const noMax = readDayChanges(structuredClone(reply), days, { lifts: { back_squat: null }, weekNum: 3, units: "lbs" }).changed[0].block.movements?.[0];
  assertEquals([noMax?.weight, noMax?.scaling_note, noMax?.target_pct_1rm], [undefined, EFFORT_NOTE, 104.5]);
  // The call works out every reply's weights from the member's maxes, and a lowered weight is recorded as a build records it.
  assert(src.includes("readDayChanges(toolUse.input, input.days, { lifts: input.payload.lifts ?? {}, weekNum: input.weekNum, units })"));
  const chat = read("../chat/index.ts");
  assert(chat.includes('stage: "load_clamp",') && chat.includes("violations: out.lowered!,") && chat.includes('meta: { source: "change" },'));
  // The athlete is told (Matt, 2026-12-13): each changed block carries what was
  // lowered, the weight saved and the max, and the coach says it in one line.
  assertEquals(out.changed.map((c) => c.lowered), [[{ movement: "Back Squat", from: 300, to: 285, max: 287, unit: "lbs" }], undefined, undefined]);
  assertEquals(loweredLine(out.changed[0].lowered![0]), "Back Squat set to 285 lbs, your max is 287 lbs");
  assert(chat.includes("lowered: c.lowered ?? []") && chat.includes("c.lowered.map((l) => `${dayName(c.day)}: ${loweredLine(l)}`)"));
  assert(chat.includes("WEIGHTS LOWERED to the athlete's max:") && chat.includes("add one short line for each weight under WEIGHTS LOWERED"));
});

Deno.test("the per-block writer is gone, not left beside the day writer", () => {
  for (const f of ["./block-writer.ts", "./block-writer-context.ts"]) {
    let exists = true;
    try { Deno.statSync(new URL(f, import.meta.url)); } catch { exists = false; }
    assert(!exists, `${f} still exists`);
  }
  const chat = read("../chat/index.ts") + read("../metcon-dry-run/index.ts");
  for (const gone of ["writeBlock(", "loadBlockWriterContext(", "block-writer.ts"]) assert(!chat.includes(gone), gone);
});
