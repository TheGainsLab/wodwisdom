// deno test supabase/functions/_shared/day-log-answer_test.ts --no-check --allow-read --allow-env
//
// Stage 4b-1: where a program day stands, a metcon's score, a typed time and
// a row block's Rx flag and effort are worked out on the server. These tests
// hold the rule (owner, 2026-12-16) and that the page no longer works any of
// it out.
import { assert, assertEquals } from "jsr:@std/assert";
import { dayLogAnswer, dayLogState, rowBlockRxAndEffort, type SavedDayBlock } from "./day-log-answer.ts";
import { writtenDomain } from "./time-domain.ts";
import { clockText, typedTimeSeconds } from "./typed-time.ts";
import { cappedRepsOf, roundSizeOf } from "./capped-progress.ts";
import { memberDay } from "./account-status.ts";
import { repoFile } from "./lock-files.ts";

const set = (movement: string, o: Record<string, unknown> = {}) => ({
  movement, set_number: 1, reps: 5, hold_seconds: null, distance: null, distance_unit: null, weight: 100, rpe: null,
  calories: null, faults_observed: null, completed: true, skip_reason: null, ...o,
});
const saved = (sort_order: number, block_type: string, o: Partial<SavedDayBlock> = {}): SavedDayBlock => ({
  sort_order, block_type, rx: false, rpe: null, notes: null, score: null, capped: false, entries: [], ...o,
});
const WRITTEN = [
  { sort_order: 0, block_type: "warm-up" },
  { sort_order: 1, block_type: "skills" },
  { sort_order: 2, block_type: "strength" },
  { sort_order: 3, block_type: "accessory" },
  { sort_order: 4, block_type: "metcon" },
  { sort_order: 5, block_type: "cool-down" },
];
const answer = (blocks: SavedDayBlock[]) => dayLogAnswer({ written: WRITTEN, saved: blocks, units: "lbs" });

Deno.test("every block logged: the day is trained and complete; warm-up and cool-down do not count", () => {
  const a = answer([
    saved(1, "skills", { entries: [set("Handstand Hold", { reps: null, hold_seconds: 30, weight: null })] }),
    saved(2, "strength", { entries: [1, 2, 3].map((n) => set("Back Squat", { set_number: n })) }),
    saved(3, "accessory", { entries: [set("Curl")] }),
    saved(4, "metcon", { score: "7:42", rx: true }),
  ]);
  assertEquals([a.total, a.logged.length, a.left.length, a.trained, a.complete], [4, 4, 0, true, true]);
  assertEquals(a.logged.map((b) => b.label), ["Skills", "Strength", "Accessory", "Metcon"]);
  assertEquals(a.logged[1].line, "3×5 at 100 lbs");
  assertEquals(a.logged[3].line, "7:42 · Rx");
  assertEquals(a.count_line, "4 of 4 blocks logged.");
  assertEquals(a.left_line, "");
});

Deno.test("two logged, two untouched: trained, not complete, and the two left are named in page order", () => {
  const a = answer([saved(1, "skills", { entries: [set("Pull-up")] }), saved(2, "strength", { entries: [set("Deadlift")] })]);
  assertEquals([a.trained, a.complete], [true, false]);
  assertEquals(a.count_line, "2 of 4 blocks logged.");
  assertEquals(a.left_line, "Still to log: Accessory, Metcon.");
});

Deno.test("a block saved with nothing done in it is the same as one never touched", () => {
  // Effort only, no sets.
  const effortOnly = answer([saved(2, "strength", { rpe: 7 })]);
  assertEquals([effortOnly.logged.length, effortOnly.trained], [0, false]);
  // Every set marked not done.
  const allSkipped = answer([saved(2, "strength", { entries: [set("Back Squat", { completed: false, skip_reason: "skipped" })] })]);
  assertEquals([allSkipped.logged.length, allSkipped.trained, allSkipped.complete], [0, false, false]);
});

Deno.test("a metcon is logged with a result, an Rx tap or an effort number; a note alone is not", () => {
  const one = (o: Partial<SavedDayBlock>) => answer([saved(4, "metcon", { entries: [set("Row", { reps: null, weight: null })], ...o })]).logged.length;
  assertEquals(one({ score: "7:42" }), 1);
  // An interval piece or an EMOM has no result to type: the tap says it was done.
  assertEquals(one({ rx: true }), 1);
  assertEquals(one({ rpe: 8 }), 1);
  // Its movement lines are saved whether or not it was done, so they do not count; nor does a note.
  assertEquals(one({}), 0);
  assertEquals(one({ notes: "left it for tomorrow" }), 0);
});

