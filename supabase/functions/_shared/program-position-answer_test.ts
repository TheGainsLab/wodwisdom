// deno test supabase/functions/_shared/program-position-answer_test.ts --no-check
import { assert, assertEquals, assertMatch } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { repoFile } from "./lock-files.ts";
import {
  daySummary,
  daysLeftBehind,
  nextDayOf,
  notesWeeks,
  positionAnswer,
  type PositionInput,
  runningWeek,
  trainedDays,
  WEEK_BEING_WRITTEN,
  WEEK_DUE_NOW,
  weekArrival,
  weekWrittenBy,
  writtenWeeksLine,
} from "./program-position-answer.ts";

const day = (id: string, week_num: number, day_num: number, status = "written", month_number = 1) => ({ id, month_number, week_num, day_num, status });
const DAYS = [day("w2d1", 2, 1), day("w1d2", 1, 2), day("w1d1", 1, 1), day("w3d1", 3, 1, "outline")];
const BUILT = "2026-11-16T10:00:00.000Z";
const at = (n: number) => new Date(Date.parse(BUILT) + n * 86400000);

// ── The next day ─────────────────────────────────────────────────────────────

// A 5-day program, weeks 1 to 3 written, week 4 not.
const FIVE = [...[1, 2, 3].flatMap((w) => [1, 2, 3, 4, 5].map((d) => day(`w${w}d${d}`, w, d))), day("w4d1", 4, 1, "outline")];
const after = (...ids: string[]) => nextDayOf(FIVE, new Set(ids))?.id ?? null;
const week = (w: number) => [1, 2, 3, 4, 5].map((d) => `w${w}d${d}`);

Deno.test("the next day: the first day not trained in the week they are in, then the week after (founder, 2026-12-16)", () => {
  assertEquals(after(), "w1d1");
  assertEquals(after("w1d1", "w1d2", "w1d3"), "w1d4");
  // Day 5 done early: back inside the week, days 3 and 4 are still open.
  assertEquals(after("w1d1", "w1d2", "w1d5"), "w1d3");
  assertEquals(after(...week(1)), "w2d1");
  // They moved on: week 1 days 4 and 5 are left behind, not offered.
  assertEquals(after("w1d1", "w1d2", "w1d3", "w2d1"), "w2d2");
  assertEquals(daysLeftBehind(FIVE, new Set(["w1d1", "w1d2", "w1d3", "w2d1"])), 2);
  // Jumped past week 2 altogether.
  assertEquals(after(...week(1), "w3d1"), "w3d2");
  assertEquals(daysLeftBehind(FIVE, new Set([...week(1), "w3d1"])), 5);
  // Going back to an old day does not move next.
  assertEquals(after("w1d1", "w1d2", "w1d3", "w1d4", "w2d1"), "w2d2");
  // Away for weeks with nothing later trained: they resume where they left off.
  assertEquals(after(...week(1)), "w2d1");
  assertEquals(daysLeftBehind(FIVE, new Set(week(1))), 0);
});

Deno.test("the next day: the end of what is written, an unwritten week never, and month two after month one", () => {
  assertEquals(after(...week(1), ...week(2), ...week(3)), null);
  // The last written week done with days behind: nothing is next; the days behind are counted.
  assertEquals(after("w1d1", ...week(3)), null);
  assertEquals(daysLeftBehind(FIVE, new Set(["w1d1", ...week(3)])), 9);
  assertEquals(nextDayOf(DAYS, new Set(["w1d1", "w1d2", "w2d1"])), null);
  assertEquals(nextDayOf([day("m2", 1, 1, "written", 2), day("m1", 4, 4, "written", 1)], new Set())?.id, "m1");
  assertEquals(nextDayOf([day("m2", 1, 1, "written", 2), day("m1", 4, 4, "written", 1)], new Set(["m1"]))?.id, "m2");
});

