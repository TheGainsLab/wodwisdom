// D98 (owner, 2026-12-19): the program writers stop doing arithmetic. The AI
// chooses the percentage; the server multiplies and writes the weight. Paces
// and last month's strength counts are the server's too.
import { assert, assertEquals } from "jsr:@std/assert";
import { writeBlockLoads, writeLoads } from "./written-loads.ts";
import { barbellLoad, liftLoadsText } from "./lift-loads.ts";
import { benchmarkSeconds, pacesText } from "./member-paces.ts";
import { strengthCountsText } from "./strength-counts.ts";
import { EFFORT_NOTE, WRITER_RULE_LOADS } from "./writer-rules.ts";
import { readDayChanges } from "./day-writer.ts";
import { buildMovementSchema } from "./v2-output-schema.ts";
import { weekWriterSystemPrompt } from "./v2-system-prompt.ts";
import { metconComposerSystemPrompt } from "./metcon-composer-prompt.ts";
import { formatMovement } from "./v3-workout-prose.ts";
import type { BlockPrescription } from "./v2-output-schema.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const read = (p: string) => Deno.readTextFileSync(new URL(p, import.meta.url));
const LIFTS = { back_squat: 287, deadlift: 405, front_squat: 245, power_clean: null };
const block = (type: string, ...movements: Any[]) => ({ block_type: type, movements });
const run = (b: Any, lifts: Any = LIFTS, units: "lbs" | "kg" = "lbs") => writeBlockLoads(b, lifts, units, "Week 1 Day 2 " + b.block_type);

Deno.test("a barbell weight is the percentage the writer chose times the max on file, rounded as THEIR LOADS rounds", () => {
  const b = block("strength",
    { movement: "Back Squat", sets: 5, reps: 5, on_barbell: true, counts_toward: "back_squat", target_pct_1rm: 75 },
    // An accessory names the lift its percentage is of.
    { movement: "Romanian Deadlift", sets: 3, reps: 10, on_barbell: true, counts_toward: "none", load_lift: "deadlift", target_pct_1rm: 65 });
  const out = run(b);
  // 75% of 287 = 215.25 -> 215. 65% of 405 = 263.25 -> 265 (the nearest 5, not rounded down).
  assertEquals(b.movements.map((m: Any) => [m.weight, m.weight_unit, m.load_lift]), [[215, "lbs", "back_squat"], [265, "lbs", "deadlift"]]);
  assertEquals([out.written, out.problems], [2, []]);
  assertEquals(out.log[0], 'Week 1 Day 2 strength "Back Squat": 75% of back squat 287 lbs = 215 lbs');
  // The same number the Coach reads on the member's THEIR LOADS line.
  assertEquals(barbellLoad(287 * 0.75, "lbs"), 215);
  assert(liftLoadsText({ lifts: { back_squat: 287 }, units: "lbs" }).includes("75% 215"));
  // Kilograms round to 2.5.
  const kg = block("strength", { movement: "Back Squat", on_barbell: true, counts_toward: "back_squat", target_pct_1rm: 72.5 });
  run(kg, { back_squat: 130 }, "kg");
  assertEquals([kg.movements[0].weight, kg.movements[0].weight_unit], [95, "kg"]);
});

Deno.test("a weight the writer worked out itself is never kept", () => {
  // Its own weight beside a percentage: the app's number replaces it.
  const both = block("strength", { movement: "Back Squat", on_barbell: true, counts_toward: "back_squat", target_pct_1rm: 80, weight: 225 });
  assertEquals([run(both).problems, both.movements[0].weight], [[], 230]);
  // Its own weight and no percentage: not kept, and sent back.
  const own = block("strength", { movement: "Back Squat", on_barbell: true, counts_toward: "back_squat", weight: 225 });
  const o = run(own);
  assertEquals(own.movements[0].weight, undefined);
  assert(o.problems[0].includes('"Back Squat": you wrote the weight 225 yourself. Give target_pct_1rm (the percentage of the back squat max) and no weight.'));
  // A barbell weight that names no lift at all.
  const noLift = block("accessory", { movement: "Barbell Row", on_barbell: true, counts_toward: "none", weight: 135 });
  const n = run(noLift);
  assertEquals(noLift.movements[0].weight, undefined);
  assert(n.problems[0].includes("give load_lift (the lift on their file) and target_pct_1rm and no weight"));
  // A lift in a strength block with a max on file and nothing to work a weight from.
  assert(run(block("strength", { movement: "Back Squat", sets: 5, reps: 5, counts_toward: "back_squat" })).problems[0].includes("no target_pct_1rm"));
  // The same lift as an empty-bar touch in a warm-up is nobody's problem.
  assertEquals(run(block("warm-up", { movement: "Back Squat", reps: 10, counts_toward: "back_squat", scaling_note: "empty barbell" })).problems, []);
});