Deno.test("a movement renamed after it was logged does not un-log its block: blocks go by place, not by name", () => {
  const a = dayLogAnswer({
    written: [{ sort_order: 2, block_type: "strength" }],
    saved: [saved(2, "strength", { entries: [set("A name the plan no longer uses")] })],
    units: "kg",
  });
  assertEquals([a.complete, a.logged[0].line], [true, "5 reps at 100 kg"]);
});

Deno.test("a saved block at a place the day does not count is not counted", () => {
  const a = answer([saved(0, "warm-up", { entries: [set("Row")] })]);
  assertEquals([a.total, a.logged.length, a.trained], [4, 0, false]);
});

Deno.test("a day with no block that counts is never complete", () => {
  const a = dayLogAnswer({ written: [{ sort_order: 0, block_type: "warm-up" }], saved: [], units: "lbs" });
  assertEquals([a.total, a.complete, a.trained], [0, false, false]);
});

Deno.test("the page's state: each saved block by its place, and the answer beside it", () => {
  const s = dayLogState({
    written: WRITTEN,
    rows: [{ sort_order: 4, block_type: "metcon", rx: null, capped: null, rpe: 8, notes: null, score: "5+3", entries: [] }],
    units: "lbs",
  });
  assertEquals(Object.keys(s.blocks), ["4"]);
  assertEquals([s.blocks[4].rx, s.blocks[4].capped, s.blocks[4].score], [false, false, "5+3"]);
  assertEquals(s.day.logged.map((b) => b.sort_order), [4]);
});

Deno.test("a row block's Rx flag and effort come from its sets", () => {
  assertEquals(rowBlockRxAndEffort([{ claim: "rx", rpe: 6 }, { claim: "rx", rpe: 8 }]), { rx: true, rpe: 8 });
  assertEquals(rowBlockRxAndEffort([{ claim: "rx", rpe: null }, { claim: "mod", rpe: 7 }]), { rx: false, rpe: 7 });
  // No effort given: none is saved.
  assertEquals(rowBlockRxAndEffort([{ claim: "rx" }]), { rx: true, rpe: null });
  // Nothing claimed: not Rx.
  assertEquals(rowBlockRxAndEffort([]), { rx: false, rpe: null });
});

Deno.test("a program metcon is given no percentile, band or expected score (owner, 2026-12-17)", () => {
  const save = repoFile("supabase/functions/save-workout-block/index.ts") ?? "";
  assert(save, "the save is read");
  for (const gone of ["scoreLoggedMetcon", "metcon-score", "performance_tier:", "median_benchmark:", "excellent_benchmark:", "percentile:", "expected_benchmark"]) {
    assert(!save.includes(gone), `the save still has ${gone}`);
  }
  assertEquals(repoFile("supabase/functions/_shared/metcon-score.ts"), null, "the scorer is gone");
  // Nothing is worked out when a week is written or a block is changed.
  assert(!(repoFile("supabase/functions/generate-program-v3/index.ts") ?? "x recomputeBenchmarks").includes("recomputeBenchmarks"), "the member's program writer works out no benchmark");
  assert(!(repoFile("supabase/functions/_shared/block-edit.ts") ?? "x computeBlockBenchmark").includes("computeBlockBenchmark"), "a block edit works out no benchmark");
  // And none is told to the Coach or shown on the day.
  assert(!(repoFile("supabase/functions/_shared/v3-workout-prose.ts") ?? "x expected_benchmark").includes("expected_benchmark"), "the Coach is not told expected results");
  assert(!(repoFile("supabase/functions/_shared/logged-block-summary.ts") ?? "x percentile").includes("percentile"), "the logged summary has no percentile line");
  assertEquals(repoFile("src/pages/StartWorkoutPage.tsx"), null, "the older logging page is gone");
  assertEquals(repoFile("src/lib/metconScoring.ts"), null, "and its scorer with it");
});

Deno.test("a result is filed under the length its written block states for itself", () => {
  assertEquals(writtenDomain({ focus: "short" }), "short");
  assertEquals(writtenDomain({ focus: "medium · build, sustained threshold · mixed_modal_conditioning", target_minutes: 16 }), "medium");
  assertEquals(writtenDomain({ focus: " Long" }), "long");
  // Nothing stated: nothing is made up; the save then reads the block's text.
  for (const none of [null, undefined, {}, { focus: null }, { focus: "" }, { focus: "sprint" }, { focus: "shortish" }]) assertEquals(writtenDomain(none), null);
});