Deno.test("a day is trained when work is logged on it, finished or not", () => {
  const logs = [
    { id: "l1", source_id: "w1d1", status: "completed" }, // sets logged
    { id: "l2", source_id: "w1d2", status: "in_progress" }, // a metcon result, not finished
    { id: "l3", source_id: "w2d1", status: "completed" }, // marked finished, nothing logged
    { id: "l4", source_id: null, status: "completed" },
  ];
  const blocks = [
    { log_id: "l1", block_type: "strength", score: null, sets_logged: 3 },
    { log_id: "l2", block_type: "metcon", score: "7:45", sets_logged: 0 },
    { log_id: "l3", block_type: "strength", score: null, sets_logged: 0 },
    { log_id: "l3", block_type: "metcon", score: " ", sets_logged: 0 },
  ];
  const trained = trainedDays(logs, blocks, { proseCounts: false });
  assertEquals([...trained].sort(), ["w1d1", "w1d2"]);
  assertEquals(nextDayOf(DAYS, trained)?.id, "w2d1");
});

Deno.test("a finished prose log (no saved blocks) counts only on an older program", () => {
  const logs = [{ id: "l1", source_id: "w1d1", status: "completed" }, { id: "l2", source_id: "w1d2", status: "in_progress" }];
  assertEquals([...trainedDays(logs, [], { proseCounts: true })], ["w1d1"]);
  assertEquals([...trainedDays(logs, [], { proseCounts: false })], []);
});

// ── When a week arrives ──────────────────────────────────────────────────────

Deno.test("the latest date follows the server clock: week 2 at day 7, week 3 at 14, week 4 at 21, plus the hourly job", () => {
  assertEquals(weekWrittenBy(BUILT, 2)!.toISOString(), "2026-11-23T11:00:00.000Z");
  assertEquals(weekWrittenBy(BUILT, 3)!.toISOString(), "2026-11-30T11:00:00.000Z");
  assertEquals(weekWrittenBy(BUILT, 4)!.toISOString(), "2026-12-07T11:00:00.000Z");
  assertEquals(weekWrittenBy(null, 2), null);
  assertEquals(weekWrittenBy("not a date", 2), null);
  assertEquals(weekWrittenBy(BUILT, 1), null);
});

Deno.test("the sentence: the next week names both ways it arrives; a later week its own date; the date is left for the page to write", () => {
  const facts = { monthStartedAt: BUILT, beingWritten: false, now: at(2) };
  assertEquals(weekArrival({ ...facts, weekInMonth: 2, previousWeekLabel: 1, isNext: true }), {
    text: "Written when you've logged every day of week 1, or on {date} at the latest.", by: "2026-11-23T11:00:00.000Z",
  });
  assertEquals(weekArrival({ ...facts, weekInMonth: 3, previousWeekLabel: 2, isNext: false }), {
    text: "Written after week 2, on {date} at the latest.", by: "2026-11-30T11:00:00.000Z",
  });
  // No build time: how the week arrives, with no date.
  assertEquals(weekArrival({ ...facts, monthStartedAt: null, weekInMonth: 2, previousWeekLabel: 5, isNext: true }), { text: "Written when you've logged every day of week 5.", by: null });
  assertEquals(weekArrival({ ...facts, monthStartedAt: null, weekInMonth: 3, previousWeekLabel: 6, isNext: false }), { text: "Written after week 6.", by: null });
});

Deno.test("a week past its date is due now, never a date in the past; a week being written says so whatever its date", () => {
  assertEquals(weekArrival({ monthStartedAt: BUILT, weekInMonth: 2, previousWeekLabel: 1, isNext: true, beingWritten: false, now: at(8) }), { text: WEEK_DUE_NOW, by: null });
  assertEquals(weekArrival({ monthStartedAt: BUILT, weekInMonth: 2, previousWeekLabel: 1, isNext: true, beingWritten: true, now: at(2) }), { text: WEEK_BEING_WRITTEN, by: null });
  assertEquals(weekArrival({ monthStartedAt: null, weekInMonth: 3, previousWeekLabel: 2, isNext: false, beingWritten: true, now: at(2) }), { text: WEEK_BEING_WRITTEN, by: null });
});

// ── Where the "tell your coach" box sits ─────────────────────────────────────

const wk = (week: number, done: boolean[], status = "written", month = 1) => {
  const days = done.map((_d, i) => day(`m${month}w${week}d${i + 1}`, week, i + 1, status, month));
  return { days, trained: days.filter((_d, i) => done[i]).map((d) => d.id) };
};
const boxes = (...weeks: Array<ReturnType<typeof wk>>) => [...notesWeeks(weeks.flatMap((w) => w.days), new Set(weeks.flatMap((w) => w.trained)))].sort();

