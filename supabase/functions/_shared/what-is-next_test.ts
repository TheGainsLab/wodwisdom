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
import { editViewFromRows, namedDays, programDaysFacts } from "./block-edit.ts";
import { buildDayWriterMessage } from "./day-writer.ts";
import { memberMonthOf, nextDayOf, weekLabel } from "./program-position-answer.ts";
import { BUILDER_SECTIONS, COACH_SECTIONS } from "./member-record-text.ts";
import { SCHEDULE_TITLE, scheduleText } from "./schedule-text.ts";
import { formatV3ProgramMonth } from "./training-program.ts";

const read = (p: string) => Deno.readTextFileSync(new URL(p, import.meta.url));
const day = (id: string, week_num: number, day_num: number, status: string | null = null, month_number = 1) => ({ id, week_num, day_num, status, month_number });
const WEEK1 = [day("a", 1, 1), day("b", 1, 2), day("c", 1, 3), day("d", 1, 4), day("e", 1, 5)];
const on = (date: string) => ({ workout_date: date });
const tail = (facts: string) => facts.split("\n").slice(-2);

Deno.test("1. next up is the pages' day: the first untrained day of the week they are in; and the day trained today", () => {
  // Days 1 and 3 trained, Day 2 not: Day 2 is in the week they are in, so it is next.
  const skipped = new Map([["a", on("2026-12-07")], ["c", on("2026-12-09")]]);
  assertEquals(tail(programDaysFacts(WEEK1, skipped, null, "2026-12-10")), [
    "Next up: Week 1 Day 2. After it: Week 1 Day 4.",
    "Program day trained today (2026-12-10): none.",
  ]);
  // Trained today.
  assertEquals(tail(programDaysFacts(WEEK1, skipped, null, "2026-12-09"))[1], "Program day trained today (2026-12-09): Week 1 Day 3.");
  // The week they are in is by position, not by date: Day 5 last week, Day 2 yesterday.
  const wentBack = new Map([["e", on("2026-12-04")], ["b", on("2026-12-09")]]);
  const rows = [...WEEK1, day("f", 2, 1), day("g", 2, 2)];
  assertEquals(tail(programDaysFacts(rows, wentBack, null, "2026-12-10"))[0], "Next up: Week 1 Day 1. After it: Week 1 Day 3.");
  // A day left untrained in a week before the one they are in is not next, and is said.
  const movedOn = new Map([["a", on("2026-12-01")], ["f", on("2026-12-08")]]);
  assertEquals(programDaysFacts(rows, movedOn, null, "2026-12-10").split("\n").slice(-3), [
    "Next up: Week 2 Day 2. After it: nothing more is built.",
    "Written days not trained in weeks before the one they are in: 4. These are not next; they are still there to train if they ask.",
    "Program day trained today (2026-12-10): none.",
  ]);
  // Nothing trained yet.
  assertEquals(tail(programDaysFacts(WEEK1, new Map(), null, "2026-12-10"))[0], "Next up: Week 1 Day 1. After it: Week 1 Day 2.");
  // The same day the pages name, for each case above.
  for (const [r, t] of [[WEEK1, skipped], [rows, wentBack], [rows, movedOn], [WEEK1, new Map()]] as const) {
    const next = nextDayOf(r, new Set(t.keys()))!;
    assert(programDaysFacts(r, t, null, "2026-12-10").includes(`Next up: Week ${next.week_num} Day ${next.day_num}.`));
  }
  // Without today's date no such line is added.
  assert(!programDaysFacts(WEEK1, skipped).includes("Next up"));
  // The coach's code works out no order of its own.
  const src = read("./block-edit.ts");
  for (const gone of ["Furthest day trained", "In order after it", "In order from the start"]) assert(!src.includes(gone), `${gone} is back`);
});

