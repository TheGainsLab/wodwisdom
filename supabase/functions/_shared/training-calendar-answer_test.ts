import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { calendarAnswer, type CalendarBlock, type CalendarEntry, dayProgress, metconFormatLabel, sessionLines } from "./training-calendar-answer.ts";
import { dayLogAnswer } from "./day-log-answer.ts";

const block = (o: Partial<CalendarBlock> & { id: string; log_id: string; sort_order: number }): CalendarBlock => ({
  block_type: "strength", score: null, rx: null, rpe: null, performed_date: null, sets_logged: 0, ...o,
});
const base = {
  logs: [], blocks: [], days: [], written: [], archivedProgramIds: [], engineDates: [], activityDates: [], schedule: [], today: "2026-12-17",
};
const written4 = [
  { program_workout_id: "d1", block_type: "warm-up", sort_order: 0 },
  { program_workout_id: "d1", block_type: "skills", sort_order: 1 },
  { program_workout_id: "d1", block_type: "strength", sort_order: 2 },
  { program_workout_id: "d1", block_type: "metcon", sort_order: 3 },
];

Deno.test("a date is trained when a block with work was done on it, on the block's own date", () => {
  const a = calendarAnswer({
    ...base,
    logs: [{ id: "l1", source_id: "d1", workout_date: "2026-12-10", status: "in_progress" }],
    blocks: [
      block({ id: "b1", log_id: "l1", sort_order: 2, sets_logged: 3 }),
      block({ id: "b2", log_id: "l1", sort_order: 3, block_type: "metcon", score: "9:49", performed_date: "2026-12-11" }),
    ],
    days: [{ id: "d1", program_id: "p1", archived: false }],
    written: written4,
  });
  assertEquals(a.dates["2026-12-10"].trained, true);
  assertEquals(a.dates["2026-12-11"].trained, true);
  assertEquals(a.dates["2026-12-10"].logs, [{ log_id: "l1", block_ids: ["b1"] }]);
  assertEquals(a.dates["2026-12-11"].logs, [{ log_id: "l1", block_ids: ["b2"] }]);
  assertEquals(a.worked_block_ids.sort(), ["b1", "b2"]);
});

Deno.test("label: Done only when every counted block has work; a finished status does not make it Done", () => {
  const logs = [{ id: "l1", source_id: "d1", workout_date: "2026-12-10", status: "completed" }];
  const days = [{ id: "d1", program_id: "p1", archived: false }];
  const part = calendarAnswer({
    ...base, logs, days, written: written4,
    blocks: [
      block({ id: "b1", log_id: "l1", sort_order: 1, block_type: "skills" }),
      block({ id: "b2", log_id: "l1", sort_order: 2, sets_logged: 2 }),
      block({ id: "b3", log_id: "l1", sort_order: 3, block_type: "metcon", score: "5+3" }),
    ],
  });
  assertEquals(part.sessions.l1.label, "In progress");
  const all = calendarAnswer({
    ...base, logs: [{ ...logs[0], status: "in_progress" }], days, written: written4,
    blocks: [
      block({ id: "b1", log_id: "l1", sort_order: 1, block_type: "skills", sets_logged: 1 }),
      block({ id: "b2", log_id: "l1", sort_order: 2, sets_logged: 2 }),
      block({ id: "b3", log_id: "l1", sort_order: 3, block_type: "metcon", rx: true }),
    ],
  });
  assertEquals(all.sessions.l1.label, "Done");
  assertEquals(all.sessions.l1.edit_day, "d1");
  assertEquals(all.sessions.l1.view_only, null);
});

Deno.test("label: Logged when there is no written day to compare with", () => {
  const blocks = [block({ id: "b1", log_id: "l1", sort_order: 1, sets_logged: 1 }), block({ id: "b2", log_id: "l2", sort_order: 1, sets_logged: 1 })];
  const a = calendarAnswer({
    ...base, blocks,
    logs: [
      { id: "l1", source_id: "gone", workout_date: "2026-05-01", status: "completed" },
      { id: "l2", source_id: "old", workout_date: "2026-05-02", status: "in_progress" },
    ],
    // "old" is a stored day of an archived program with no written blocks.
    days: [{ id: "old", program_id: "p0", archived: true }],
    archivedProgramIds: ["p0"],
  });
  assertEquals(a.sessions.l1, { label: "Logged", trained: true, view_only: "no_day", edit_day: null });
  assertEquals(a.sessions.l2, { label: "Logged", trained: true, view_only: "archived", edit_day: null });
  assertEquals(a.archived_program_ids, ["p0"]);
});

