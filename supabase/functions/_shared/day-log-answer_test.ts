// deno test supabase/functions/_shared/day-log-answer_test.ts --no-check --allow-read --allow-env
//
// Stage 4b-1: where a program day stands, a metcon's score, a typed time and
// a row block's Rx flag and effort are worked out on the server. These tests
// hold the rule (owner, 2026-12-16) and that the page no longer works any of
// it out.
import { assert, assertEquals } from "jsr:@std/assert";
import { dayLogAnswer, dayLogState, rowBlockRxAndEffort, type SavedDayBlock } from "./day-log-answer.ts";
import { performanceTier, scoreKindOf, scoreLoggedMetcon } from "./metcon-score.ts";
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
    saved(4, "metcon", { score: "7:42", rx: true, percentile: 61 }),
  ]);
  assertEquals([a.total, a.logged.length, a.left.length, a.trained, a.complete], [4, 4, 0, true, true]);
  assertEquals(a.logged.map((b) => b.label), ["Skills", "Strength", "Accessory", "Metcon"]);
  assertEquals(a.logged[1].line, "3×5 at 100 lbs");
  assertEquals(a.logged[3].line, "7:42 · Rx · 61st percentile");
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
    rows: [{ sort_order: 4, block_type: "metcon", rx: null, capped: null, rpe: 8, notes: null, score: "5+3", entries: [], percentile: 40, median_benchmark: "6+0", excellent_benchmark: "8+0" }],
    units: "lbs",
  });
  assertEquals(Object.keys(s.blocks), ["4"]);
  assertEquals([s.blocks[4].rx, s.blocks[4].capped, s.blocks[4].score, s.blocks[4].percentile], [false, false, "5+3", 40]);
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

const BENCH = {
  median_score: "8:00", excellent_score: "6:00",
  cohort_anchors: [{ p: 10, score: "12:00" }, { p: 25, score: "10:00" }, { p: 50, score: "8:00" }, { p: 75, score: "7:00" }, { p: 90, score: "6:00" }, { p: 99, score: "5:00" }],
};

Deno.test("a metcon result is scored against its written block", () => {
  const s = scoreLoggedMetcon({ result: "7:30", capped: false, format: "for_time", benchmark: BENCH });
  assertEquals(s, { percentile: 63, performance_tier: "Good", median_benchmark: "8:00", excellent_benchmark: "6:00" });
  // Rounds for time is a time too.
  assertEquals(scoreLoggedMetcon({ result: "7:30", capped: false, format: "rft", benchmark: BENCH }).percentile, 63);
});

Deno.test("what cannot be scored is not scored, and nothing is put in its place", () => {
  const none = { percentile: null, performance_tier: null };
  const kept = { median_benchmark: "8:00", excellent_benchmark: "6:00" };
  // A capped result has no finish time.
  assertEquals(scoreLoggedMetcon({ result: "12:00", capped: true, format: "for_time", benchmark: BENCH }), { ...none, ...kept });
  // Intervals, an EMOM and a block with no stored format have no single result to compare.
  for (const format of ["intervals", "emom", null]) assertEquals(scoreLoggedMetcon({ result: "7:30", capped: false, format, benchmark: BENCH }), { ...none, ...kept });
  // A time that is not written as a time.
  assertEquals(scoreLoggedMetcon({ result: "6'13", capped: false, format: "for_time", benchmark: BENCH }).percentile, null);
  // No benchmark on the written block.
  assertEquals(scoreLoggedMetcon({ result: "7:30", capped: false, format: "for_time", benchmark: null }), { ...none, median_benchmark: null, excellent_benchmark: null });
  // A benchmark with fewer than two anchors.
  assertEquals(scoreLoggedMetcon({ result: "7:30", capped: false, format: "for_time", benchmark: { median_score: "8:00", cohort_anchors: [{ p: 50, score: "8:00" }] } }).percentile, null);
  assertEquals([scoreKindOf("for_time"), scoreKindOf("rft"), scoreKindOf("amrap"), scoreKindOf("emom"), scoreKindOf(undefined)], ["for_time", "for_time", "amrap", null, null]);
});

