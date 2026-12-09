import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { previousCycleOf } from "./previous-cycle.ts";
import type { DayBlockRows, ProgramRows, TrainedRows } from "./member-record.ts";

const day = (id: string, month: number, status = "ready") =>
  ({ id, week_num: 1, day_num: 1, workout_text: null, sort_order: 0, status, month_number: month });
const program: ProgramRows = {
  program: { id: "p", name: "Program" },
  days: [day("m1d1", 1), day("m2d1", 2), day("m2d2", 2), day("m3d1", 3, "outline")],
};
const dayBlocks: DayBlockRows = {
  blocks: [
    { id: "w1", program_workout_id: "m1d1", block_type: "strength", time_cap_seconds: null },
    { id: "w2", program_workout_id: "m2d1", block_type: "strength", time_cap_seconds: null },
    { id: "w3", program_workout_id: "m2d1", block_type: "metcon", time_cap_seconds: 420 },
    { id: "w4", program_workout_id: "m2d2", block_type: "strength", time_cap_seconds: null },
    { id: "w5", program_workout_id: "m2d2", block_type: "metcon", time_cap_seconds: null },
    { id: "w6", program_workout_id: "m2d2", block_type: "accessory", time_cap_seconds: null },
  ],
  movements: [
    { block_id: "w1", movement: "Deadlift", weight: 400, weight_unit: "lbs", target_pct_1rm: 95, counts_toward: "deadlift" },
    { block_id: "w2", movement: "Back Squat", weight: 225, weight_unit: "lbs", target_pct_1rm: 75, counts_toward: "back_squat" },
    { block_id: "w4", movement: "Pause Back Squat", weight: 245, weight_unit: "lbs", target_pct_1rm: 80, counts_toward: "back_squat" },
    { block_id: "w6", movement: "Dumbbell Row", weight: 50, weight_unit: "lbs", target_pct_1rm: null, counts_toward: "none" },
  ],
};
const set = (log_id: string, block_id: string, over: Record<string, unknown>) => ({
  log_id, block_id, movement: "", sets: null, reps: null, weight: null, weight_unit: "lbs", rpe: null, scaling_note: null,
  block_label: null, set_number: 1, reps_completed: null, hold_seconds: null, distance: null, distance_unit: null,
  calories: null, quality: null, variation: null, faults_observed: null, completed: true, skip_reason: null, ...over,
});
const logBlock = (id: string, log_id: string, block_type: string, over: Record<string, unknown> = {}) => ({
  id, log_id, block_type, block_label: null, block_text: "", score: null, rx: true, rpe: null, capped: null,
  capped_reps: null, notes: null, sort_order: 0, ...over,
});
const trained = {
  logs: [
    { id: "l1", source_id: "m1d1", workout_date: "2026-10-01", status: "completed" },
    { id: "l2", source_id: "m2d1", workout_date: "2026-11-03", status: "in_progress" },
    { id: "l3", source_id: "m2d2", workout_date: "2026-11-05", status: "completed" },
  ],
  savedBlocks: [
    { log_id: "l1", block_type: "strength", score: null, sets_logged: 1 },
    { log_id: "l2", block_type: "strength", score: null, sets_logged: 2 },
    // Saved, but nothing was done in it: the day is not trained.
    { log_id: "l3", block_type: "strength", score: null, sets_logged: 0 },
  ],
  blocks: [
    logBlock("b1", "l1", "strength", { notes: "month one note" }),
    logBlock("b2", "l2", "strength", { rpe: 8, notes: "  felt heavy  " }),
    logBlock("b3", "l2", "skills"),
    logBlock("b4", "l3", "strength", { notes: "skipped, travel" }),
  ],
  entries: [
    set("l1", "b1", { movement: "Deadlift", weight: 400, prescribed_weight: 400, counts_toward: "deadlift" }),
    set("l2", "b2", { movement: "Back Squat", weight: 225, prescribed_weight: 225, counts_toward: "back_squat" }),
    set("l2", "b2", { movement: "Back Squat", weight: 215, prescribed_weight: 225, counts_toward: "back_squat" }),
    set("l2", "b2", { movement: "Back Squat", weight: 300, prescribed_weight: 225, counts_toward: "back_squat", completed: false }),
    set("l2", "b3", { movement: "T2B", reps_completed: 12, counts_toward: "toes_to_bar" }),
    set("l2", "b3", { movement: "Toes-to-Bar", reps: 8, counts_toward: null }),
  ],
} as unknown as TrainedRows;