Deno.test("a session with nothing in it is on its date but is not training and is not counted", () => {
  const a = calendarAnswer({
    ...base,
    logs: [{ id: "l1", source_id: "d1", workout_date: "2026-12-10", status: "completed" }],
    // A metcon's note alone, and a strength block with no set, are not work.
    blocks: [block({ id: "b1", log_id: "l1", sort_order: 2 }), block({ id: "b2", log_id: "l1", sort_order: 3, block_type: "metcon" })],
    days: [{ id: "d1", program_id: "p1", archived: false }],
    written: written4,
  });
  assertEquals(a.dates["2026-12-10"].trained, false);
  assertEquals(a.dates["2026-12-10"].sessions, 0);
  assertEquals(a.dates["2026-12-10"].logs, [{ log_id: "l1", block_ids: ["b1", "b2"] }]);
  assertEquals(a.sessions.l1.trained, false);
});

Deno.test("Engine sessions are training and are counted; two in a day count two", () => {
  const a = calendarAnswer({ ...base, engineDates: ["2026-12-01", "2026-12-01", "2026-12-02"] });
  assertEquals(a.dates["2026-12-01"].trained, true);
  assertEquals(a.dates["2026-12-01"].sessions, 2);
  assertEquals(a.dates["2026-12-02"].sessions, 1);
});

Deno.test("an outside activity marks its date on its own, not as trained", () => {
  const a = calendarAnswer({ ...base, activityDates: ["2026-12-03"] });
  assertEquals(a.dates["2026-12-03"].outside, true);
  assertEquals(a.dates["2026-12-03"].trained, false);
  assertEquals(a.dates["2026-12-03"].sessions, 0);
});

Deno.test("schedule: a future day of an archived program is not shown; a past one is; today counts as future", () => {
  const a = calendarAnswer({
    ...base,
    schedule: [
      { id: "s1", scheduled_date: "2026-12-20", archived: true },
      { id: "s2", scheduled_date: "2026-12-17", archived: true },
      { id: "s3", scheduled_date: "2026-12-01", archived: true },
      { id: "s4", scheduled_date: "2026-12-20", archived: false },
      { id: "s5", scheduled_date: "2026-12-21", archived: null },
    ],
  });
  assertEquals(a.dates["2026-12-17"], undefined);
  assertEquals(a.dates["2026-12-01"].schedule_ids, ["s3"]);
  assertEquals(a.dates["2026-12-20"].schedule_ids, ["s4"]);
  assertEquals(a.dates["2026-12-21"].scheduled, true);
});

Deno.test("a log with a status that cannot make a day trained is not training", () => {
  const a = calendarAnswer({
    ...base,
    logs: [{ id: "l1", source_id: null, workout_date: "2026-12-10", status: "abandoned" }],
    blocks: [block({ id: "b1", log_id: "l1", sort_order: 1, sets_logged: 4 })],
  });
  assertEquals(a.dates["2026-12-10"].trained, false);
  assertEquals(a.worked_block_ids, []);
});

Deno.test("the calendar's Done agrees with the day page's complete, block by block", () => {
  const types = ["skills", "strength", "metcon"];
  // Every combination of the three counted blocks being logged or not.
  for (let mask = 0; mask < 8; mask++) {
    const logged = types.map((_, i) => (mask >> i & 1) === 1);
    const saved = types.map((t, i) => ({
      sort_order: i + 1, block_type: t, score: t === "metcon" && logged[i] ? "5:00" : null, rx: null, rpe: null, notes: null, percentile: null, capped: null,
      entries: t !== "metcon" && logged[i] ? [{ movement: "x", set_number: 1, completed: true }] : [],
    }));
    const page = dayLogAnswer({ written: written4.map((w) => ({ ...w, id: "w" + w.sort_order })) as never, saved: saved as never, units: "lbs" });
    const workedAt = new Set(types.map((_, i) => i + 1).filter((_, i) => logged[i]));
    const cal = dayProgress(written4, workedAt);
    assertEquals(cal.complete, page.complete, `mask ${mask}`);
    assertEquals(cal.total, page.total);
    assertEquals(cal.logged, page.logged.length);
  }
});