Deno.test("no max on file: no weight is written and the member is told how to choose one", () => {
  const b = block("strength", { movement: "Power Clean", on_barbell: true, counts_toward: "power_clean", target_pct_1rm: 70, weight: 135 });
  const out = run(b);
  assertEquals([b.movements[0].weight, b.movements[0].scaling_note, b.movements[0].target_pct_1rm, b.movements[0].load_lift], [undefined, EFFORT_NOTE, 70, "power_clean"]);
  assertEquals([out.written, out.problems], [0, []]);
  // A note the writer wrote is left as it is.
  const noted = block("strength", { movement: "Power Clean", on_barbell: true, counts_toward: "power_clean", target_pct_1rm: 70, scaling_note: "from the hang" });
  run(noted);
  assertEquals(noted.movements[0].scaling_note, "from the hang");
});

Deno.test("a fixed implement keeps the size the writer picked, and carries no percentage", () => {
  const b = block("metcon",
    { movement: "Kettlebell Swing", rep_scheme: [15], on_barbell: false, weight: 53, weight_unit: "lbs", counts_toward: "none", load_lift: "deadlift", target_pct_1rm: 30 },
    { movement: "Burpee", rep_scheme: [10], counts_toward: "none" });
  const out = run(b);
  assertEquals(b.movements[0], { movement: "Kettlebell Swing", rep_scheme: [15], on_barbell: false, weight: 53, weight_unit: "lbs", counts_toward: "none" });
  assertEquals([out.written, out.problems, out.log], [0, [], []]);
});

Deno.test("a week: every block of every day, a composed metcon left out, each problem naming its place", () => {
  const weeks: Any[] = [{ week_num: 2, days: [{ day_num: 3, blocks: [
    block("strength", { movement: "Deadlift", on_barbell: true, counts_toward: "deadlift", target_pct_1rm: 80 }),
    block("metcon", { movement: "Thruster", on_barbell: true, counts_toward: "none", weight: 95 }),
    block("accessory", { movement: "Good Morning", on_barbell: true, counts_toward: "none", weight: 95 }),
  ] }] }];
  const out = writeLoads(weeks, LIFTS, "lbs", (_d, b) => b.block_type === "metcon");
  assertEquals(weeks[0].days[0].blocks.map((b: Any) => b.movements[0].weight), [325, 95, undefined]);
  assertEquals(out.problems.length, 1);
  assert(out.problems[0].startsWith('Week 2 Day 3 accessory "Good Morning":'));
});

