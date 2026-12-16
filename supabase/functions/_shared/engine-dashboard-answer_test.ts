// deno test supabase/functions/_shared/engine-dashboard-answer_test.ts --no-check
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { dashboardAnswer, dashboardSlots, dayStatus } from "./engine-dashboard-answer.ts";
import { repoFile } from "./lock-files.ts";

const day = (n: number, over: Record<string, unknown> = {}) => ({
  id: `w${n}`, program_type: "main_5day", day_number: n, day_type: "interval", block_count: 1,
  block_1_params: { rounds: 4, workDuration: 120, restDuration: 60 }, ...over,
});
// Two months of four days, two weeks each.
const mapping = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ program_sequence_order: n, engine_workout_day_number: n, week_number: Math.ceil(n / 2), month: n <= 4 ? 1 : 2 }));
const catalog = mapping.map((m) => day(m.engine_workout_day_number));
const slots = dashboardSlots(mapping, catalog, [], []);
const S = (position: number | null, over: Record<string, unknown> = {}) => ({ program_version: "main_5day", sequence_position: position, created_at: "2026-12-01T10:00:00Z", ...over });
const ask = (over: Record<string, unknown> = {}) => dashboardAnswer({ version: "main_5day", currentDay: 3, monthsUnlocked: 2, restartAt: null, slots, sessions: [S(1), S(2)], ...over });

Deno.test("day status: the month lock wins, then logged, then the current day", () => {
  const done = new Set([1]);
  assertEquals(dayStatus(1, 1, done, 2, 1), "locked");
  assertEquals(dayStatus(1, 1, done, 1, 1), "completed");
  assertEquals(dayStatus(2, 2, done, 1, 1), "current");
  assertEquals(dayStatus(3, 2, done, 1, 1), "available");
});

Deno.test("tiles, month lines, bars and each day", () => {
  const a = ask();
  assertEquals([a.current_day, a.days_trained], [3, 2]);
  assertEquals(a.start, { locked: false });
  // Month 1: two of four logged; the pointer is in its second week.
  assertEquals(a.months.map((m) => [m.month, m.line, m.bar, m.current, m.complete, m.detail_line]), [
    [1, "50% · week 2 of 2", 50, true, false, "50% logged"],
    [2, "0%", 0, false, false, "0% logged"],
  ]);
  assertEquals(a.months[0].days, [
    { position: 1, day_type: "interval", minutes: "8 min", structure: "4 × 2:00 / 1:00", status: "completed" },
    { position: 2, day_type: "interval", minutes: "8 min", structure: "4 × 2:00 / 1:00", status: "completed" },
    { position: 3, day_type: "interval", minutes: "8 min", structure: "4 × 2:00 / 1:00", status: "current" },
    { position: 4, day_type: "interval", minutes: "8 min", structure: "4 × 2:00 / 1:00", status: "available" },
  ]);
});

Deno.test("days trained counts every completed session; ticks only this program since its restart, at a position", () => {
  const sessions = [
    S(1, { created_at: "2026-11-01T10:00:00Z" }), // before the restart
    S(2),                                          // after it
    S(4, { program_version: "main_3day" }),        // another program
    S(null),                                       // no position
  ];
  const a = ask({ sessions, restartAt: "2026-11-15T00:00:00Z" });
  assertEquals(a.days_trained, 4);
  assertEquals(a.months[0].days.map((d) => d.status), ["available", "completed", "current", "available"]);
  assertEquals(a.months[0].line, "25% · week 2 of 2");
});

Deno.test("a month behind the pointer reads 'logged'; a finished month is complete; locked months are not listed", () => {
  const a = ask({ currentDay: 6, sessions: [S(1), S(2), S(3)] });
  assertEquals(a.months.map((m) => m.line), ["75% logged", "0% · week 1 of 2"]);
  const b = ask({ currentDay: 5, sessions: [S(1), S(2), S(3), S(4)] });
  assertEquals([b.months[0].line, b.months[0].complete, b.months[0].bar], ["100%", true, 100]);
  const c = ask({ monthsUnlocked: 1 });
  assertEquals(c.months.map((m) => m.month), [1]);
});

Deno.test("Start is a lock notice when the current day's month is not unlocked", () => {
  const a = ask({ currentDay: 5, monthsUnlocked: 1 });
  assertEquals(a.start, { locked: true, title: "Day 5 is in Month 2", note: "You have 1 month unlocked. Month 2 unlocks with your next monthly payment." });
  const b = dashboardAnswer({ version: "main_5day", currentDay: null, monthsUnlocked: null, restartAt: null, slots, sessions: [] });
  assertEquals([b.current_day, b.days_trained, b.start.locked, b.months.length], [1, 0, false, 1]);
});

Deno.test("the day served is the sequencer's where one is in force, else the catalog day", () => {
  const gen = day(99, { id: "g1", program_type: "gen:u", day_type: "threshold", block_1_params: { rounds: 1, workDuration: 1200 } });
  const withOverride = dashboardSlots(mapping, catalog, [{ sequence_position: 2, engine_workout_id: "g1" }], [gen]);
  const a = dashboardAnswer({ version: "main_5day", currentDay: 1, monthsUnlocked: 1, restartAt: null, slots: withOverride, sessions: [] });
  assertEquals(a.months[0].days[1], { position: 2, day_type: "threshold", minutes: "20 min", structure: "20:00 continuous", status: "available" });
  // A position whose catalog day is missing is left out.
  assertEquals(dashboardSlots(mapping, catalog.slice(1), [], []).map((s) => s.position), [2, 3, 4, 5, 6, 7, 8]);
});

Deno.test("the dashboard page reads no table for its figures and works none out", () => {
  const page = repoFile("src/pages/EngineDashboardPage.tsx");
  assertEquals(page.includes("supabase.functions.invoke('engine-dashboard'"), true);
  for (const banned of ["loadUserProgress", "getWorkoutsForProgram", "loadCompletedSessions", "calculateWorkDurationMinutes", "describeWorkout", "Math.round(", ".filter("]) {
    assertEquals(page.includes(banned), false, `the dashboard page must not use ${banned}`);
  }
});
