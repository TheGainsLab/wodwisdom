import { assertEquals } from "jsr:@std/assert";
import { finishedMonths, programReview, programReviewList, type ProgramReviewInput } from "./program-review.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

const day = (id: string, month: number, week: number, dayNum: number, status = "written") =>
  ({ id, month_number: month, week_num: week, day_num: dayNum, status, workout_text: null, sort_order: 0 });
const log = (id: string, source_id: string, workout_date: string, status = "completed") => ({ id, source_id, workout_date, status });
const block = (id: string, log_id: string, block_type: string, o: Any = {}) =>
  ({ id, log_id, block_type, block_label: null, block_text: "", score: null, rx: false, rpe: null, capped: null, capped_reps: null, notes: null, sort_order: 0, ...o });
const set = (log_id: string, block_id: string, movement: string, o: Any = {}) =>
  ({ log_id, block_id, movement, sets: 1, reps: null, weight: null, weight_unit: "lbs", rpe: null, scaling_note: null, sort_order: 0, block_label: null, set_number: null, reps_completed: null, hold_seconds: null, distance: null, distance_unit: null, calories: null, quality: null, variation: null, faults_observed: null, completed: true, skip_reason: null, ...o });

/** A month from its logs: the rows the rule reads are made from the same blocks and sets. */
function input(o: { days: Any[]; logs: Any[]; blocks: Any[]; entries: Any[]; written?: { blocks: Any[]; movements: Any[] }; lifts?: Any; units?: string; activities?: Any[]; month?: number }): ProgramReviewInput {
  const savedBlocks = o.blocks.map((b) => ({
    log_id: b.log_id,
    block_type: b.block_type,
    score: b.score,
    sets_logged: o.entries.filter((e) => e.block_id === b.id && e.completed !== false).length,
  }));
  return {
    month: o.month ?? 1,
    days: o.days,
    trained: { logs: o.logs, savedBlocks, blocks: o.blocks, entries: o.entries },
    dayBlocks: o.written ?? { blocks: [], movements: [] },
    profile: { lifts: o.lifts ?? {}, units: o.units ?? "lbs" },
    activities: o.activities ?? [],
  };
}

Deno.test("attendance counts the days trained of the days written, week by week, this month only", () => {
  const r = programReview(input({
    days: [day("a", 1, 1, 1), day("b", 1, 1, 2), day("c", 1, 2, 1), day("o", 1, 2, 2, "outline"), day("x", 2, 1, 1)],
    logs: [log("la", "a", "2026-11-02"), log("lc", "c", "2026-11-09", "in_progress"), log("lx", "x", "2026-12-01")],
    blocks: [block("ba", "la", "strength"), block("bc", "lc", "metcon", { score: "5:10" }), block("bx", "lx", "strength")],
    entries: [set("la", "ba", "Back Squat", { reps: 5, weight: 225 }), set("lx", "bx", "Back Squat", { reps: 5, weight: 225 })],
  }));
  assertEquals(r.attendance.trained, 2);
  assertEquals(r.attendance.written, 3); // the outline day is not a written day
  assertEquals(r.attendance.weeks, [
    { week: 1, days: [{ day: 1, trained: true }, { day: 2, trained: false }] },
    { week: 2, days: [{ day: 1, trained: true }] },
  ]);
  assertEquals([r.from, r.to], ["2026-11-02", "2026-11-09"]);
  assertEquals(r.strength.items.map((i) => i.sessions.length), [1]); // month 2's squat is not in month 1
  // Every count the page shows beside a list is counted here, not by the page (build 20).
  assertEquals(r.counts.weeks, { "1": 1, "2": 1 });
  assertEquals([r.counts.strength.items, r.counts.metcons, r.counts.outside], [r.strength.items.length, r.metcons.length, r.outside.length]);
  assertEquals(Object.values(r.counts.strength.sessions), [1]);
});

Deno.test("a day whose blocks were saved with nothing done is not trained, and its note is not shown", () => {
  const r = programReview(input({
    days: [day("a", 1, 1, 1)],
    logs: [log("la", "a", "2026-11-02")],
    blocks: [block("ba", "la", "strength", { notes: "Skipped due to travel" }), block("bm", "la", "metcon", { notes: "Skipped due to travel" })],
    entries: [set("la", "bm", "Burpee", { reps: 10 })], // a metcon's lines are saved whether or not it was done
  }));
  assertEquals(r.attendance.trained, 0);
  assertEquals(r.strength, { items: [], notes: [] });
  assertEquals(r.metcons, []);
  assertEquals([r.from, r.to], [null, null]);
});