Deno.test("a change: a movement left alone keeps its saved weight to the plate; a changed percentage is worked out", () => {
  // Saved before 2026-12-20: 78% of 287 (223.86) written by the AI as 220, rounded down; the app would now write 225. And a metcon bar with no percentage saved.
  const strength = { block_type: "strength", movements: [
    { movement: "Back Squat", sets: 5, reps: 5, weight: 220, weight_unit: "lbs", target_pct_1rm: 78, counts_toward: "back_squat" },
    { movement: "Back Squat", sets: 3, reps: 1, weight: 245, weight_unit: "lbs", target_pct_1rm: 85, counts_toward: "back_squat" },
  ] } as unknown as BlockPrescription;
  const metcon = { block_type: "metcon", movements: [{ movement: "Thruster", rep_scheme: [21, 15, 9], weight: 95, weight_unit: "lbs" }] } as unknown as BlockPrescription;
  const days = [{ dayNum: 2, blocks: [{ id: "s", original: strength, purposeNow: "" }, { id: "m", original: metcon, purposeNow: "" }] }];
  const reply = { changed: [
    { block_id: "s", block: { block_type: "strength", movements: [
      // Left alone: the same percentage. Not worked out again (it would be 225).
      { movement: "Back Squat", sets: 5, reps: 5, target_pct_1rm: 78, on_barbell: true, counts_toward: "back_squat" },
      // Changed: 85 -> 90.
      { movement: "Back Squat", sets: 2, reps: 1, target_pct_1rm: 90, on_barbell: true, counts_toward: "back_squat" },
    ] }, purpose: "", what_changed: "" },
    // Left alone, written back with the weight its line shows.
    { block_id: "m", block: { block_type: "metcon", movements: [{ movement: "Thruster", rep_scheme: [21, 15, 9], weight: 95, weight_unit: "lbs", on_barbell: true, counts_toward: "none" }, { movement: "Burpee", rep_scheme: [21, 15, 9], counts_toward: "none" }] }, purpose: "", what_changed: "" },
  ] };
  const out = readDayChanges(structuredClone(reply), days, { lifts: LIFTS, weekNum: 1, units: "lbs" });
  assertEquals(out.loadProblems, []);
  assertEquals(out.changed[0].block.movements?.map((m) => m.weight), [220, 260]);
  assertEquals(out.changed[1].block.movements?.[0].weight, 95);
  // A new weight on that bar with no percentage is the writer's own number: sent back, and nothing is saved while it remains.
  const moved = structuredClone(reply);
  (moved.changed[1].block.movements[0] as Any).weight = 115;
  const bad = readDayChanges(moved, days, { lifts: LIFTS, weekNum: 1, units: "lbs" });
  assertEquals(bad.loadProblems.length, 1);
  const chat = read("../chat/index.ts");
  assert(chat.includes("const problems = out.error ? [] : [...formProblems(out), ...(out.loadProblems ?? [])];"));
  assert(chat.includes('tag: "day_writer_load_not_given_as_percentage"') && chat.includes("barbell load(s) without a percentage"));
});

Deno.test("every writer's output goes through the one place weights are written", () => {
  const gen = read("../generate-program-v3/index.ts");
  assert(gen.includes("const loads = writeLoads([wk], payload.lifts, requireUnits(payload.basics.units));"));
  assert(gen.indexOf("const loads = writeLoads([wk]") < gen.indexOf("placeComposedMetcons(wk, weekMetcons, planDays);"));
  assert(gen.includes("lifts: rs.payload!.lifts,"));
  assert(read("./compose-metcons.ts").includes('writeBlockLoads({ block_type: "metcon", movements: piece.movements }, opts.lifts, requireUnits(opts.inputs.units),'));
  assert(read("./engine/pipeline.ts").includes("const loads = writeLoads(output.weeks ?? [], payload.lifts, requireUnits(payload.basics.units));"));
  assert(read("./day-writer.ts").includes("writeBlockLoads(block, max.lifts, max.units,"));
  // The form: a barbell names its lift and percentage; the weight field is for an implement.
  const row = buildMovementSchema("lbs") as Any;
  assert(row.properties.weight.description.includes("NEVER for a barbell"));
  assertEquals(row.properties.load_lift.enum.length, 14);
  // The lift is saved with its percentage, and said with it.
  assert(read("./save-program-v3.ts").includes("load_lift: (mv as { load_lift?: string }).load_lift ?? null,"));
  assert(formatMovement({ movement: "Romanian Deadlift", sets: 3, reps: 10, weight: 265, weight_unit: "lbs", target_pct_1rm: 65, load_lift: "deadlift" } as Any).includes("265lbs · 65% of deadlift max"));
  assert(formatMovement({ movement: "Back Squat", sets: 5, reps: 5, weight: 215, weight_unit: "lbs", target_pct_1rm: 75 } as Any).includes("75% of max"));
  // The rule is one text.
  assert(WRITER_RULE_LOADS.includes("The app multiplies the percentage by that max, rounds to loadable plates and writes the weight."));
});