Deno.test("the notes box sits on the latest written week, and on the week still being trained", () => {
  assertEquals(boxes(wk(1, [true, true]), wk(2, [false, false]), wk(3, [false], "outline")), [2]);
  // Week 2 has a day left; the clock has already written week 3.
  assertEquals(boxes(wk(1, [true, true]), wk(2, [true, false]), wk(3, [false, false]), wk(4, [false], "outline")), [2, 3]);
  assertEquals(boxes(wk(1, [false], "outline")), []);
  // Month 2 uses the running week.
  assertEquals(boxes(wk(4, [true]), wk(1, [false], "written", 2)), [5]);
  assertEquals(boxes(wk(1, [true]), wk(2, [true])), [2]);
});

// ── The whole answer ─────────────────────────────────────────────────────────

Deno.test("running week, the written-weeks line and the day's one-line summary", () => {
  assertEquals([runningWeek({ week_num: 3 }), runningWeek({ month_number: 2, week_num: 1 }), runningWeek({ month_number: 3, week_num: 4 })], [3, 5, 12]);
  assertEquals(writtenWeeksLine([day("a", 1, 1)]), "Week 1 is written");
  assertEquals(writtenWeeksLine([day("a", 1, 1), day("b", 2, 1)]), "Weeks 1 and 2 are written");
  assertEquals(writtenWeeksLine([day("a", 1, 1), day("b", 2, 1), day("c", 3, 1), day("d", 4, 1, "outline")]), "Weeks 1 to 3 are written");
  assertEquals(daySummary([
    { block_type: "warm-up", block_scheme: null, movements: ["Row"] },
    { block_type: "strength", block_scheme: "5x5", movements: ["Back Squat", "Back Squat", "Pause Squat"] },
    { block_type: "metcon", block_scheme: "21-15-9 for time", movements: ["Thruster"] },
  ]), "Back Squat + Pause Squat · 21-15-9 for time");
  assertEquals(daySummary([{ block_type: "skills", block_scheme: null, movements: ["Handstand"] }]), null);
});

/** Two months. Month 1: four weeks of two days, all written. Month 2: week 1 written, weeks 2-4 outline. */
const twoMonths = () => [
  ...[1, 2, 3, 4].flatMap((w) => [1, 2].map((d) => day(`m1w${w}d${d}`, w, d))),
  ...[1, 2].map((d) => day(`m2w1d${d}`, 1, d, "written", 2)),
  ...[2, 3, 4].flatMap((w) => [1, 2].map((d) => day(`m2w${w}d${d}`, w, d, "outline", 2))),
];
const input = (over: Partial<PositionInput> = {}): PositionInput => ({
  program: { id: "p1", program_version: "v3", generated_months: 2, archived_at: null },
  days: twoMonths(),
  // Month 1 all trained but week 4 day 2 (in progress, nothing done); month 2 day 1 trained in progress.
  logs: [
    ...[1, 2, 3].flatMap((w) => [1, 2].map((d) => ({ id: `l-m1w${w}d${d}`, source_id: `m1w${w}d${d}`, status: "completed", created_at: "2026-11-20T10:00:00Z" }))),
    { id: "l-m1w4d1", source_id: "m1w4d1", status: "completed", created_at: "2026-11-21T10:00:00Z" },
    { id: "l-old", source_id: "m1w4d2", status: "in_progress", created_at: "2026-11-22T10:00:00Z" },
    { id: "l-new", source_id: "m1w4d2", status: "in_progress", created_at: "2026-11-23T10:00:00Z" },
    { id: "l-m2", source_id: "m2w1d1", status: "in_progress", created_at: "2026-12-15T10:00:00Z" },
    { id: "l-dead", source_id: "m2w1d2", status: "abandoned", created_at: "2026-12-15T10:00:00Z" },
  ],
  savedBlocks: [
    ...[1, 2, 3].flatMap((w) => [1, 2].map((d) => ({ log_id: `l-m1w${w}d${d}`, block_type: "strength", score: null, sets_logged: 3 }))),
    { log_id: "l-m1w4d1", block_type: "metcon", score: "7:45", sets_logged: 0 },
    // Saved, nothing done in them: a warm-up does not count toward the badge, a strength block with no set does.
    { log_id: "l-new", block_type: "warm-up", score: null, sets_logged: 0 },
    { log_id: "l-new", block_type: "strength", score: null, sets_logged: 0 },
    { log_id: "l-old", block_type: "strength", score: null, sets_logged: 0 },
    { log_id: "l-old", block_type: "metcon", score: "", sets_logged: 0 },
    { log_id: "l-m2", block_type: "strength", score: null, sets_logged: 2 },
    // A block of a log that cannot hold training is not read.
    { log_id: "l-dead", block_type: "strength", score: null, sets_logged: 5 },
  ],
  writtenBlocks: ["warm-up", "strength", "metcon", "cool-down"].map((block_type) => ({ program_workout_id: "m1w4d2", block_type })),
  monthStarts: [{ month_number: 1, created_at: "2026-11-01T10:00:00.000Z" }, { month_number: 2, created_at: "2026-12-10T10:00:00.000Z" }],
  job: null,
  notes: [
    { week_num: 5, program_id: "p1", expires_at: null },
    { week_num: 5, program_id: null, expires_at: "2027-01-01T00:00:00Z" },
    { week_num: 5, program_id: "another", expires_at: null },
    { week_num: 5, program_id: "p1", expires_at: "2026-12-01T00:00:00Z" }, // expired
    { week_num: null, program_id: null, expires_at: null },
  ],
  nextBlocks: (id) => (id === "m2w1d2" ? [{ block_type: "strength", block_scheme: null, movements: ["Snatch"] }, { block_type: "metcon", block_scheme: "AMRAP 12", movements: [] }] : []),
  now: new Date("2026-12-16T12:00:00Z"),
  ...over,
});

