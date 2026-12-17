import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { calendarAnswer, type CalendarBlock, dayProgress } from "./training-calendar-answer.ts";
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
