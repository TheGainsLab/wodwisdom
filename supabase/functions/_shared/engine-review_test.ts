import { assert, assertEquals } from "jsr:@std/assert";
import { currentPassSessions, engineReview, engineReviewList, type EngineMappingRow, type EngineSessionRow } from "./engine-review.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

/** A two-week month of three days, then month 2. Catalog day = position. */
const MAPPING: EngineMappingRow[] = [
  ...[1, 2, 3].map((p) => ({ program_sequence_order: p, engine_workout_day_number: p, week_number: 1, month: 1 })),
  ...[4, 5, 6].map((p) => ({ program_sequence_order: p, engine_workout_day_number: p, week_number: 2, month: 1 })),
  ...[7, 8, 9].map((p) => ({ program_sequence_order: p, engine_workout_day_number: p, week_number: 5, month: 2 })),
];
const session = (position: number | null, date: string, o: Any = {}): EngineSessionRow => ({
  date, created_at: `${date}T10:00:00Z`, program_version: "main_5day", sequence_position: position, program_day_number: position,
  day_type: "endurance", modality: "c2_row_erg", units: "meters", actual_pace: null, target_pace: null, total_output: null,
  performance_ratio: null, perceived_exertion: null, average_heart_rate: null, peak_heart_rate: null, workout_data: null, ...o,
});

Deno.test("attendance counts the days completed of the days in the month, week by week", () => {
  const r = engineReview(1, MAPPING, [session(1, "2026-11-02"), session(2, "2026-11-03"), session(2, "2026-11-04"), session(6, "2026-11-12"), session(7, "2026-12-01")]);
  assertEquals(r.attendance, {
    completed: 3,
    days: 6,
    weeks: [
      { week: 1, days: [{ position: 1, done: true }, { position: 2, done: true }, { position: 3, done: false }] },
      { week: 2, days: [{ position: 4, done: false }, { position: 5, done: false }, { position: 6, done: true }] },
    ],
  });
  assertEquals([r.from, r.to], ["2026-11-02", "2026-11-12"]);
  // Every count the page shows is counted here, not by the page (build 20).
  assertEquals(r.counts.weeks, { "1": 2, "2": 1 });
  assertEquals(r.counts.machines, r.machines.length);
  assertEquals(r.counts.time_trials, r.timeTrials.length);
  assertEquals(r.counts.sessions, r.types.reduce((n, t) => n + t.sessions.length, 0));
  assertEquals(Object.keys(r.counts.types).sort(), r.types.map((t) => t.name).sort());
});

Deno.test("machines are listed with their session counts, most-used first, and no total of work", () => {
  const r = engineReview(1, MAPPING, [
    session(1, "2026-11-02", { modality: "echo_bike", units: "cal", total_output: 90 }),
    session(2, "2026-11-03", { modality: "c2_row_erg", units: "meters", total_output: 5000 }),
    session(3, "2026-11-04", { modality: "c2_row_erg", units: "cal", total_output: 300 }),
  ]);
  assertEquals(r.machines, [{ name: "C2 Row Erg", sessions: 2 }, { name: "Echo Bike", sessions: 1 }]);
});

Deno.test("a session shows what was logged: structure, output, pace, its own target, intervals, effort and heart rate", () => {
  const r = engineReview(1, MAPPING, [
    session(1, "2026-11-02", {
      day_type: "max_aerobic_power", modality: "echo_bike", units: "cal", total_output: 145, actual_pace: 9.667, target_pace: "8.7", performance_ratio: "1.111",
      perceived_exertion: 7, average_heart_rate: 150, peak_heart_rate: 171,
      workout_data: { total_intervals: 5, total_work_time: 900, total_rest_time: 720, interval_scores: [30, 29, 28.5, 29, 28.5] },
    }),
    session(2, "2026-11-03", { units: "meters", total_output: 5240, actual_pace: 249.52, workout_data: { total_intervals: 1, total_work_time: 1260, total_rest_time: 0 } }),
  ]);
  assertEquals(r.types, [
    { name: "Max Aerobic Power", sessions: [{
      date: "2026-11-02", machine: "Echo Bike", structure: "5 × 3:00 on, 3:00 rest", output: "145 cal", pace: "9.7 cal/min",
      target: "target 8.7 · 111% of target", intervals: ["30", "29", "28.5", "29", "28.5"], effort: 7, heartRate: "avg 150 / peak 171",
    }] },
    { name: "Endurance", sessions: [{
      date: "2026-11-03", machine: "C2 Row Erg", structure: "21 min", output: "5,240 meters", pace: "249.5 meters/min",
      target: "", intervals: [], effort: null, heartRate: "",
    }] },
  ]);
  assert(!JSON.stringify(r).toLowerCase().includes("continuous"));
});

