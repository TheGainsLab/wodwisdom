// deno test supabase/functions/_shared/what-is-next_test.ts --no-check --allow-all
//
// "WHAT AM I DOING TODAY?" GETS AN ANSWER (founder, 2026-12-10).
//
// A member may train any day in any order, so the coach was told never to
// name a next session, and answered "what am I doing today?" with a list of
// untrained days. The founder's rule: show what is upcoming, and leave when
// to train it to the member.
//   - next is the day after the furthest day trained: "the next day not
//     done, rather than a look back at incomplete days";
//   - asked about tomorrow before training today, they are thinking two days
//     ahead: show two;
//   - a programming member hears about the program, an Engine member about
//     the Engine, a member with both about both;
//   - "the coach should see the calendar".
//
//   1. the facts say what comes after the furthest day trained, skipped days
//      left behind, and which program day was trained today;
//   2. the end of what is written is said, never a day made up;
//   3. the calendar is written from today on: program days and Engine days;
//   4. both are in the coach's text and no builder's;
//   5. the coach's rule is the founder's, and the old "never name a next
//      session" is gone from the chat.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { programDaysFacts } from "./block-edit.ts";
import { BUILDER_SECTIONS, COACH_SECTIONS } from "./member-record-text.ts";
import { SCHEDULE_TITLE, scheduleText } from "./schedule-text.ts";

const read = (p: string) => Deno.readTextFileSync(new URL(p, import.meta.url));
const day = (id: string, week_num: number, day_num: number, status: string | null = null, month_number = 1) => ({ id, week_num, day_num, status, month_number });
const WEEK1 = [day("a", 1, 1), day("b", 1, 2), day("c", 1, 3), day("d", 1, 4), day("e", 1, 5)];
const on = (date: string) => ({ workout_date: date });
const tail = (facts: string) => facts.split("\n").slice(-2);

Deno.test("1. after the furthest day trained, a skipped day left behind; and the day trained today", () => {
  // Days 1 and 3 trained, Day 2 skipped; nothing today.
  const skipped = new Map([["a", on("2026-12-07")], ["c", on("2026-12-09")]]);
  assertEquals(tail(programDaysFacts(WEEK1, skipped, null, "2026-12-10")), [
    "Furthest day trained: Week 1 Day 3. In order after it: Week 1 Day 4, then Week 1 Day 5.",
    "Program day trained today (2026-12-10): none.",
  ]);
  // Trained today.
  assertEquals(tail(programDaysFacts(WEEK1, skipped, null, "2026-12-09"))[1], "Program day trained today (2026-12-09): Week 1 Day 3.");
  // Furthest is by position, not by date: Day 5 last week, Day 2 yesterday.
  const wentBack = new Map([["e", on("2026-12-04")], ["b", on("2026-12-09")]]);
  const rows = [...WEEK1, day("f", 2, 1), day("g", 2, 2)];
  assertEquals(tail(programDaysFacts(rows, wentBack, null, "2026-12-10"))[0], "Furthest day trained: Week 1 Day 5. In order after it: Week 2 Day 1, then Week 2 Day 2.");
  // Nothing trained yet.
  assertEquals(tail(programDaysFacts(WEEK1, new Map(), null, "2026-12-10"))[0], "No day of Month 1 trained yet. In order from the start: Week 1 Day 1, then Week 1 Day 2.");
  // Without today's date the facts are as they were: no line is added.
  assert(!programDaysFacts(WEEK1, skipped).includes("Furthest"));
});

Deno.test("2. the end of what is written is said, never a day made up", () => {
  const withOutline = [...WEEK1, day("w2", 2, 1, "outline")];
  assertEquals(tail(programDaysFacts(withOutline, new Map([["d", on("2026-12-09")]]), null, "2026-12-10"))[0],
    "Furthest day trained: Week 1 Day 4. In order after it: Week 1 Day 5, then Week 2, which is not written yet.");
  assertEquals(tail(programDaysFacts(withOutline, new Map([["e", on("2026-12-09")]]), null, "2026-12-10"))[0],
    "Furthest day trained: Week 1 Day 5. In order after it: Week 2, which is not written yet.");
  // The last day of the month, with no week after it.
  assertEquals(tail(programDaysFacts(WEEK1, new Map([["e", on("2026-12-09")]]), null, "2026-12-10"))[0],
    "Furthest day trained: Week 1 Day 5. In order after it: nothing more in Month 1.");
  assertEquals(tail(programDaysFacts(WEEK1, new Map([["d", on("2026-12-09")]]), null, "2026-12-10"))[0],
    "Furthest day trained: Week 1 Day 4. In order after it: Week 1 Day 5, then nothing more in Month 1.");
});