Deno.test("2. the end of what is written is said, never a day made up", () => {
  const withOutline = [...WEEK1, day("w2", 2, 1, "outline")];
  const done = (...ids: string[]) => new Map(ids.map((id) => [id, on("2026-12-09")]));
  assertEquals(tail(programDaysFacts(withOutline, done("a", "b", "c", "d"), null, "2026-12-10"))[0],
    "Next up: Week 1 Day 5. After it: Week 2, which is not written yet.");
  assertEquals(tail(programDaysFacts(withOutline, done("a", "b", "c", "d", "e"), null, "2026-12-10"))[0],
    "Next up: no written day is left to train. After that: Week 2, which is not written yet.");
  // The last day built, with no week after it.
  assertEquals(tail(programDaysFacts(WEEK1, done("a", "b", "c", "d", "e"), null, "2026-12-10"))[0],
    "Next up: no written day is left to train. After that: nothing more is built.");
  assertEquals(tail(programDaysFacts(WEEK1, done("a", "b", "c", "d"), null, "2026-12-10"))[0],
    "Next up: Week 1 Day 5. After it: nothing more is built.");
});

Deno.test("2b. the coach is given the month the member is in, and every other month as a line a week", () => {
  // Four months built; they have trained two days of Month 1.
  const all = [1, 2, 3, 4].flatMap((m) => [1, 2].flatMap((wk) => [1, 2].map((d) => day(`m${m}w${wk}d${d}`, wk, d, null, m))));
  const trained = new Map([["m1w1d1", on("2026-12-07")], ["m1w1d2", on("2026-12-08")]]);
  assertEquals(memberMonthOf(all, new Set(trained.keys())), 1);
  assertEquals(memberMonthOf(all, new Set()), 1);
  // Everything written is trained: the month of the furthest day trained.
  assertEquals(memberMonthOf(all, new Set(all.map((d) => d.id))), 4);
  // In Month 2 with Month 4 newest.
  const inTwo = new Set(["m1w1d1", "m1w1d2", "m1w2d1", "m1w2d2", "m2w1d1"]);
  assertEquals(memberMonthOf(all, inTwo), 2);
  const facts = programDaysFacts(all, trained, null, "2026-12-10", 1).split("\n");
  assertEquals(facts.slice(0, 5), [
    "THEIR PROGRAM DAYS, MONTH 1 (the month they are in)",
    "Week 1: Day 1 trained Mon Dec 7 · Day 2 trained Tue Dec 8",
    "Week 2: Days 1, 2 not trained",
    "Trained: 2 of 4 written days of Month 1.",
    "Next up: Week 2 Day 1. After it: Week 2 Day 2.",
  ]);
  assertEquals(facts.slice(6), [
    "THE WHOLE PROGRAM, week by week (only the month above is given in full below):",
    "Week 1: 2 of 2 trained", "Week 2: 0 of 2 trained",
    "Week 5 (Month 2, Week 1): 0 of 2 trained", "Week 6 (Month 2, Week 2): 0 of 2 trained",
    "Week 9 (Month 3, Week 1): 0 of 2 trained", "Week 10 (Month 3, Week 2): 0 of 2 trained",
    "Week 13 (Month 4, Week 1): 0 of 2 trained", "Week 14 (Month 4, Week 2): 0 of 2 trained",
  ]);
  // A week is named as the pages number it, with its place in the month after the first.
  assertEquals(weekLabel(1, 3), "Week 3");
  assertEquals(weekLabel(2, 2), "Week 6 (Month 2, Week 2)");
  // A change reaches the untrained days of the month they are in, not the newest month's.
  const view = editViewFromRows("p", all, trained, null, "2026-12-10", 1);
  assertEquals(view.days.map((d) => d.id), ["m1w2d1", "m1w2d2"]);
  // The coach may name a day's week as the pages number it.
  const two = all.filter((d) => d.month_number === 2);
  assertEquals(namedDays(two, [{ week: 6, day: 1 }]).days.map((d) => d.id), ["m2w2d1"]);
  assertEquals(namedDays(two, [{ week: 2, day: 1 }]).days.map((d) => d.id), ["m2w2d1"]);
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
  assertEquals(scheduleText(rows, WEEK1, engine, "2026-12-10"), [
    // Catalog day 41 sits at two days of their program (22 and 30) and the row
    // was saved before the day number was kept: the type is named, the number is not guessed (D121).
    "- 2026-12-12: Week 1 Day 4", "- 2026-12-13: an Engine day (Anaerobic); which day of their program it is was not saved with it",
    // A scheduled row that cannot be named is said, not skipped (D94).
    "- 2026-12-14: something is scheduled that is not a day of the program they are on, nor a day of their Engine program as it was read",
    "- 2026-12-15: something is scheduled that is not a day of the program they are on, nor a day of their Engine program as it was read",
  ].join("\n"));
  // The day number saved with the row is the one given, in the program it was saved for.
  const saved = [{ ...rows[0], engine_position: 30, engine_program: "main_5day" }];
  assertEquals(scheduleText(saved, WEEK1, engine, "2026-12-10", "main_5day"), "- 2026-12-13: Engine Day 30 (Anaerobic)");
  assert(scheduleText(saved, WEEK1, engine, "2026-12-10", "hyrox_5day").includes("was not saved with it"));
  // A catalog day at exactly one day of their program: that day, as before.
  assertEquals(scheduleText([{ ...rows[0], engine_workouts: { day_type: "anaerobic", day_number: 40 } }], WEEK1, engine, "2026-12-10"), "- 2026-12-13: Engine Day 21 (Anaerobic)");
  // A sequencer-written day with no number saved: never matched to a catalog day by its number.
  assert(scheduleText([{ ...rows[0], engine_workouts: { day_type: "anaerobic", day_number: 40, program_type: "gen:u" } }], WEEK1, engine, "2026-12-10").includes("was not saved with it"));
  // Scheduled for today counts as from today on.
  assert(scheduleText(rows, WEEK1, engine, "2026-12-12").startsWith("- 2026-12-12: Week 1 Day 4"));
  assertEquals(scheduleText([], WEEK1, engine, "2026-12-10"), "");
  assertEquals(SCHEDULE_TITLE, "WHAT THEY HAVE SCHEDULED (days they put on their own calendar, from today on)");
});

