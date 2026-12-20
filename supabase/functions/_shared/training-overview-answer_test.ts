import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { last7StrengthBlockIds, type OverviewBlock, overviewAnswer, poolAnswer, shiftDate } from "./training-overview-answer.ts";

const block = (o: Partial<OverviewBlock> & { id: string; log_id: string }): OverviewBlock => ({
  block_type: "strength", score: null, rx: null, rpe: null, performed_date: null, sets_logged: 0, ...o,
});
const TODAY = "2026-12-17";
const base = { logs: [], blocks: [], engineDates: [], programs: [], days: [], weights: [], today: TODAY };

Deno.test("shiftDate moves a date by whole days, across a month and a year", () => {
  assertEquals(shiftDate("2026-12-17", -30), "2026-11-17");
  assertEquals(shiftDate("2026-01-03", -7), "2025-12-27");
});

Deno.test("counts: a program day counts once however many logs or blocks; an Engine session counts each time", () => {
  const a = overviewAnswer({
    ...base,
    logs: [
      { id: "l1", source_id: "d1", workout_date: "2026-12-10", status: "completed" },
      { id: "l2", source_id: "d1", workout_date: "2026-12-11", status: "in_progress" },
      { id: "l3", source_id: null, workout_date: "2026-10-01", status: "completed" },
    ],
    blocks: [
      block({ id: "b1", log_id: "l1", sets_logged: 3 }),
      block({ id: "b2", log_id: "l1", block_type: "metcon", rx: true }),
      block({ id: "b3", log_id: "l2", sets_logged: 1 }),
      block({ id: "b4", log_id: "l3", sets_logged: 1 }),
    ],
    engineDates: ["2026-12-16", "2026-12-16", "2026-09-01"],
  });
  assertEquals(a.counts.program, { total: 2, last30: 1 });
  assertEquals(a.counts.engine, { total: 3, last30: 2 });
  assertEquals(a.counts.total, 5);
  assertEquals(a.counts.last30, 3);
});

Deno.test("counts: the last 30 days run from the member's own date, and the 30th day back is inside", () => {
  const rows = { ...base, engineDates: ["2026-11-17", "2026-11-16"] };
  assertEquals(overviewAnswer({ ...rows, today: "2026-12-17" }).counts.engine.last30, 1);
  // The same sessions for a member whose date is already the 18th.
  assertEquals(overviewAnswer({ ...rows, today: "2026-12-18" }).counts.engine.last30, 0);
});

Deno.test("counts: a log with nothing in it does not count; a finished log of the oldest kind (no saved blocks) does", () => {
  const a = overviewAnswer({
    ...base,
    logs: [
      { id: "l1", source_id: "d1", workout_date: "2026-12-10", status: "completed" },
      { id: "l2", source_id: "d2", workout_date: "2026-12-11", status: "completed" },
      { id: "l3", source_id: "d3", workout_date: "2026-12-12", status: "in_progress" },
    ],
    blocks: [block({ id: "b1", log_id: "l1" }), block({ id: "b2", log_id: "l1", block_type: "metcon" })],
  });
  assertEquals(a.counts.program.total, 1);
});

Deno.test("programs: the three newest, with days trained and logged blocks by kind", () => {
  const a = overviewAnswer({
    ...base,
    programs: [
      { id: "p1", name: "One", created_at: "2026-01-01T00:00:00Z" },
      { id: "p2", name: "Two", created_at: "2026-02-01T00:00:00Z" },
      { id: "p3", name: "Three", created_at: "2026-03-01T00:00:00Z" },
      { id: "p4", name: "Four", created_at: "2026-04-01T00:00:00Z" },
    ],
    days: [{ id: "d1", program_id: "p4" }, { id: "d2", program_id: "p4" }, { id: "d9", program_id: "p1" }],
    logs: [
      { id: "l1", source_id: "d1", workout_date: "2026-12-10", status: "completed" },
      { id: "l2", source_id: "d2", workout_date: "2026-12-11", status: "in_progress" },
      { id: "l9", source_id: "d9", workout_date: "2026-01-11", status: "completed" },
    ],
    blocks: [
      block({ id: "b1", log_id: "l1", sets_logged: 3 }),
      block({ id: "b2", log_id: "l1", block_type: "metcon", score: "5:00" }),
      block({ id: "b3", log_id: "l2", block_type: "skills", sets_logged: 1 }),
      block({ id: "b4", log_id: "l2", block_type: "accessory" }),
      block({ id: "b9", log_id: "l9", sets_logged: 1 }),
    ],
  });
  assertEquals(a.programs.map((p) => p.id), ["p4", "p3", "p2"]);
  assertEquals(a.programs[0], { id: "p4", name: "Four", created_at: "2026-04-01T00:00:00Z", days_trained: 2, strength_blocks: 1, metcon_blocks: 1, skills_blocks: 1, accessory_blocks: 0 });
});