Deno.test("the answer: days trained, the next day, week numbers, counts, badges, notes and arrival", () => {
  const a = positionAnswer(input());
  assertEquals([a.program_id, a.opens_day_page, a.archived], ["p1", true, false]);
  assertEquals([a.days_trained, a.days_trained_by_month], [8, { "1": 7, "2": 1 }]);
  // They are in month 2's first week: its first day not trained is next, named
  // with the running week. Month 1's untrained day is left behind, not next.
  assertEquals(a.next, { day_id: "m2w1d2", month: 2, running_week: 5, name: "Month 2 · Week 5 · Day 2", summary: "Snatch · AMRAP 12" });
  assertEquals(a.days_left_behind, 1);
  assertEquals(a.months, [{ month: 1, logged_line: "7/8 logged" }, { month: 2, logged_line: "1/8 logged" }]);
  assertEquals(a.weeks.map((w) => [w.running_week, w.status_line, w.notes_line, w.notes_open]), [
    [1, "2/2 logged", null, false], [2, "2/2 logged", null, false], [3, "2/2 logged", null, false],
    [4, "1/2 logged", null, true], // the earliest written week with a day left
    [5, "1/2 logged", "2 notes", true], // the latest written week; notes of this program or of none, not expired
    [6, "not written yet", null, false], [7, "not written yet", null, false], [8, "not written yet", null, false],
  ]);
  // Unwritten weeks say when they arrive; written weeks say nothing.
  assertEquals(a.weeks[4].arrival, null);
  assertEquals(a.weeks[5].arrival, { text: "Written when you've logged every day of week 5, or on {date} at the latest.", by: "2026-12-17T11:00:00.000Z" });
  assertEquals(a.weeks[6].arrival, { text: "Written after week 6, on {date} at the latest.", by: "2026-12-24T11:00:00.000Z" });
  assertEquals(a.next_arrival, a.weeks[5].arrival);
  // A day: trained wins over in progress; the badge is the newest log's, counted blocks only.
  assertEquals(a.days.m1w1d1, { month: 1, running_week: 1, trained: true, next: false, in_progress: null, short_name: "Mo 1 Wk 1 Day 1", name: "Month 1 · Week 1 · Day 1", week_day: "Week 1 · Day 1" });
  assertEquals(a.days.m1w4d2.in_progress, { log_id: "l-new", badge: "1/2 blocks" });
  assertEquals([a.days.m1w4d2.trained, a.days.m1w4d2.next, a.days.m2w1d2.next], [false, false, true]);
  assertEquals([a.days.m2w1d1.trained, a.days.m2w1d1.in_progress], [true, null]);
  assertEquals([a.days.m2w1d2.trained, a.days.m2w1d2.in_progress], [false, null]);
  assertEquals([a.days.m2w1d1.short_name, a.days.m2w1d1.name, a.days.m2w1d1.week_day], ["Mo 2 Wk 5 Day 1", "Month 2 · Week 5 · Day 1", "Week 5 · Day 1"]);
  assertEquals([a.notes_line, a.written_weeks_line, a.first_month_unfinished, a.written_weeks_word], ["4 notes for your coach", "Weeks 1 to 4 are written", false, "them"]);
  assertEquals([a.writing, a.job_id], [null, null]);
});

