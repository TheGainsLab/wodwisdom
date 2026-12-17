import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { formatUpcomingProgrammingWeek, upcomingProgrammingWeekFromRecord } from "./programming-week.ts";
import { nextDayOf } from "./program-position-answer.ts";
import type { MemberRecord } from "./member-record.ts";

const day = (m: number, w: number, d: number, status = "written") => ({ id: `m${m}w${w}d${d}`, month_number: m, week_num: w, day_num: d, status, day_type: "fitness", classified_archetype: null, workout_text: null, sort_order: d });
const block = (dayId: string, type: string, scheme: string, n: number) => ({ id: `${dayId}-${type}`, program_workout_id: dayId, block_type: type, block_label: null, block_scheme: scheme, time_cap_seconds: null, sort_order: n });
const move = (blockId: string, movement: string) => ({ block_id: blockId, movement, sort_order: 1 });
// Two months built, two weeks each, two days a week. Logs make a day trained.
const DAYS = [1, 2].flatMap((m) => [1, 2].flatMap((w) => [1, 2].map((d) => day(m, w, d))));
const record = (trainedIds: string[], days = DAYS, committed: boolean | null = true) => {
  const blocks = days.flatMap((d) => [block(d.id, "warm-up", "easy", 1), block(d.id, "strength", "5 x 5", 2), block(d.id, "accessory", "3 x 10", 3), block(d.id, "metcon", "AMRAP 12", 4)]);
  return {
    sections: {
      program: { data: { program: { id: "p", name: "P", committed }, days } },
      trained: { data: {
        logs: trainedIds.map((id) => ({ id: `log-${id}`, source_id: id, workout_date: "2026-12-10", status: "in_progress" })),
        savedBlocks: trainedIds.map((id) => ({ log_id: `log-${id}`, block_type: "strength", score: null, sets_logged: 3, rx: null, rpe: null })),
        blocks: [], entries: [],
      } },
      day_blocks: { data: { blocks, movements: blocks.filter((b) => b.block_type === "strength").map((b) => move(b.id, "Back Squat")) } },
    },
  } as unknown as MemberRecord;
};
const dayNames = (text: string) => text.split("\n").filter((l) => l.startsWith("  ")).map((l) => l.trim().split(" (fitness)")[0]);

Deno.test("the week handed to the sequencer is the pages' week: the untrained days of the week holding their next day", () => {
  // Nothing trained: Month 1, Week 1, both days. Not Week 1 of every month.
  assertEquals(dayNames(upcomingProgrammingWeekFromRecord(record([]))), ["Week 1 Day 1", "Week 1 Day 2"]);
  // One day trained (a log that is in progress counts, by the one trained rule): the rest of that week.
  assertEquals(dayNames(upcomingProgrammingWeekFromRecord(record(["m1w1d1"]))), ["Week 1 Day 2"]);
  // A day skipped inside the week they are in is still theirs to train.
  assertEquals(dayNames(upcomingProgrammingWeekFromRecord(record(["m1w1d2"]))), ["Week 1 Day 1"]);
  // Month 1 done: Month 2, Week 1, named as every reader is given it.
  assertEquals(dayNames(upcomingProgrammingWeekFromRecord(record(["m1w1d1", "m1w1d2", "m1w2d1", "m1w2d2"]))), ["Week 5 (Month 2, Week 1) Day 1", "Week 5 (Month 2, Week 1) Day 2"]);
  // It is the pages' rule, not one of its own.
  for (const t of [[], ["m1w1d1"], ["m1w1d2"], ["m1w2d1"], ["m2w1d1"]] as string[][]) {
    const next = nextDayOf(DAYS, new Set(t))!;
    const text = upcomingProgrammingWeekFromRecord(record(t));
    assert(text.includes(` Day ${next.day_num} (fitness)`), `${t}: ${text}`);
  }
  const src = Deno.readTextFileSync(new URL("./programming-week.ts", import.meta.url));
  assert(src.includes("const next = nextDayOf(days, trained);") && src.includes("trainedDayLogs(R.trained.data.logs, R.trained.data.savedBlocks)"));
  for (const gone of ["pickNextWeek", "summarizeProgramDay", "workout_text", 'status === "completed"']) assert(!src.includes(gone), `${gone} is back`);
});

Deno.test("each day carries its load from the written blocks; warm-up and accessory are left out", () => {
  const text = upcomingProgrammingWeekFromRecord(record(["m1w1d1"]));
  assertEquals(text,
    "UPCOMING AI-PROGRAMMING WEEK (All Access — the athlete trains this alongside the Engine, in their own order; it is written first). These are the days of the week they are in that they have not trained:\n" +
    "  Week 1 Day 2 (fitness): Strength: 5 x 5; Back Squat · Metcon: AMRAP 12\n");
  assert(!text.includes("(no detail)") && !text.includes("easy") && !text.includes("3 x 10"));
  // A day with none of those blocks says so.
  assertEquals(formatUpcomingProgrammingWeek([{ week: "Week 2", day: 1, kind: "rest", blocks: [] }]).split("\n")[1], "  Week 2 Day 1 (rest): (no strength, skills, metcon or cardio block written)");
});

Deno.test("nothing is handed over with no program, nothing left to train, or a program not accepted", () => {
  assertEquals(formatUpcomingProgrammingWeek([]), "");
  assertEquals(upcomingProgrammingWeekFromRecord(record(DAYS.map((d) => d.id))), "");
  assertEquals(upcomingProgrammingWeekFromRecord(record([], DAYS, false)), "");
  // A week that is only an outline has nothing to show.
  assertEquals(upcomingProgrammingWeekFromRecord(record([], [day(1, 1, 1, "outline")])), "");
  // The sequencer's record is read for the month the member is in, so that week's blocks are in it.
  const run = Deno.readTextFileSync(new URL("./run-resequence.ts", import.meta.url));
  assert(run.includes('movementColumns: MOVEMENT_COLUMNS, month: "member" }, ["account", "engine_detail"]') && run.includes("upcomingProgrammingWeekFromRecord(record);"));
});
