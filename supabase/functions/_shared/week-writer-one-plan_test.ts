/**
 * The week writer reads the plan and the weeks already written in the
 * member's text, once, and is sent no JSON copy of either (2026-12-09).
 * Everything the JSON copies held is in the text.
 */
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { formatBlock, formatMovement } from "./v3-workout-prose.ts";
import { monthPlanText } from "./training-program.ts";
import { weeksFromRows } from "./written-weeks.ts";
import { recordWithMonthPlan } from "./member-record-text.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const read = (p: string) => Deno.readTextFileSync(new URL(p, import.meta.url));
const mv = (movement: string, over: Record<string, unknown> = {}): Any => ({
  block_id: "b", movement, sets: null, reps: null, rep_scheme: null, calories: null, weight: null, weight_unit: null,
  rpe: null, time_seconds: null, distance: null, distance_unit: null, scaling_note: null, sort_order: 1, ...over,
});

Deno.test("1. a weight is written with the unit saved for it, and with none when none was saved", () => {
  assertEquals(formatMovement(mv("Back Squat", { sets: 5, reps: 5, weight: 100, weight_unit: "kg" })), "Back Squat — 5×5 · 100kg");
  assertEquals(formatMovement(mv("Goblet Squat", { sets: 5, reps: 10, weight: 50 })), "Goblet Squat — 5×10 · 50");
  assert(!read("./v3-workout-prose.ts").includes('?? "lbs"'));
});

Deno.test("2. nothing saved on a movement is left off its line", () => {
  // A set count that is not the length of the rep list.
  assertEquals(formatMovement(mv("Push Jerk", { sets: 5, rep_scheme: [2, 2, 2, 2, 2, 2] })), "Push Jerk — 6×2 · 5 sets");
  // A rep list beside calories.
  assertEquals(formatMovement(mv("Air Bike", { calories: 98, rep_scheme: [8, 10, 12] })), "Air Bike — 98 cal · 8-10-12 reps");
  // Sets beside a max effort.
  assertEquals(formatMovement(mv("Shuttle Run", { max_effort: true, sets: 3, distance_unit: "ft" })), "Shuttle Run — max effort in remaining time · 3 sets · distance unit ft");
  // The machine.
  assertEquals(formatMovement(mv("Air Bike", { calories: 30, cardio_modality: "assault bike" })), "Air Bike — 30 cal · machine: assault bike");
  // Zero calories, and a unit saved with no weight.
  assertEquals(formatMovement(mv("Ski Erg", { calories: 0 })), "Ski Erg — 0 cal");
  assertEquals(formatMovement(mv("Push up", { reps: 8, weight_unit: "lbs" })), "Push up — 8 reps · weight unit lbs");
  // What was already right is unchanged.
  assertEquals(formatMovement(mv("Row", { sets: 4, calories: 15 })), "Row — 4×15 cal");
  assertEquals(formatMovement(mv("Thruster", { rep_scheme: [21, 15, 9], sets: 3, weight: 95, weight_unit: "lbs" })), "Thruster — 21-15-9 reps · 95lbs");
});

Deno.test("3. a block's working note, machine and exact cap are in its text; expected results are not", () => {
  const text = formatBlock({
    id: "b", block_type: "metcon", block_label: null, block_scheme: "3 rounds: 2:30 on / 1:15 off", time_cap_seconds: 675,
    stimulus_note: "Hold the same pace each round.", block_notes: "Bike calories sized to 2:30 at 70 rpm.", cardio_modality: "echo_bike",
    expected_benchmark: { basis: "open_p50", joules: 12001.7, median_score: "7+3", median_seconds: null, cohort_anchors: [{ p: 10, score: "3+0", watts: 50.2 }, { p: 90, score: "9+4", watts: 152.3 }] },
  } as Any, [mv("Air Bike", { calories: 20 })]);
  const lines = text.split("\n");
  assert(lines.includes("3 rounds: 2:30 on / 1:15 off — cap 11 min 15 s"), text);
  assert(lines.includes("Machine: echo_bike"), text);
  assert(lines.includes("Writer's working note (not shown to the athlete): Bike calories sized to 2:30 at 70 rpm."), text);
  // A benchmark stored by an older version is not told (owner, 2026-12-17).
  assert(!text.includes("Expected results") && !text.includes("7+3"), text);
  // A whole-minute cap reads as before.
  assert(formatBlock({ id: "b", block_type: "metcon", block_label: null, block_scheme: "For time", time_cap_seconds: 720 } as Any, []).includes("For time — cap 12 min"));
  // A metcon's note is the same words as its purpose line: written once.
  const same = formatBlock({ id: "b", block_type: "metcon", block_label: null, block_scheme: null, time_cap_seconds: null, stimulus_note: "Go hard.", block_notes: "Go hard." } as Any, []);
  assertEquals(same.split("Go hard.").length - 1, 1);
});