Deno.test("the day page and its logger work none of this out", () => {
  const logger = repoFile("src/components/blockLog.tsx") ?? "";
  const page = repoFile("src/pages/DayPage.tsx") ?? "";
  assert(logger && page, "the two files are read");
  for (const gone of ["scoreMetcon", "deriveTimeDomain", "getPerformanceTier", "parseClock", "blockFullyLogged", "Math.max(...rpes)", "percentile:", "time_domain", "cardio_work_seconds", "capped_reps", "metconRoundSize", "parseCapProgress"]) {
    assert(!logger.includes(gone), `blockLog.tsx still has ${gone}`);
  }
  for (const gone of ["dayProgress", "from('workout_logs')", "from('workout_log_blocks')", "from('workout_log_entries')", "from('athlete_profiles')"]) {
    assert(!page.includes(gone), `DayPage.tsx still has ${gone}`);
  }
  assert(page.includes("'day-log'") && page.includes("'save-workout-block'"), "the page reads the day's log and saves through the server");
  assertEquals(repoFile("src/lib/dayProgress.ts"), null, "the browser's own day-progress working is gone");
  const save = repoFile("supabase/functions/save-workout-block/index.ts") ?? "";
  assert(save.includes("writtenDomain") && save.includes("typedTimeSeconds") && save.includes("rowBlockRxAndEffort") && save.includes("cappedRepsOf") && save.includes("dayLogState"), "the save works them out");
  assert(!/block\.time_domain\s*&&/.test(save), "a time domain sent by a page is not used");
});

Deno.test("the date trained is the member's own, worked out by the save", () => {
  const page = repoFile("src/pages/DayPage.tsx") ?? "";
  const save = repoFile("supabase/functions/save-workout-block/index.ts") ?? "";
  assert(page && save, "the two files are read");
  assert(!page.includes("localDateString") && !page.includes("workout_date"), "the day page sends no date");
  assert(save.includes("memberDay(zoneRead.timezone).date"), "the save works the date out from the saved time zone");
  assert(!save.includes("body.workout_date"), "a date sent by a page is not used");
  assert(save.includes("performed_date: priorPerformedDate ?? dateStr"), "a new block takes the member's date, not the database's");
  // Nine in the evening in Los Angeles is already the next day in UTC.
  const evening = new Date("2026-12-17T05:00:00Z");
  assertEquals(memberDay("America/Los_Angeles", evening).date, "2026-12-16");
  assertEquals(memberDay("UTC", evening).date, "2026-12-17");
  assertEquals(memberDay("Australia/Sydney", evening).date, "2026-12-17");
  // No zone on file reads as UTC.
  assertEquals(memberDay(null, evening).date, "2026-12-17");
});

Deno.test("the day's state carries each loggable block's form and its ticked movements, by the block's place", () => {
  const mv = (id: string, block_id: string, o: Record<string, unknown> = {}) => ({
    id, block_id, movement: id, sort_order: 0, sets: null, reps: null, rep_scheme: null, weight: null, weight_unit: null,
    time_seconds: null, distance: null, distance_unit: null, calories: null, ...o,
  });
  const state = dayLogState({
    written: [
      { id: "w0", sort_order: 0, block_type: "warm-up" }, { id: "w1", sort_order: 1, block_type: "strength" },
      { id: "w2", sort_order: 2, block_type: "metcon" }, { id: "w3", sort_order: 3, block_type: "cardio" },
    ],
    movements: [mv("Row", "w0"), mv("Squat", "w1", { sets: 2, reps: 5, weight: 100 }), mv("Burpee", "w2", { reps: 10 }), mv("Bike", "w3")],
    rows: [{
      sort_order: 1, block_type: "strength", rx: true, capped: null, rpe: 7, notes: null, score: null,
      entries: [1, 2].map((n) => ({ movement: "Squat", set_number: n, reps: 5, weight: 100, weight_unit: "kg", hold_seconds: null, distance: null, distance_unit: null, rpe: 7, calories: null, faults_observed: null, completed: true, claim: "rx", program_movement_id: "Squat" })),
    }] as never,
    units: "kg",
  });
  // Strength and metcon have a form; a warm-up and cardio have none.
  assertEquals(Object.keys(state.forms), ["1", "2"]);
  const strength = state.forms[1];
  assert(strength.type === "rows");
  assertEquals([strength.tasks[0].claim, strength.tasks[0].rpe, strength.tasks[0].movements[0].rows.length], ["rx", 7, 2]);
  const metcon = state.forms[2];
  assert(metcon.type === "metcon");
  assertEquals([metcon.claim, metcon.movements[0].value], [null, "10"]);
  assertEquals(state.ticks, { 1: ["Squat"] });
  // Without the written movements (nothing read) there are no forms to draw wrongly.
  assertEquals(dayLogState({ written: [{ sort_order: 1, block_type: "strength" }], rows: [], units: "lbs" }).forms, {});
});