Deno.test("paces: each benchmark's own average pace, worked out once; an unreadable benchmark is said, not interpreted", () => {
  assertEquals([benchmarkSeconds("6:30"), benchmarkSeconds("1:02:03"), benchmarkSeconds("32"), benchmarkSeconds("8.45"), benchmarkSeconds("?"), benchmarkSeconds(7)], [390, 3723, null, null, null, null]);
  const text = pacesText({ conditioning: { "1_mile_run": "6:30", "5k_run": "25:00", "1k_row": "3:30", "2k_row": "7:30", "5k_row": "", "10min_bike_cals": 135, "1min_bike_cals": 30 } });
  assertEquals(text.split("\n"), [
    "1 mile run 6:30: 1:37 per 400 m, 4:02 per km, 6:30 per mile",
    "5k run 25:00: 2:00 per 400 m, 5:00 per km, 8:03 per mile",
    "1k row 3:30: 1:45.0 per 500 m",
    "2k row 7:30: 1:52.5 per 500 m",
    "10 min bike 135 cal: 13.5 cal per minute",
    "1 min bike 30 cal: that is the figure for one minute all out",
  ]);
  // Live profiles hold "32", "8.45", "?" and 0: none is read as a time.
  const odd = pacesText({ conditioning: { "5k_run": "32", "1_mile_run": "8.45", "2k_row": "?", "10min_bike_cals": 0 } });
  assert(odd.includes('1 mile run (saved as "8.45"): not saved as minutes:seconds, so no pace is worked out from it.'));
  assert(odd.includes('5k run (saved as "32")') && odd.includes('2k row (saved as "?")') && odd.includes("10 min bike (saved as 0)"));
  assert(!/per (400 m|km|mile|500 m)/.test(odd));
  assertEquals([pacesText(null), pacesText({ conditioning: {} })], ["", ""]);
  // The writers and the Coach are pointed at it, and told to convert nothing.
  for (const text of [weekWriterSystemPrompt("lbs"), metconComposerSystemPrompt("lbs"), read("../chat/index.ts"), read("../workout-review/index.ts")]) assert(text.includes("THEIR PACES"));
  assert(weekWriterSystemPrompt("lbs").includes("Never divide a benchmark out, convert a pace to another distance or unit, or make one faster or slower by a number."));
  assert(!weekWriterSystemPrompt("lbs").includes("translate to the athlete's actual pace"));
});

Deno.test("last month's strength is counted by the app: days in a strength block and the top percentage, per lift", () => {
  const days = [{ id: "d1", month_number: 2 }, { id: "d2", month_number: 2 }, { id: "d3", month_number: 2, status: "outline" }, { id: "old", month_number: 1 }];
  const blocks = [
    { id: "b1", program_workout_id: "d1", block_type: "strength" }, { id: "b2", program_workout_id: "d2", block_type: "strength" },
    { id: "b3", program_workout_id: "d2", block_type: "accessory" }, { id: "b4", program_workout_id: "old", block_type: "strength" },
    { id: "b5", program_workout_id: "d3", block_type: "strength" },
  ];
  const movements = [
    { block_id: "b1", counts_toward: "back_squat", target_pct_1rm: 75 },
    { block_id: "b1", counts_toward: "back_squat", target_pct_1rm: 82.5 }, // two rows, one day
    { block_id: "b2", counts_toward: "back_squat", target_pct_1rm: 80 },
    { block_id: "b2", counts_toward: "press", target_pct_1rm: null },
    { block_id: "b3", counts_toward: "back_squat", target_pct_1rm: 95 },   // accessory: not counted
    { block_id: "b4", counts_toward: "back_squat", target_pct_1rm: 99 },   // another month
    { block_id: "b5", counts_toward: "back_squat", target_pct_1rm: 99 },   // an outline day
    { block_id: "b2", counts_toward: "none", target_pct_1rm: 60 },
  ];
  assertEquals(strengthCountsText(days, blocks, movements, 2).split("\n"), ["back squat: 2 days, top 82.5% of max", "press: 1 day, top percentage not saved"]);
  assertEquals(strengthCountsText(days, blocks, movements, 3), "");
  const planner = read("./v3-skeleton-prompt.ts");
  assert(planner.includes("Both are counted for you in THEIR STRENGTH IN THAT MONTH, COUNTED BY THE APP: read them there, and do not count days or look for the top percentage yourself."));
});

Deno.test("no forecast of the member's time: a for-time piece states a cap, and that is its clock", () => {
  const c = metconComposerSystemPrompt("lbs");
  assert(c.includes("For a for-time or rounds-for-time piece it is the TIME CAP you set"));
  assert(c.includes("It is a rule of the workout, never a forecast: do not say or imply how long the piece will take this athlete, in any field."));
  for (const gone of ["expected clock", "the intended pace is ACHIEVABLE", "Machine and running volume uses the athlete's conditioning numbers"]) assert(!c.includes(gone), gone);
  assert(!read("./engine/pipeline.ts").includes("EXPECTED completion time"));
});