Deno.test("a lift is grouped across the month with its sets, weight, percentage of the saved max, effort and note", () => {
  const r = programReview(input({
    days: [day("a", 1, 1, 1), day("b", 1, 2, 1)],
    logs: [log("la", "a", "2026-11-02"), log("lb", "b", "2026-11-09")],
    blocks: [block("ba", "la", "strength", { rpe: 7, notes: "Lost brace" }), block("bb", "lb", "strength")],
    entries: [
      ...[1, 2, 3].map((n) => set("la", "ba", "Back Squat", { reps: 5, weight: 225, set_number: n })),
      set("lb", "bb", "Back Squat", { reps: 3, weight: 240, set_number: 1, rpe: 8 }),
      set("lb", "bb", "Back Squat", { reps: 3, weight: 240, set_number: 2, rpe: 9 }),
      set("lb", "bb", "Back Squat", { reps: 3, weight: 240, set_number: 3, completed: false }), // marked not done
    ],
    written: {
      blocks: [{ id: "wa", program_workout_id: "a", block_type: "strength" }, { id: "wb", program_workout_id: "b", block_type: "strength" }],
      movements: [{ block_id: "wa", movement: "Back Squat", counts_toward: "back_squat" }, { block_id: "wb", movement: "Back Squat", counts_toward: "back_squat" }],
    },
    lifts: { back_squat: 300 },
  }));
  assertEquals(r.strength.items, [{
    name: "Back Squat",
    total: null,
    sessions: [
      { date: "2026-11-02", lines: [{ what: "3×5", weight: "225 lbs", pct: "75% of max" }], effort: 7, note: "Lost brace" },
      { date: "2026-11-09", lines: [{ what: "2×3", weight: "240 lbs", pct: "80% of max" }], effort: 9, note: null },
    ],
  }]);
  assertEquals(r.strength.notes, []);
});

Deno.test("no saved max, or a movement not tagged to a lift, shows no percentage", () => {
  const rows = {
    days: [day("a", 1, 1, 1)],
    logs: [log("la", "a", "2026-11-02")],
    blocks: [block("ba", "la", "strength")],
    entries: [set("la", "ba", "Back Squat", { reps: 5, weight: 225 })],
  };
  const tagged = { blocks: [{ id: "wa", program_workout_id: "a", block_type: "strength" }], movements: [{ block_id: "wa", movement: "Back Squat", counts_toward: "back_squat" }] };
  assertEquals(programReview(input({ ...rows, written: tagged, lifts: {} })).strength.items[0].sessions[0].lines[0].pct, "");
  // The name is never read: with no tag there is no lift to compare with.
  assertEquals(programReview(input({ ...rows, lifts: { back_squat: 300 } })).strength.items[0].sessions[0].lines[0].pct, "");
  // A weight logged in the other unit is not compared with the max.
  const kg = { ...rows, entries: [set("la", "ba", "Back Squat", { reps: 5, weight: 100, weight_unit: "kg" })] };
  assertEquals(programReview(input({ ...kg, written: tagged, lifts: { back_squat: 300 } })).strength.items[0].sessions[0].lines[0].pct, "");
});

Deno.test("a note on a strength block with two lifts is listed with the block's notes, not under either lift", () => {
  const r = programReview(input({
    days: [day("a", 1, 1, 1)],
    logs: [log("la", "a", "2026-11-02")],
    blocks: [block("ba", "la", "strength", { notes: "Balance rpe 5" })],
    entries: [set("la", "ba", "Snatch", { reps: 2, weight: 60 }), set("la", "ba", "Snatch Balance", { reps: 3, weight: 50, sort_order: 1 })],
  }));
  assertEquals(r.strength.items.map((i) => [i.name, i.sessions[0].note]), [["Snatch", null], ["Snatch Balance", null]]);
  assertEquals(r.strength.notes, [{ date: "2026-11-02", movements: ["Snatch", "Snatch Balance"], note: "Balance rpe 5" }]);
});

Deno.test("skills carry the month's total in the unit logged, no effort, and their notes are listed with the block", () => {
  const r = programReview(input({
    days: [day("a", 1, 1, 1), day("b", 1, 1, 2)],
    logs: [log("la", "a", "2026-11-02"), log("lb", "b", "2026-11-03")],
    blocks: [block("ba", "la", "skills", { rpe: 6, notes: "Time 7'13" }), block("bb", "lb", "skills")],
    entries: [
      set("la", "ba", "Double Under", { sets: 3, reps: 50 }),
      set("la", "ba", "Handstand Walk", { sets: 4, distance: 15, distance_unit: "m", sort_order: 1 }),
      set("lb", "bb", "Double Under", { sets: 2, reps_completed: 40, reps: 50 }),
      set("lb", "bb", "L Sit", { sets: 2, hold_seconds: 25, sort_order: 1 }),
    ],
  }));
  assertEquals(r.skills.items.map((i) => [i.name, i.total, i.sessions.length]), [["Double Under", "230 reps", 2], ["Handstand Walk", "60 m", 1], ["L Sit", "50 s", 1]]);
  assertEquals(r.skills.items[0].sessions.map((s) => [s.lines[0].what, s.effort, s.note]), [["3×50", null, null], ["2×40", null, null]]);
  assertEquals(r.skills.items[1].sessions[0].lines, [{ what: "4×15 m", weight: "", pct: "" }]);
  assertEquals(r.skills.notes, [{ date: "2026-11-02", movements: ["Double Under", "Handstand Walk"], note: "Time 7'13" }]);
});