// ── Build 18 (2026-12-20): what the Training Log page used to work out ──────

Deno.test("each date carries its mark and what is taken on it; scheduled dates are counted per month", () => {
  const a = calendarAnswer({
    ...base,
    logs: [{ id: "l1", source_id: "d1", workout_date: "2026-12-10", status: "completed" }],
    blocks: [block({ id: "b1", log_id: "l1", sort_order: 2, sets_logged: 3 })],
    days: [{ id: "d1", program_id: "p1", archived: false }],
    written: written4,
    schedule: [
      { id: "s1", scheduled_date: "2026-12-10", archived: false, program: { program_workout_id: "d1", program_id: "p1", week_num: 2, day_num: 3, program_name: null } },
      { id: "s2", scheduled_date: "2026-12-20", archived: null, engine: { engine_workout_id: "e9", day_type: "endurance", day_number: 9, program_type: "main_5day", engine_position: 14, engine_program: "main_5day" } },
      { id: "s3", scheduled_date: "2027-01-03", archived: false, program: { program_workout_id: "d2", program_id: "p1", week_num: 3, day_num: 1, program_name: "Winter" } },
    ],
    engine: { track: "main_5day", days: [{ program_sequence_order: 9, engine_workout_day_number: 9 }] },
  });
  assertEquals([a.dates["2026-12-10"].mark, a.dates["2026-12-20"].mark], ["both", "scheduled"]);
  assertEquals([a.dates["2026-12-10"].program_taken, a.dates["2026-12-10"].engine_taken, a.dates["2026-12-20"].engine_taken], [true, false, true]);
  assertEquals(a.scheduled_in_month, { "2026-12": 2, "2027-01": 1 });
  assertEquals(a.today, "2026-12-17");
  // A program with no saved name has none: nothing is put in its place.
  assertEquals(a.schedule.program.map((p) => p.program_name), [null, "Winter"]);
  // The Engine day's number is the one saved with it, in the program it was saved for.
  assertEquals(a.schedule.engine[0].position, 14);
});

Deno.test("an Engine day saved without its number: given only when the catalog day sits at exactly one day of their program", () => {
  const row = (id: string, day_number: number) => ({ id, scheduled_date: "2026-12-20", archived: null, engine: { engine_workout_id: id, day_type: "endurance", day_number, program_type: "main_5day", engine_position: null, engine_program: null } });
  const a = calendarAnswer({
    ...base,
    schedule: [row("one", 5), row("two", 7)],
    engine: { track: "hyrox_3day", days: [{ program_sequence_order: 3, engine_workout_day_number: 5 }, { program_sequence_order: 4, engine_workout_day_number: 7 }, { program_sequence_order: 11, engine_workout_day_number: 7 }] },
  });
  assertEquals(a.schedule.engine.map((e) => e.position), [3, null]);
});

Deno.test("an Engine session's figures: its own, else those of the one time trial of that date and machine", () => {
  const a = calendarAnswer({
    ...base,
    engineSessions: [
      { id: "own", date: "2026-12-01", modality: "row", units: "cal", actual_pace: 18, total_output: 180 },
      { id: "trial", date: "2026-12-02", modality: "bike", units: null, actual_pace: null, total_output: null },
      { id: "two-trials", date: "2026-12-03", modality: "bike", units: null, actual_pace: null, total_output: null },
    ],
    timeTrials: [
      { date: "2026-12-02", modality: "bike", units: "cal", calculated_rpm: 15, total_output: 150 },
      { date: "2026-12-03", modality: "bike", units: "cal", calculated_rpm: 15, total_output: 150 },
      { date: "2026-12-03", modality: "bike", units: "cal", calculated_rpm: 16, total_output: 160 },
    ],
  });
  assertEquals(a.engine_sessions["own"], { output: 180, pace: 18, units: "cal" });
  assertEquals(a.engine_sessions["trial"], { output: 150, pace: 15, units: "cal" });
  // Two trials that date on that machine: which one the session is cannot be known.
  assertEquals(a.engine_sessions["two-trials"], { output: null, pace: null, units: null });
});