Deno.test("last 7 days: a block counts on the date it was done, not the session's date", () => {
  const logs = [{ id: "l1", source_id: "d1", workout_date: "2026-12-12", status: "completed" }];
  const blocks = [
    // Done before the window, in a session dated inside it.
    block({ id: "b1", log_id: "l1", sets_logged: 3, performed_date: "2026-12-05" }),
    block({ id: "b2", log_id: "l1", block_type: "metcon", score: "5:00" }),
    block({ id: "b3", log_id: "l1", block_type: "warm-up", sets_logged: 1 }),
  ];
  assertEquals(last7StrengthBlockIds(logs, blocks, TODAY), []);
  const a = overviewAnswer({ ...base, logs, blocks, weights: [{ block_id: "b1", movement: "Back Squat", weight: 300, weight_unit: "lbs" }] });
  assertEquals(a.last7, { sessions: 1, block_types: [{ kind: "metcon", count: 1 }], top_set: null });
});

Deno.test("last 7 days: the heaviest strength set is compared in pounds and shown as logged", () => {
  const logs = [{ id: "l1", source_id: "d1", workout_date: "2026-12-15", status: "in_progress" }];
  const blocks = [block({ id: "b1", log_id: "l1", sets_logged: 2 }), block({ id: "b2", log_id: "l1", sets_logged: 1, performed_date: "2026-12-16" })];
  assertEquals(last7StrengthBlockIds(logs, blocks, TODAY).sort(), ["b1", "b2"]);
  const a = overviewAnswer({
    ...base, logs, blocks,
    weights: [
      { block_id: "b1", movement: "Deadlift", weight: 200, weight_unit: "lbs" },
      { block_id: "b2", movement: "Back Squat", weight: 100, weight_unit: "kg" },
      { block_id: "b1", movement: "Bench Press", weight: null, weight_unit: null },
    ],
  });
  assertEquals(a.last7.top_set, { movement: "Back Squat", weight: 100, unit: "kg", date: "2026-12-16" });
  assertEquals(a.last7.block_types, [{ kind: "strength", count: 2 }]);
});

Deno.test("add-training list: a day leaves once anything is logged on it, or it is on the calendar", () => {
  const day = (id: string, sort_order: number, status = "written") => ({ id, program_id: "p1", week_num: 1, day_num: sort_order, sort_order, status });
  const a = poolAnswer({
    programs: [{ id: "p1", name: "Plan", created_at: "2026-11-01T00:00:00Z" }],
    days: [day("d3", 3), day("d1", 1), day("d2", 2), day("d4", 4), day("d5", 5, "outline"), day("d6", 6)],
    logs: [
      // One block logged, never marked finished: trained.
      { id: "l1", source_id: "d1", workout_date: "2026-12-10", status: "in_progress" },
      // Marked finished with nothing in it: not trained, so it stays.
      { id: "l2", source_id: "d2", workout_date: "2026-12-11", status: "completed" },
    ],
    blocks: [block({ id: "b1", log_id: "l1", block_type: "metcon", rpe: 7 }), block({ id: "b2", log_id: "l2" })],
    written: [
      { program_workout_id: "d2", block_type: "metcon", block_label: null, block_scheme: "AMRAP 12", sort_order: 2, movements: [] },
      { program_workout_id: "d2", block_type: "strength", block_label: "Strength", block_scheme: null, sort_order: 1, movements: [{ movement: "Front Squat", sort_order: 1 }, { movement: "Back Squat", sort_order: 0 }] },
    ],
    scheduledDayIds: ["d4"],
    scheduledEngineIds: ["e1", "e1"],
    engineDayNumbers: [3, 3, null, 7],
  });
  assertEquals(a.program_days.map((d) => d.id), ["d2", "d3", "d6"]);
  assertEquals(a.program_days[0], { id: "d2", program_id: "p1", program_name: "Plan", week_num: 1, day_num: 2, summary: "Back Squat · AMRAP 12" });
  assertEquals(a.program_days[1].summary, "");
  assertEquals(a.engine_done, { "3": 2, "7": 1 });
  assertEquals(a.engine_scheduled_ids, ["e1"]);
  assertEquals(a.programs, [{ id: "p1", name: "Plan" }]);
});

Deno.test("add-training list, Engine days: the unlocked days of their program, in order, not ones already on the calendar", () => {
  const input = {
    programs: [], days: [], logs: [], blocks: [], written: [], scheduledDayIds: [],
    scheduledEngineIds: ["e2"],
    engineDayNumbers: [1, 1, null],
    engine: {
      days: [
        { program_sequence_order: 3, engine_workout_day_number: 30, month: 2 },
        { program_sequence_order: 2, engine_workout_day_number: 2, month: 1 },
        { program_sequence_order: 1, engine_workout_day_number: 1, month: 1 },
        { program_sequence_order: 4, engine_workout_day_number: 4, month: null },
        { program_sequence_order: 5, engine_workout_day_number: 99, month: 1 },
      ],
      catalog: [{ id: "e1", day_number: 1, day_type: "endurance" }, { id: "e2", day_number: 2, day_type: "threshold" }, { id: "e30", day_number: 30, day_type: "time_trial" }, { id: "e4", day_number: 4, day_type: "endurance" }],
      monthsUnlocked: 1,
    },
  };
  // Month 2 is locked, day 2 is on the calendar, one has no month, one has no catalog day.
  assertEquals(poolAnswer(input).engine_days, [{ id: "e1", position: 1, day_number: 1, month: 1, day_type: "endurance", done: 2 }]);
  // No saved count of unlocked months: nothing is assumed open.
  assertEquals(poolAnswer({ ...input, engine: { ...input.engine, monthsUnlocked: null } }).engine_days, []);
  assertEquals(poolAnswer({ ...input, engine: null }).engine_days, []);
});