Deno.test("items are ordered most-trained first", () => {
  const r = programReview(input({
    days: [day("a", 1, 1, 1), day("b", 1, 1, 2)],
    logs: [log("la", "a", "2026-11-02"), log("lb", "b", "2026-11-03")],
    blocks: [block("ba", "la", "accessory"), block("bb", "lb", "accessory")],
    entries: [set("la", "ba", "Plank", { hold_seconds: 60 }), set("la", "ba", "Row", { reps: 10, sort_order: 1 }), set("lb", "bb", "Row", { reps: 10 })],
  }));
  assertEquals(r.accessory.items.map((i) => i.name), ["Row", "Plank"]);
});

Deno.test("a metcon is shown only with a result: as written when done as written, as logged when modified", () => {
  const r = programReview(input({
    days: [day("a", 1, 1, 1), day("b", 1, 1, 2), day("c", 1, 1, 3)],
    logs: [log("la", "a", "2026-11-02"), log("lb", "b", "2026-11-03"), log("lc", "c", "2026-11-04")],
    blocks: [
      block("ba", "la", "metcon", { score: "4+2", rx: true, rpe: 8 }),
      block("bb", "lb", "metcon", { score: "12:30", rx: false, capped: true, notes: "Scaled the bar" }),
      block("bc", "lc", "metcon"), // no result
      block("sc", "lc", "strength"),
    ],
    entries: [
      set("la", "ba", "Burpee", { reps: 99 }),
      set("lb", "bb", "Power Clean", { reps: 30, weight: 115 }),
      set("lc", "bc", "Burpee", { reps: 10 }),
      set("lc", "sc", "Deadlift", { reps: 5, weight: 300 }),
    ],
    written: {
      blocks: [
        { id: "wa", program_workout_id: "a", block_type: "metcon", block_scheme: "AMRAP 8" },
        { id: "wb", program_workout_id: "b", block_type: "metcon", block_scheme: "For time" },
      ],
      movements: [
        { block_id: "wa", movement: "Ski Erg", calories: 12 },
        { block_id: "wa", movement: "Burpee", reps: 8 },
        { block_id: "wb", movement: "Power Clean", reps: 30, weight: 135, weight_unit: "lbs" },
      ],
    },
  }));
  assertEquals(r.attendance.trained, 3);
  assertEquals(r.metcons, [
    { date: "2026-11-02", format: "AMRAP 8", lines: ["Ski Erg — 12 cal", "Burpee — 8 reps"], result: "4+2", capped: false, effort: 8, rx: true, note: null },
    { date: "2026-11-03", format: "For time", lines: ["Power Clean — 30 reps · 115lbs"], result: "12:30", capped: true, effort: null, rx: false, note: "Scaled the bar" },
  ]);
});

Deno.test("training outside the program is listed between the first and last day trained", () => {
  const r = programReview(input({
    days: [day("a", 1, 1, 1), day("b", 1, 1, 2)],
    logs: [log("la", "a", "2026-11-02"), log("lb", "b", "2026-11-09")],
    blocks: [block("ba", "la", "strength"), block("bb", "lb", "strength")],
    entries: [set("la", "ba", "Deadlift", { reps: 5 }), set("lb", "bb", "Deadlift", { reps: 5 })],
    activities: [
      { date: "2026-11-05", raw_text: "5k run", activity_type: "run", duration_minutes: 28 },
      { date: "2026-11-01", raw_text: "Swim", activity_type: "swim", duration_minutes: 30 },
      { date: "2026-11-10", raw_text: "Hike", activity_type: "hike", duration_minutes: 90 },
    ],
  }));
  assertEquals(r.outside, [{ date: "2026-11-05", text: "5k run", minutes: 28 }]);
});

Deno.test("a month is finished once a later month is built, and one with nothing logged is not listed", () => {
  const days = [day("a", 1, 1, 1), day("b", 2, 1, 1), day("c", 3, 1, 1), day("d", 4, 1, 1, "outline")];
  assertEquals(finishedMonths(days), [1, 2, 3]);
  assertEquals(finishedMonths([day("a", 1, 1, 1)]), []);
  const list = programReviewList(days, {
    logs: [log("la", "a", "2026-10-05"), log("lc", "c", "2026-12-01"), log("lc2", "c", "2026-12-01", "in_progress")],
    savedBlocks: [
      { log_id: "la", block_type: "strength", score: null, sets_logged: 3 },
      { log_id: "lc", block_type: "metcon", score: "5:00", sets_logged: 2 },
    ],
  });
  assertEquals(list, [
    { month: 3, from: "2026-12-01", to: "2026-12-01", trained: 1 },
    { month: 1, from: "2026-10-05", to: "2026-10-05", trained: 1 },
  ]);
});