Deno.test("a metcon's kind is the format saved on the written block; with none saved it has none", () => {
  const a = calendarAnswer({
    ...base,
    logs: [{ id: "l1", source_id: "d1", workout_date: "2026-12-10", status: "completed" }, { id: "l2", source_id: null, workout_date: "2026-12-11", status: "completed" }],
    blocks: [
      block({ id: "m1", log_id: "l1", sort_order: 3, block_type: "metcon", score: "9:49" }),
      block({ id: "m2", log_id: "l2", sort_order: 0, block_type: "metcon", score: "5+3" }),
    ],
    days: [{ id: "d1", program_id: "p1", archived: false }],
    written: [{ program_workout_id: "d1", block_type: "metcon", sort_order: 3, format: "intervals" }],
  });
  assertEquals(a.blocks["m1"].metcon_format, "Intervals");
  assertEquals(a.blocks["m2"].metcon_format, null);
  assertEquals([metconFormatLabel("amrap"), metconFormatLabel("rft"), metconFormatLabel("steady"), metconFormatLabel(null)], ["AMRAP", "For Time", null, null]);
});

Deno.test("recent workouts: sessions with work, newest first, and one line per movement", () => {
  const entry = (o: Partial<CalendarEntry> & { block_id: string; movement: string; sort_order: number }): CalendarEntry => ({ sets: null, reps: null, reps_completed: null, hold_seconds: null, weight: null, weight_unit: null, ...o });
  const a = calendarAnswer({
    ...base,
    logs: [
      { id: "old", source_id: null, workout_date: "2026-12-01", status: "completed" },
      { id: "new", source_id: null, workout_date: "2026-12-09", status: "completed" },
      { id: "empty", source_id: null, workout_date: "2026-12-12", status: "completed" },
    ],
    blocks: [
      block({ id: "s", log_id: "new", sort_order: 0, sets_logged: 3 }),
      block({ id: "k", log_id: "new", sort_order: 1, block_type: "skills", sets_logged: 2 }),
      block({ id: "a", log_id: "old", sort_order: 0, block_type: "accessory", sets_logged: 2 }),
    ],
    entries: [
      entry({ block_id: "s", movement: "Back Squat", sort_order: 0, weight: 100, weight_unit: "kg", reps: 5 }),
      entry({ block_id: "s", movement: "Back Squat", sort_order: 1, weight: 215, weight_unit: "lbs", reps: 3 }),
      entry({ block_id: "k", movement: "Handstand Hold", sort_order: 0, sets: 3, hold_seconds: 20 }),
      entry({ block_id: "k", movement: "Toes To Bar", sort_order: 1 }),
      entry({ block_id: "a", movement: "Ring Row", sort_order: 0, reps: 10 }),
      entry({ block_id: "a", movement: "Dumbbell Row", sort_order: 1, weight: 50, weight_unit: "lbs", reps: 8 }),
    ],
  });
  assertEquals(a.recent_log_ids, ["new", "old"]);
  // 100 kg is 220.5 lbs: heavier than 215 lbs, and shown in the unit it was logged in.
  assertEquals(a.blocks["s"].lines, [{ movement: "Back Squat", detail: "100kg x5" }]);
  // Nothing recorded for a skill: nothing is written for it.
  assertEquals(a.blocks["k"].lines, [{ movement: "Handstand Hold", detail: "3 sets 20s hold" }, { movement: "Toes To Bar", detail: "" }]);
  assertEquals(a.blocks["a"].lines, [{ movement: "Ring Row", detail: "x10" }, { movement: "Dumbbell Row", detail: "50lbs x8" }]);
  assertEquals(sessionLines("metcon", []), null);
});

Deno.test("the Analytics section is theirs with programming, or with any logged workout", () => {
  assertEquals(calendarAnswer({ ...base }).analytics_open, false);
  assertEquals(calendarAnswer({ ...base, hasProgramming: true }).analytics_open, true);
  assertEquals(calendarAnswer({ ...base, logs: [{ id: "l", source_id: null, workout_date: "2026-12-01", status: "completed" }] }).analytics_open, true);
});