Deno.test("last cycle: month 1 has none, and neither does a month whose blocks the record does not hold", () => {
  assertEquals(previousCycleOf(program, dayBlocks, trained, 1, "lbs"), null);
  assertEquals(previousCycleOf(program, dayBlocks, trained, 5, "lbs"), null);
  assertEquals(previousCycleOf({ program: null, days: [] }, dayBlocks, trained, 3, "lbs"), null);
});

Deno.test("last cycle: only the month before the one being planned", () => {
  const got = previousCycleOf(program, dayBlocks, trained, 3, "lbs")!;
  assertEquals(got.program_id, "p");
  // Month 1's deadlift is not in it. The two squats share a tag; the row has
  // no lift tag and is listed under its written name.
  assertEquals(got.strength, [
    { lift: "back_squat", top_pct_1rm: 80, top_weight: 245, top_weight_unit: "lbs", sessions: 2, logged_avg_rpe: 8, logged_hit_rate: 50 },
    { lift: "Dumbbell Row", top_pct_1rm: null, top_weight: 50, top_weight_unit: "lbs", sessions: 1, logged_avg_rpe: null, logged_hit_rate: null },
  ]);
  assertEquals(got.conditioning, { metcons: 2, time_domains: { short: 1, medium: 0, long: 0, untimed: 1 } });
});

Deno.test("last cycle: what was logged counts by the trained-day rule and by tag", () => {
  const got = previousCycleOf(program, dayBlocks, trained, 3, "lbs")!;
  // l2 is still in progress and counts; l3 saved a block with nothing in it and does not.
  assertEquals(got.logged, true);
  assertEquals(got.last_completed_date, "2026-11-03");
  // The untagged set is not matched by its spelling.
  assertEquals(got.skill_volume, { toes_to_bar: { total_reps: 12, total_hold_seconds: 0, days: 1 } });
  assertEquals(got.block_notes, [{ date: "2026-11-03", block_type: "strength", note: "felt heavy" }]);
});

Deno.test("last cycle: nothing logged still gives what was written", () => {
  const got = previousCycleOf(program, dayBlocks, { logs: [], savedBlocks: [], blocks: [], entries: [] }, 3, "lbs")!;
  assertEquals(got.logged, false);
  assertEquals(got.last_completed_date, null);
  assertEquals(got.strength[0], { lift: "back_squat", top_pct_1rm: 80, top_weight: 245, top_weight_unit: "lbs", sessions: 2, logged_avg_rpe: null, logged_hit_rate: null });
  assertEquals(got.skill_volume, {});
  assertEquals(got.block_notes, []);
});

Deno.test("last cycle: a kg member's top weight is read in kg, and says so", () => {
  const kg: DayBlockRows = {
    blocks: dayBlocks.blocks,
    movements: [
      { block_id: "w2", movement: "Back Squat", weight: 100, weight_unit: "kg", target_pct_1rm: 75, counts_toward: "back_squat" },
      { block_id: "w4", movement: "Back Squat", weight: 110, weight_unit: "kg", target_pct_1rm: 80, counts_toward: "back_squat" },
      { block_id: "w6", movement: "Plank", weight: null, weight_unit: null, target_pct_1rm: null, counts_toward: "none" },
    ],
  };
  const got = previousCycleOf(program, kg, trained, 3, "kg")!;
  assertEquals([got.strength[0].top_weight, got.strength[0].top_weight_unit], [110, "kg"]);
  assertEquals([got.strength[1].top_weight, got.strength[1].top_weight_unit], [null, null]);
  // Read as lbs, as it was until now, the same weights give no top weight.
  assertEquals(previousCycleOf(program, kg, trained, 3, "lbs")!.strength[0].top_weight, null);
});