Deno.test("4. both are in the coach's text and no builder's", () => {
  const coach = COACH_SECTIONS as readonly string[];
  assert(coach.includes("schedule") && coach.indexOf("schedule") === coach.indexOf("position") + 1);
  assert(!(BUILDER_SECTIONS as readonly string[]).includes("schedule"));
  const text = read("./member-record-text.ts");
  assert(text.includes(`{ key: "schedule", title: SCHEDULE_TITLE, text: scheduled, read: !!r.schedule }`));
  assert(text.includes("editViewFromRows(program?.id ?? null, days, trainedLogs, input.openWorkoutId ?? null, anchor.todayIso, record.month ?? null)"));
  const chat = read("../chat/index.ts");
  assert(chat.includes(`["account", "engine_detail", "coach_changes", "schedule"]`));
});

Deno.test("5. the coach's rule is the founder's; the old 'never name a next session' is gone from the chat", () => {
  const chat = read("../chat/index.ts");
  for (const must of [
    "WHAT IS NEXT. Show them what is upcoming; when to train it is theirs to decide.",
    "There is no fixed schedule unless they set one themselves (WHAT THEY HAVE SCHEDULED).",
    "With THEIR PROGRAM only, the program. With THEIR ENGINE only, the Engine. With both, give both",
    'is the day the \\"Next up\\" line of THEIR PROGRAM DAYS names, and the day after that is its \\"After it\\". These are the same days their Home screen shows. Never work out an order yourself.',
    "A written day left untrained in an earlier week is not next; do not send them back to it unless they ask about it.",
    "Their file gives one month of the program in full: the month they are in.",
    "Never describe a workout you have not been given or read.",
    'Name a week the way THEIR PROGRAM DAYS names it',
    "A week number they give on its own",
    "It is never the week inside a later month",
    'month: "member" }, ["account", "engine_detail", "coach_changes", "schedule"]',
    "is the next session THEIR ENGINE names.",
    "Asked about today: a day scheduled for today is the answer. With none, say nothing is scheduled for today, then show the next day as next up. If they have already trained today, say so, then name what follows.",
    "Asked about tomorrow: a day scheduled for tomorrow is the answer. With none, say nothing is scheduled for tomorrow, then look at the",
    "If it says none, show TWO days in full, in order: the next up day and the one after it. If they have trained today, show the next up day. Never label a day that is not scheduled as today's or tomorrow's.",
    "Show each day you name in full.",
    "If the day after is not written yet, say so.",
    `(has("position") || has("engine") ? WHAT_IS_NEXT_RULES : "")`,
  ]) assert(chat.includes(must), `chat is missing: ${must}`);
  for (const gone of ["the day after the furthest day they have trained", "NEVER state a 'current day' or 'next session' as a fact.", "the first day you have not trained", "The app does not record which day they are"]) {
    assert(!chat.includes(gone), `chat still has: ${gone}`);
  }
});