Deno.test("3. the calendar from today on: program days and Engine days", () => {
  const engine = {
    days: [
      { program_sequence_order: 21, engine_workout_day_number: 40, week_number: 5, month: 2 },
      { program_sequence_order: 22, engine_workout_day_number: 41, week_number: 5, month: 2 },
      { program_sequence_order: 30, engine_workout_day_number: 41, week_number: 6, month: 2 },
    ],
    dayTypes: [{ id: "anaerobic", name: "Anaerobic" }],
  };
  const rows = [
    { scheduled_date: "2026-12-13", program_workout_id: null, engine_workout_id: "ew", engine_workouts: { day_type: "anaerobic", day_number: 41 } },
    { scheduled_date: "2026-12-12", program_workout_id: "d", engine_workout_id: null, engine_workouts: null },
    { scheduled_date: "2026-12-09", program_workout_id: "c", engine_workout_id: null, engine_workouts: null }, // yesterday: not written
    { scheduled_date: "2026-12-14", program_workout_id: "a-day-of-another-program", engine_workout_id: null, engine_workouts: null },
    { scheduled_date: "2026-12-15", program_workout_id: null, engine_workout_id: "ex", engine_workouts: { day_type: "anaerobic", day_number: 999 } },
  ];
  assertEquals(scheduleText(rows, WEEK1, engine, "2026-12-10"), "- 2026-12-12: Month 1 Week 1 Day 4\n- 2026-12-13: Engine Day 22 (Anaerobic)");
  // Scheduled for today counts as from today on.
  assert(scheduleText(rows, WEEK1, engine, "2026-12-12").startsWith("- 2026-12-12: Month 1 Week 1 Day 4"));
  assertEquals(scheduleText([], WEEK1, engine, "2026-12-10"), "");
  assertEquals(SCHEDULE_TITLE, "WHAT THEY HAVE SCHEDULED (days they put on their own calendar, from today on)");
});

Deno.test("4. both are in the coach's text and no builder's", () => {
  const coach = COACH_SECTIONS as readonly string[];
  assert(coach.includes("schedule") && coach.indexOf("schedule") === coach.indexOf("position") + 1);
  assert(!(BUILDER_SECTIONS as readonly string[]).includes("schedule"));
  const text = read("./member-record-text.ts");
  assert(text.includes(`{ key: "schedule", title: SCHEDULE_TITLE, text: scheduled }`));
  assert(text.includes("editViewFromRows(program?.id ?? null, days, trainedLogs, input.openWorkoutId ?? null, anchor.todayIso)"));
  const chat = read("../chat/index.ts");
  assert(chat.includes(`["account", "engine_detail", "coach_changes", "schedule"]`));
});

Deno.test("5. the coach's rule is the founder's; the old 'never name a next session' is gone from the chat", () => {
  const chat = read("../chat/index.ts");
  for (const must of [
    "WHAT IS NEXT. Show them what is upcoming; when to train it is theirs to decide.",
    "There is no fixed schedule unless they set one themselves (WHAT THEY HAVE SCHEDULED).",
    "With THEIR PROGRAM only, the program. With THEIR ENGINE only, the Engine. With both, give both",
    "is the day after the furthest day they have trained, as WHICH DAYS THEY HAVE TRAINED gives it. Do not send them back to a day they skipped unless they ask about it.",
    "is the next session THEIR ENGINE names.",
    "Asked about today: a day scheduled for today is the answer. With none, show what is next. If they have already trained it today, say so, then name what follows.",
    "Asked about tomorrow: a day scheduled for tomorrow is the answer. With none, look at the",
    "If it says none, they are thinking two days ahead: show TWO days in full, the next day labelled as today's and the one after it labelled as tomorrow's. If they have trained today, show the next day as tomorrow's.",
    "Show each day you name in full.",
    "If the day after is not written yet, say so.",
    `(has("position") || has("engine") ? WHAT_IS_NEXT_RULES : "")`,
  ]) assert(chat.includes(must), `chat is missing: ${must}`);
  for (const gone of ["NEVER state a 'current day' or 'next session' as a fact.", "the first day you have not trained", "The app does not record which day they are"]) {
    assert(!chat.includes(gone), `chat still has: ${gone}`);
  }
});