Deno.test("the scorer's answers, held as they were when the older page's own scorer was retired (2026-12-17)", () => {
  const amrap = { median_score: "6+0", excellent_score: "9+0", cohort_anchors: [{ p: 10, score: "3+0" }, { p: 50, score: "6+0" }, { p: 90, score: "9+0" }, { p: 99, score: "11+5" }] };
  // Each of these was the same from the page's scorer and the server's.
  const cases: Array<[string, "for_time" | "amrap", typeof BENCH, number | null, string | null]> = [
    ["4:10", "for_time", BENCH, 99, "Elite"], ["5:00", "for_time", BENCH, 99, "Elite"], ["6:30", "for_time", BENCH, 83, "Advanced"],
    ["7:59", "for_time", BENCH, 50, "Average"], ["9:15", "for_time", BENCH, 34, "Below Average"], ["13:00", "for_time", BENCH, 10, "Needs Improvement"],
    ["1:02:03", "for_time", BENCH, 10, "Needs Improvement"], ["12", "for_time", BENCH, null, null],
    ["2+4", "amrap", amrap, 10, "Needs Improvement"], ["6+0", "amrap", amrap, 50, "Average"], ["7+12", "amrap", amrap, 63, "Good"],
    ["12+0", "amrap", amrap, 99, "Elite"], ["5 + 3", "amrap", amrap, 37, "Below Average"],
  ];
  for (const [result, kind, bench, percentile, tier] of cases) {
    const server = scoreLoggedMetcon({ result, capped: false, format: kind, benchmark: bench });
    assertEquals([server.percentile, server.performance_tier], [percentile, tier], `${kind} ${result}`);
  }
  assertEquals([1, 24, 25, 39, 40, 59, 60, 74, 75, 89, 90, 99].map((p) => performanceTier(p)),
    ["Needs Improvement", "Needs Improvement", "Below Average", "Below Average", "Average", "Average", "Good", "Good", "Advanced", "Advanced", "Elite", "Elite"]);
  assertEquals(repoFile("src/pages/StartWorkoutPage.tsx"), null, "the older logging page is gone");
  assertEquals(repoFile("src/lib/metconScoring.ts"), null, "and its scorer with it");
});

Deno.test("a typed time: minutes:seconds as written, and a bare number is minutes", () => {
  assertEquals(typedTimeSeconds("12:34"), 754);
  assertEquals(typedTimeSeconds("1:02:03"), 3723);
  assertEquals(typedTimeSeconds("12"), 720);
  assertEquals(typedTimeSeconds("12.5"), 750);
  assertEquals(typedTimeSeconds(" 20 "), 1200);
  // Not a time: nothing is saved in its place.
  for (const t of ["", "  ", "abc", "12:75", "6'13", "0", null, undefined]) assertEquals(typedTimeSeconds(t), null);
  assertEquals([clockText(480), clockText(754), clockText(59)], ["8:00", "12:34", "0:59"]);
});

Deno.test("a capped member's progress: a total as typed; rounds and reps only when the piece has a round of one size", () => {
  // 10 + 15 reps a round; the calorie row counts no reps.
  const rounds = roundSizeOf([{ rep_scheme: [10, 10, 10] }, { rep_scheme: [15, 15, 15] }, { rep_scheme: null }]);
  assertEquals(rounds, 25);
  assertEquals(cappedRepsOf("4+7", rounds), 107);
  assertEquals(cappedRepsOf(" 4 + 7 ", rounds), 107);
  assertEquals(cappedRepsOf("43", rounds), 43);
  assertEquals(cappedRepsOf("43 reps", rounds), 43);
  // A ladder (21-15-9) or a chipper has no round of one size: rounds and reps are not read as some other number.
  assertEquals(roundSizeOf([{ rep_scheme: [21, 15, 9] }]), null);
  assertEquals(roundSizeOf([{ rep_scheme: null }, {}]), null);
  assertEquals(cappedRepsOf("4+7", null), null);
  assertEquals(cappedRepsOf("43", null), 43);
  for (const t of ["", "  ", "lots", "4+", "+7", "4.5", null, undefined]) assertEquals(cappedRepsOf(t, rounds), null);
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
  assert(save.includes("scoreLoggedMetcon") && save.includes("typedTimeSeconds") && save.includes("rowBlockRxAndEffort") && save.includes("cappedRepsOf") && save.includes("dayLogState"), "the save works them out");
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