Deno.test("time trials are their own block and are not repeated among the sessions", () => {
  const r = engineReview(1, MAPPING, [
    session(1, "2026-11-02", { day_type: "time_trial", units: "cal", total_output: 115, actual_pace: 11.5, workout_data: { total_intervals: 1, total_work_time: 600 } }),
    session(2, "2026-11-03"),
  ]);
  assertEquals(r.timeTrials.map((t) => [t.machine, t.structure, t.output, t.pace]), [["C2 Row Erg", "10 min", "115 cal", "11.5 cal/min"]]);
  assertEquals(r.types.map((t) => [t.name, t.sessions.length]), [["Endurance", 1]]);
  assertEquals(r.machines, [{ name: "C2 Row Erg", sessions: 2 }]);
});

Deno.test("a time trial saved with no position is shown as a time trial and does not complete the day it was started from", () => {
  const r = engineReview(1, MAPPING, [
    session(1, "2026-11-02"),
    session(null, "2026-11-05", { program_day_number: 3, day_type: "time_trial", modality: "echo_bike" }),
    session(null, "2026-11-06", { program_day_number: null }),
  ]);
  assertEquals(r.attendance.completed, 1);
  assertEquals(r.attendance.weeks[0].days[2], { position: 3, done: false });
  assertEquals(r.timeTrials.map((t) => [t.date, t.machine]), [["2026-11-05", "Echo Bike"]]);
  assertEquals(r.machines, [{ name: "C2 Row Erg", sessions: 1 }, { name: "Echo Bike", sessions: 1 }]);
  assertEquals([r.from, r.to], ["2026-11-02", "2026-11-05"]);
  // It does not finish a month either: only the last day's own workout does.
  assertEquals(engineReviewList(MAPPING, [session(1, "2026-11-02"), session(null, "2026-11-12", { program_day_number: 6, day_type: "time_trial" })]), []);
});

Deno.test("types of day are ordered most-trained first", () => {
  const r = engineReview(1, MAPPING, [session(1, "2026-11-02", { day_type: "threshold" }), session(2, "2026-11-03", { day_type: "anaerobic" }), session(3, "2026-11-04", { day_type: "anaerobic" })]);
  assertEquals(r.types.map((t) => t.name), ["Anaerobic", "Threshold"]);
});

Deno.test("a month is finished once its last day is completed, and only finished months are listed", () => {
  assertEquals(engineReviewList(MAPPING, [session(1, "2026-11-02"), session(5, "2026-11-10")]), []);
  assertEquals(
    engineReviewList(MAPPING, [session(1, "2026-11-02"), session(6, "2026-11-12"), session(6, "2026-11-13"), session(7, "2026-12-01")]),
    [{ month: 1, from: "2026-11-02", to: "2026-11-13", completed: 2 }],
  );
});

Deno.test("only the current pass through the current program is reviewed", () => {
  const sessions = [
    session(1, "2026-10-01", { created_at: "2026-10-01T10:00:00Z" }),
    session(1, "2026-11-02", { created_at: "2026-11-02T10:00:00Z" }),
    session(2, "2026-11-03", { program_version: "main_3day" }),
  ];
  assertEquals(currentPassSessions(sessions, { engine_program_version: "main_5day", engine_restarts: { main_5day: "2026-10-15T00:00:00Z" } }).map((s) => s.date), ["2026-11-02"]);
  assertEquals(currentPassSessions(sessions, { engine_program_version: "main_5day", engine_restarts: {} }).map((s) => s.date), ["2026-10-01", "2026-11-02"]);
  assertEquals(currentPassSessions(sessions, { engine_program_version: null }), []);
});