Deno.test("4. every value of a written block that the JSON copy held is in the block's text", () => {
  const block = {
    id: "b", program_workout_id: "d", block_type: "strength", block_label: "Lower", block_scheme: "Same weight across all sets. 2 min rest between sets.",
    scheme_format: { format: "work_sets", rest_seconds: 120 }, time_cap_seconds: 905, block_notes: "75% of 400 = 300.", cardio_modality: "c2_row_erg",
    expected_benchmark: { median_score: "8+1", excellent_watts: 207.6 }, sort_order: 1,
  };
  const rows = [
    mv("Back Squat", { sets: 5, reps: 25, rep_scheme: [5, 5, 5, 5, 5], weight: 300, weight_unit: "lbs", rpe: 8, target_pct_1rm: 75, scaling_note: "Belt on." }),
    mv("Row", { sets: 3, distance: 750, distance_scheme: [250, 250, 250], distance_unit: "m", time_seconds: 60, cardio_modality: "rower", sort_order: 2 }),
    mv("Echo Bike", { sets: 2, calories: 24, cal_scheme: [12, 12], sort_order: 3 }),
  ];
  const json: Any = weeksFromRows([{ id: "d", week_num: 1, day_num: 1 }], [block], rows)[0].days[0].blocks[0];
  const text = formatBlock(block as Any, rows);
  // Every text value the JSON holds, whole.
  const strings: string[] = [];
  const numbers: number[] = [];
  const walk = (v: unknown, key = "") => {
    if (key === "scheme_format" || key === "block_type") return; // the scheme's words are block_scheme; the type is the block's first line
    if (typeof v === "string") strings.push(v);
    else if (typeof v === "number") numbers.push(v);
    else if (Array.isArray(v)) v.forEach((x) => walk(x));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, k);
  };
  walk(json);
  for (const s of strings) assert(text.includes(s), `"${s}" is not in:\n${text}`);
  for (const n of numbers.filter((n) => n !== 905)) assert(new RegExp(`(^|[^0-9.])${String(n).replace(".", "\\.")}([^0-9.]|$)`).test(text), `${n} is not in:\n${text}`);
  assert(text.includes("cap 15 min 5 s"), text);
  assertEquals(text.split("\n")[0], "Strength");
});

Deno.test("5. the plan is written in full: every field of every day, and the month's notes", () => {
  const plan = {
    month_plan: { weekly_intent: ["build", "build", "peak", "deload"], strength_progression: "Add 2.5% a week.", deload_placement: "Week 4.", programming_priorities: "Posterior chain.", for_the_member: "This month is about your squat." },
    weeks: [{ week_num: 2, weekly_intent: "build", days: [{
      day_num: 1, day_intent: "heavy squat + gymnastics", block_types: ["warm-up", "strength", "skills", "accessory", "metcon", "cool-down"],
      primary_lift: "Back Squat", strength_scheme: "5x5 @75%", metcon_time_domain: "medium", metcon_focus: "medium · build, sustained", skill_names: ["Muscle-Ups", "Handstand Walk"],
      skill_focus: "linked sets", accessory_focus: "Back Squat — glutes", block_minutes: [{ block_type: "strength", minutes: 28 }, { block_type: "skills", minutes: 12 }],
      block_intents: [{ block_type: "strength", focus: "squat_strength", purpose: "develop", source_priority_rank: 1 }],
    }] }, { week_num: 1, weekly_intent: "base", days: [] }],
  };
  const text = monthPlanText(2, plan);
  const strings: string[] = [];
  const numbers: number[] = [];
  const walk = (v: unknown) => {
    if (typeof v === "string") strings.push(v);
    else if (typeof v === "number") numbers.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(plan);
  for (const s of strings) assert(text.includes(s), `"${s}" is not in:\n${text}`);
  for (const n of numbers) assert(new RegExp(`(^|[^0-9])${n}([^0-9]|$)`).test(text), `${n} is not in:\n${text}`);
  assert(text.startsWith("THE MONTH'S PLAN — month 2"));
  assert(text.indexOf("Week 5 (Month 2, Week 1) (base):") > 0 && text.indexOf("Week 5 (Month 2, Week 1) (base):") < text.indexOf("Week 6 (Month 2, Week 2) (build):"));
  // A plan that holds the time domain twice has it written once.
  const once = monthPlanText(1, { weeks: [{ week_num: 1, days: [{ day_num: 1, metcon_time_domain: "long", metcon_focus: "long" }] }] });
  assertEquals(once.split("long").length - 1, 1);
});

Deno.test("6. the week writer is sent one line for a member, and no JSON copy of the plan or the written weeks", () => {
  const src = read("./engine/pipeline.ts");
  assert(src.includes("? [weekLine, composedBlock, payloadBlock, ruleRecap]"));
  assert(src.includes("const weekLine = `WRITE ${weekName.toUpperCase()}."));
  // The week has the name the member's file gives it; week_num stays its number in the month.
  assert(src.includes("const weekName = weekLabel(monthNumber ?? 1, weekNum);"));
  assert(src.includes("week_num=${weekNum} (week_num is the week's number in its month)"));
  assert(src.includes("week.week_num = weekNum; // enforce regardless of what the model emitted"));
  // A job that has just planned a month puts the plan in its record.
  const gen = read("../generate-program-v3/index.ts");
  assert(gen.includes("resumeState: { ...rs, memberRecord: withMonthPlan(rs.memberRecord, rs.continuation.monthNumber, skeleton), skeleton, weeks: [] }"));
  assert(gen.includes("a job that is not a week job writes week 1 only"));
});

Deno.test("8. the month in review page shows no unit by itself for a logged set", () => {
  const src = read("./program-review.ts");
  assert(src.includes("weight_unit: e.weight != null ? e.weight_unit ?? null : null,"));
  assert(src.includes("distance_unit: e.distance != null ? e.distance_unit : null,"));
});

Deno.test("7. a plan just made is added to the record, and a stored one is replaced", () => {
  const record: Any = { sections: { month_plans: { status: "ok", data: [{ id: "x", month_number: 1, skeleton: { old: true } }] } } };
  const replaced = recordWithMonthPlan(record, 1, { fresh: true });
  assertEquals(replaced.sections.month_plans.data.map((p: Any) => [p.month_number, p.skeleton]), [[1, { fresh: true }]]);
  const added = recordWithMonthPlan(record, 2, { next: true });
  assertEquals(added.sections.month_plans.data.map((p: Any) => p.month_number), [1, 2]);
  assertEquals(record.sections.month_plans.data.length, 1);
});