Deno.test("6. the program text says which month it is and that later months are not given", () => {
  const days = [{ id: "d1", week_num: 2, day_num: 1, sort_order: 1 }];
  const text = new Map([["d1", "Strength\nDeadlift — 4×4"]]);
  const one = formatV3ProgramMonth({ id: "p", name: "P" } as never, 1, days, text, "", null, 4);
  assert(one.startsWith('TRAINING PROGRAM: "P" — month 1. This is the month they are in. Months 2 to 4 are built after it; their workouts are not given here (THE WHOLE PROGRAM lists their weeks). Every written day of month 1 in full:'), one);
  assert(one.includes("=== Week 2, Day 1 ==="));
  const three = formatV3ProgramMonth({ id: "p", name: "P" } as never, 3, days, text, "", null, 4);
  assert(three.includes("Month 4 is built after it; its workouts are not given here (THE WHOLE PROGRAM lists its weeks)."), three);
  assert(three.includes("=== Week 10 (Month 3, Week 2), Day 1 ==="));
  // In the newest month nothing is added.
  assert(formatV3ProgramMonth({ id: "p", name: "P" } as never, 4, days, text, "", null, 4).startsWith('TRAINING PROGRAM: "P" — month 4. Every written day in full:'));
  // The text holds no instruction: what to do is the chat's rule.
  const src = read("./training-program.ts");
  assert(!/say you can see|tell them/.test(src));
});

Deno.test("7. a week has one name in every text an AI reads: the day writer's heading, a used request, last month's metcons", () => {
  const msg = buildDayWriterMessage({ payload: { training_context: {} } as never, memberFile: "", memberWords: [], request: "swap", period: "today only", articles: "", examples: "", weekNum: 2, monthNum: 2, days: [{ dayNum: 1, blocks: [] }] } as never);
  assert(msg.includes("Week 6 (Month 2, Week 2), Day 1") && msg.includes("===== WEEK 6 (MONTH 2, WEEK 2) DAY 1 ====="), msg.slice(0, 400));
  for (const [file, line] of [
    ["./coach-notes.ts", "`; used to write ${weekLabel(w.month, w.week)}`"],
    ["./member-record-text.ts", "return `- ${weekLabel(month, d.week_num)} Day ${d.day_num}:"],
    ["./schedule-text.ts", "${weekLabel(day.month_number ?? 1, day.week_num)} Day ${day.day_num}"],
    ["./coach-changes-text.ts", "${weekLabel(day.month_number ?? 1, day.week_num)} Day ${day.day_num}"],
  ]) assert(read(file).includes(line), `${file} names a week its own way`);
});