Deno.test("a one-month program names no month; a first month with one week written", () => {
  const days = [day("d1", 1, 1), day("d2", 2, 1, "outline")];
  const a = positionAnswer(input({ program: { id: "p1", program_version: "v3", generated_months: 1 }, days, logs: [], savedBlocks: [], writtenBlocks: [], notes: [] }));
  assertEquals([a.days.d1.short_name, a.days.d1.name], ["Wk 1 Day 1", "Week 1 · Day 1"]);
  assertEquals([a.written_weeks_line, a.first_month_unfinished, a.written_weeks_word, a.notes_line, a.days_trained], ["Week 1 is written", true, "it", null, 0]);
  assertEquals(a.next?.day_id, "d1");
});

Deno.test("a job: a week job marks its week as being written; any job gives its id", () => {
  const week = positionAnswer(input({ job: { job_id: "j1", week: 2, month: 2 } }));
  assertEquals([week.job_id, week.writing], ["j1", { job_id: "j1", month: 2, week: 2 }]);
  assertEquals(week.weeks[5].arrival, { text: WEEK_BEING_WRITTEN, by: null });
  assertMatch(week.weeks[6].arrival!.text, /^Written after week 6/);
  const month = positionAnswer(input({ job: { job_id: "j2", week: null, month: null } }));
  assertEquals([month.job_id, month.writing], ["j2", null]);
});

Deno.test("an archived program: unwritten weeks are 'not written', nothing arrives, no box is open", () => {
  const a = positionAnswer(input({ program: { id: "p1", program_version: "v3", generated_months: 2, archived_at: "2026-12-01T00:00:00Z" } }));
  assertEquals(a.archived, true);
  assertEquals(a.weeks.filter((w) => !w.written).map((w) => [w.status_line, w.arrival]), [["not written", null], ["not written", null], ["not written", null]]);
  assert(a.weeks.every((w) => !w.notes_open));
});

Deno.test("an older program: days open on the program page, a finished prose log counts, a log in progress is 'In progress'", () => {
  const a = positionAnswer(input({
    program: { id: "p1", program_version: "v1", generated_months: 1 },
    days: [day("d1", 1, 1), day("d2", 1, 2), day("d3", 1, 3)],
    logs: [{ id: "l1", source_id: "d1", status: "completed" }, { id: "l2", source_id: "d2", status: "in_progress" }],
    savedBlocks: [], writtenBlocks: [], notes: [],
  }));
  assertEquals([a.opens_day_page, a.days_trained, a.days.d2.in_progress, a.next?.day_id, a.next?.summary], [false, 1, { log_id: "l2", badge: "In progress" }, "d2", null]);
});

// ── The pages draw this; they do not work it out ─────────────────────────────

Deno.test("the program page, the day page and Home read program-position and no longer count logs themselves", () => {
  const program = repoFile("src/pages/ProgramDetailPage.tsx"), dayPage = repoFile("src/pages/DayPage.tsx"), home = repoFile("src/pages/HomePage.tsx");
  for (const page of [program, dayPage, home]) assert(page.includes("'program-position'"));
  for (const gone of ["trainedDayIds", "nextProgramDay", "coachNotesWeeks", "weekArrivalText", "loadNextUp", "from('program_jobs')", "workout_log_entries(count)"]) {
    for (const page of [program, dayPage, home]) assert(!page.includes(gone), `a page still has ${gone}`);
  }
  // The program page reads no logs at all now.
  assert(!program.includes("from('workout_logs')") && !program.includes("from('workout_log_blocks')"));
});
