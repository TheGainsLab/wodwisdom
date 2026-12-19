// deno test supabase/functions/_shared/day-trained_test.ts --no-check --allow-env
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { blockHasWork, loadTrainedDayLogs, trainedDayLogs } from "./day-trained.ts";
import { evidenceFromRecord, summarizeEvidence } from "./program-evidence.ts";
import { recordOf } from "./fixtures/record-of.ts";
import { loadMonthFillStates, pickMonthToFill } from "./weekly-fill.ts";
import { memorySupa } from "./fixtures/memory-supa.ts";

const log = (id: string, source_id: string, status: string, workout_date = "2026-11-20") => ({ id, source_id, status, workout_date });

const sets = (log_id: string, n = 1, block_type = "strength") => ({ log_id, block_type, score: null, sets_logged: n });
const metcon = (log_id: string, score: string | null, lines = 3) => ({ log_id, block_type: "metcon", score, sets_logged: lines });

Deno.test("a day is trained when a set was logged or a metcon result was given, in progress or completed", () => {
  const got = trainedDayLogs(
    [log("l1", "d1", "completed"), log("l2", "d2", "in_progress"), log("l3", "d3", "in_progress")],
    [sets("l1"), metcon("l2", "8:41")], // l3 was opened but nothing was saved
  );
  assertEquals([...got.keys()].sort(), ["d1", "d2"]);
});

Deno.test("a log with no saved block does not make the day trained, even when it is marked completed", () => {
  assertEquals(trainedDayLogs([log("l1", "d1", "completed")], []).size, 0);
});

// The case that showed the old rule was wrong (2026-12-08): every block of a
// day saved empty with the note "Skipped due to travel". The metcon block
// still carries its movement lines, as a saved metcon block always does.
Deno.test("a day whose blocks were saved with nothing done is not trained", () => {
  const skipped = [sets("l1", 0, "skills"), sets("l1", 0), sets("l1", 0, "accessory"), metcon("l1", null, 3)];
  assertEquals(trainedDayLogs([log("l1", "d1", "completed")], skipped).size, 0);
  assertEquals(blockHasWork(metcon("l1", "  ")), false); // a blank result is no result
  // Owner, 2026-12-16: an Rx tap or an effort number counts too (an interval
  // piece has no result to type).
  assertEquals(blockHasWork({ ...metcon("l1", null), rx: true }), true);
  assertEquals(blockHasWork({ ...metcon("l1", null), rpe: 7 }), true);
  assertEquals(blockHasWork({ ...metcon("l1", null), rx: false, rpe: null }), false);
  // One logged set anywhere in the day, or the metcon's result, makes it trained.
  assertEquals(trainedDayLogs([log("l1", "d1", "completed")], [...skipped, sets("l1", 1, "accessory")]).size, 1);
  assertEquals(trainedDayLogs([log("l1", "d1", "completed")], [sets("l1", 0), metcon("l1", "4+2")]).size, 1);
});

Deno.test("a day with two logs is represented by the completed one", () => {
  const got = trainedDayLogs([log("a", "d1", "in_progress"), log("b", "d1", "completed"), log("c", "d1", "in_progress")], [sets("a"), sets("b"), sets("c")]);
  assertEquals(got.get("d1")!.id, "b");
});

// One program, month 1: week 1 (3 days) written, week 2 outline. Day 1 is
// completed, day 2 is in progress with one logged set, day 3 was opened and
// nothing was saved (or, when asked, has a metcon result).
function program(day3HasBlock: boolean) {
  const pw = (id: string, week: number, day: number, status: string) =>
    ({ id, program_id: "P", month_number: 1, week_num: week, day_num: day, status });
  const tables = {
    program_workouts: [pw("d1", 1, 1, "written"), pw("d2", 1, 2, "written"), pw("d3", 1, 3, "written"), pw("o1", 2, 1, "outline"), pw("o2", 2, 2, "outline"), pw("o3", 2, 3, "outline")],
    workout_logs: [
      { id: "l1", user_id: "U", source_type: "program", source_id: "d1", status: "completed", workout_date: "2026-11-16" },
      { id: "l2", user_id: "U", source_type: "program", source_id: "d2", status: "in_progress", workout_date: "2026-11-18" },
      { id: "l3", user_id: "U", source_type: "program", source_id: "d3", status: "in_progress", workout_date: "2026-11-19" },
    ],
    workout_log_blocks: [
      { id: "b1", log_id: "l1", block_type: "strength", block_label: "Strength", sort_order: 0 },
      { id: "b2", log_id: "l2", block_type: "strength", block_label: "Strength", sort_order: 0 },
      ...(day3HasBlock ? [{ id: "b3", log_id: "l3", block_type: "metcon", block_label: "Metcon", score: "8:41", sort_order: 0 }] : []),
    ],
    workout_log_entries: [
      { log_id: "l1", block_id: "b1", movement: "Back Squat", sets: 1, reps: 5, reps_completed: 5, weight: 100, weight_unit: "kg", completed: true, sort_order: 0 },
      { log_id: "l2", block_id: "b2", movement: "Back Squat", sets: 1, reps: 5, reps_completed: 5, weight: 100, weight_unit: "kg", completed: true, sort_order: 0 },
    ],
    program_month_skeletons: [{ program_id: "P", month_number: 1, created_at: "2026-11-15T00:00:00Z", last_fill_error: null, last_fill_attempt_at: null }],
    program_jobs: [],
  };
  return { ...memorySupa(tables), record: recordOf(tables) };
}
const NOW = new Date("2026-11-19T12:00:00Z"); // day 4 of the month: the clock has not opened week 2

Deno.test("an in-progress day is reported to the writer as done, with the blocks that were saved — not as NOT DONE", async () => {
  const { record } = program(true);
  const days = evidenceFromRecord(record, 2, 1);
  assertEquals(days.map((d) => `${d.day}:${d.status}`), ["1:logged", "2:logged", "3:logged"]);
  const day2 = days.find((d) => d.day === 2)!;
  assertEquals(day2.blocks.length, 1);
  assertEquals(day2.blocks[0].movements[0].movement, "Back Squat");
  const text = summarizeEvidence(days, NOW);
  assertEquals(text.includes("NOT DONE"), false);
  assertEquals(text.includes("Week 1 Day 2 (2026-11-18): Strength: Back Squat 5 reps at 100 kg"), true);
});

Deno.test("opening a week and reading what was trained agree: the days that open week 2 are exactly the days the writer is told were done", async () => {
  for (const day3HasBlock of [true, false]) {
    const { supa, record } = program(day3HasBlock);
    const pick = pickMonthToFill(await loadMonthFillStates(supa, "P", "U"), NOW);
    const evidence = evidenceFromRecord(record, 2, 1);
    const allDone = evidence.every((d) => d.status === "logged");
    assertEquals(pick.action === "fill", allDone, `day 3 saved a block: ${day3HasBlock}`);
    assertEquals(allDone, day3HasBlock);
  }
});

Deno.test("the loader asks for in-progress and completed logs of this athlete's program days only", async () => {
  const { supa } = program(true);
  assertEquals([...(await loadTrainedDayLogs(supa, "U", ["d1", "d2", "d3"])).keys()].sort(), ["d1", "d2", "d3"]);
  assertEquals((await loadTrainedDayLogs(supa, "someone-else", ["d1", "d2", "d3"])).size, 0);
  assertEquals((await loadTrainedDayLogs(supa, "U", [])).size, 0);
});
