// D94 (owner, 2026-12-19): a limit may stay, but every cut says so, and every
// gap or failed read is stated. Within a logged session nothing is cut.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { atReadLimit } from "./member-record-text.ts";
import { goalLabel, GOAL_MAX_CHARS } from "./goal-text.ts";
import { buildActivityChatContext, outsideTrainingFromRows } from "./athlete-activities.ts";
import { standingsText } from "./standings.ts";
import { resetCutoff } from "./engine-reset.ts";

const read = (f: string) => Deno.readTextFileSync(new URL(f, import.meta.url));

Deno.test("a read that came back full says older rows may exist; one that did not says nothing", () => {
  assertEquals(atReadLimit(new Array(59).fill(0), 60, "saved requests"), "");
  assertEquals(atReadLimit(new Array(60).fill(0), 60, "saved requests"), "(Only the newest 60 saved requests are read. Older ones, if there are any, are not shown here.)");
  const text = read("./member-record-text.ts");
  for (const limit of ["COACH_NOTES_READ_LIMIT", "COACH_CHANGES_READ_LIMIT", "SCHEDULE_READ_LIMIT", "LOGGED_COMPETITION_READ_LIMIT", "TIME_TRIALS_READ_LIMIT"]) {
    assert(text.includes(`, ${limit},`), `the text does not say when ${limit} is reached`);
  }
});

Deno.test("the goal is called whole only when it is whole", () => {
  assertEquals(goalLabel("lift more"), "whole, their words");
  assertEquals(goalLabel("x".repeat(GOAL_MAX_CHARS + 10)), `the last ${GOAL_MAX_CHARS} of ${GOAL_MAX_CHARS + 10} characters, their words`);
});

Deno.test("outside training: the count shown is said, and activities with no duration are said to be out of the hours", () => {
  const today = new Date().toISOString().slice(0, 10);
  // deno-lint-ignore no-explicit-any
  const rows: any[] = Array.from({ length: 12 }, (_, i) => ({ date: today, activity_type: "run", duration_minutes: i < 2 ? null : 30 }));
  const text = buildActivityChatContext(outsideTrainingFromRows(rows, [], today));
  assert(text.includes("Totals (every activity they logged): 12 activities"), text);
  assert(text.includes("5 hrs logged across 10 of them (2 have no duration and are not in the hours)"), text);
  assert(text.includes("Recent (the newest 10 of 12 are shown, newest first"), text);
  assert(!text.includes("exact") && !text.includes("~"), text);
  // Every row is read, so the totals are over all of them.
  const record = read("./member-record.ts");
  const pull = record.slice(record.indexOf("export async function pullOutsideTraining"), record.indexOf("// ── The pulls the bundle was built from"));
  assert(pull.includes("everyRow<") && !pull.includes(".limit("));
});

Deno.test("standings: a saved number that is not used is named with the reason", () => {
  // deno-lint-ignore no-explicit-any
  const row: any = { age: 30, height: 70, bodyweight: 180, gender: null, units: "lbs", lifts: { back_squat: 3000, deadlift: 400, front_squat: 250 }, skills: {}, conditioning: { "2k_row": "fast" }, equipment: {} };
  const text = standingsText(row);
  assert(text.includes("(Their saved back squat of 3000 lbs is above 1500 lbs"), text);
  assert(text.includes('(Their saved 2k row "fast" could not be read as a time'), text);
});

Deno.test("a stored reset stamp that is not a date is a logged error, not a quiet 'never reset'", () => {
  const seen: unknown[][] = [];
  const was = console.error;
  console.error = (...a: unknown[]) => { seen.push(a); };
  try {
    assertEquals(resetCutoff(null), null);
    assertEquals(seen.length, 0);
    assertEquals(resetCutoff("not a date"), null);
    assertEquals(seen.length, 1);
  } finally { console.error = was; }
});

Deno.test("within a logged session nothing is cut; the list's own cut is said", () => {
  const src = read("./training-history.ts");
  for (const cut of ["count >= 3", ".slice(0, 3)", ".slice(0, 4)", ".slice(0, 60)", ".slice(0, 80)", ".slice(0, 200)"]) assert(!src.includes(cut), cut);
  assert(src.includes("older lines, from") && src.includes("left out of this list"));
  // A failed profile read is said in the profile section, never taken for "none saved".
  assert(read("./member-record-text.ts").includes("Say the profile could not be read; do not say nothing is saved."));
  // A saved block that comes back without its set count is a failed read.
  assert(read("./member-record.ts").includes("came back without its count of logged sets"));
});
