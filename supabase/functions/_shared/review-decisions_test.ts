// The decisions of the review of builds 1 to 12 (owner, 2026-12-19): D115 to
// D126. Each test names the decision it holds in place.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { profileWithZone, zoneAsOnFile } from "./member-record.ts";
import { formatEngineSession } from "./training-history.ts";
import { placed } from "./engine-review.ts";
import { WEEK_BEING_WRITTEN, WEEK_DUE_NOW, WEEK_DUE_RETRY, weekArrival } from "./program-position-answer.ts";
import { retryTimesByMonth } from "./week-retry.ts";
import { buildProblemOf } from "./build-ready.ts";
import { COACH_NOTE_PROMPT } from "./coach-notes.ts";

const read = (f: string) => Deno.readTextFileSync(new URL(f, import.meta.url));
// deno-lint-ignore no-explicit-any
type Any = any;

Deno.test("D115: an older Engine session with no stored workout says its layout is not on file", () => {
  const session = { id: "s", date: "2026-07-01", day_type: "interval", modality: "c2_row_erg", units: "cal", target_pace: null, actual_pace: "20", total_output: "200", performance_ratio: null, average_heart_rate: null, peak_heart_rate: null, perceived_exertion: null, workout_data: null, workout: null };
  assert(formatEngineSession(session as Any).includes("its work and rest as given are not on file"));
  const src = read("./member-record.ts");
  assert(src.includes("if (sequencerDayStood) return null;") && !src.includes(".sort((a, b) => (a.created_at < b.created_at ? 1 : -1))[0];\n  const workout = written"));
});

Deno.test("D116: the column's own UTC is not a zone until the app has saved one", async () => {
  assertEquals(zoneAsOnFile({ timezone: "UTC", timezone_set_at: null }).timezone, null);
  assertEquals(zoneAsOnFile({ timezone: "UTC", timezone_set_at: "2026-12-19T10:00:00Z" }).timezone, "UTC");
  assertEquals(zoneAsOnFile({ timezone: "America/Denver", timezone_set_at: null }).timezone, null);
  // Read without the marker (the statement not yet run): the saved zone counts, as it did.
  assertEquals(zoneAsOnFile({ timezone: "UTC" }).timezone, "UTC");
  const selects: string[] = [];
  const supa = { from: () => ({ select: (cols: string) => { selects.push(cols); return { eq: () => ({ maybeSingle: () => Promise.resolve(cols.includes("timezone_set_at") ? { data: null, error: { message: "column profiles.timezone_set_at does not exist" } } : { data: { timezone: "Europe/Paris" }, error: null }) }) }; } }) };
  assertEquals(await profileWithZone(supa as Any, "u", "timezone"), { data: { timezone: "Europe/Paris" }, error: null });
  assertEquals(selects, ["timezone, timezone_set_at", "timezone"]);
  const sql = read("../../migrations/20261219130000_timezone_saved_by_the_app.sql");
  assert(sql.includes("NOT APPLIED BY THE BUILD") && sql.includes("WHERE timezone_set_at IS NULL AND timezone <> 'UTC';"));
  // No server file reads the zone column around the one reader.
  for (const f of ["../chat/index.ts", "../workout-review/index.ts", "./account-status-load.ts"]) assert(!/from\("profiles"\)\.select\("[^"]*timezone/.test(read(f)), f);
});

Deno.test("D120: how long a note lasts is the member's tap, never the Coach's pick", () => {
  assert(COACH_NOTE_PROMPT.includes("HOW LONG A NOTE LASTS IS THE ATHLETE'S CHOICE") && !COACH_NOTE_PROMPT.includes("Horizon is next_week unless"));
  const tool = read("./coach-notes.ts");
  assert(tool.includes('required: ["text", "rationale"],') && !tool.includes("next_week unless they said it is ongoing"));
  assert(read("../chat/index.ts").includes('nIn.horizon === "until_removed" || nIn.horizon === "next_week" ? nIn.horizon : null;'));
  const card = read("../../../src/components/CoachNoteCard.tsx");
  assert(card.includes("'Next week only'") && card.includes("'Until I remove it'") && card.includes("data.horizon === l.value ? ("));
});

Deno.test("D121: a day number that was not saved is given only when it can be only one", () => {
  const mapping = [
    { program_sequence_order: 1, engine_workout_day_number: 10 },
    { program_sequence_order: 2, engine_workout_day_number: 11 },
    { program_sequence_order: 9, engine_workout_day_number: 11 },
  ];
  const s = (extra: Any) => ({ id: "s", sequence_position: null, program_day_number: null, ...extra });
  const at = (rows: Any[]) => placed(rows as Any, mapping as Any).map((r) => [r.at, r.completedDay]);
  assertEquals(at([s({ sequence_position: 9 })]), [[9, true]]);
  assertEquals(at([s({ program_day_number: 10 })]), [[1, false]]);
  // Catalog day 11 sits at days 2 and 9: which it was is not on file, so it is placed at neither.
  assertEquals(at([s({ program_day_number: 11 })]), []);
  assert(read("./schedule-save.ts").includes("engine_position: at.position, engine_program: at.program"));
  assert(read("../../migrations/20261219140000_calendar_keeps_the_engine_day_number.sql").includes("ADD COLUMN IF NOT EXISTS engine_position integer NULL;"));
  assert(read("../../../src/lib/trainingSchedule.ts").includes("...(position != null ? { position } : {})"));
});

Deno.test("D122: the one incomplete sequencer day is retired by a prepared statement, nothing deleted", () => {
  const sql = read("../../migrations/20261219150000_retire_one_incomplete_sequencer_day.sql");
  assert(sql.includes("NOT APPLIED BY THE BUILD") && sql.includes("SET archived_at = now()") && !/\bDELETE\b/.test(sql));
});

Deno.test("D124: a week that is due says what the server knows, and a time only when it has one", () => {
  const BUILT = "2026-12-01T00:00:00Z";
  const due = { monthStartedAt: BUILT, weekInMonth: 2, previousWeekLabel: 1, isNext: true, beingWritten: false, now: new Date("2026-12-09T00:00:00Z") };
  assertEquals(weekArrival(due), { text: WEEK_DUE_NOW, by: null });
  assertEquals(weekArrival({ ...due, retryAt: "2026-12-09T04:00:00Z" }), { text: WEEK_DUE_RETRY, by: "2026-12-09T04:00:00.000Z" });
  // The retry time has passed: the next run takes it.
  assertEquals(weekArrival({ ...due, retryAt: "2026-12-08T23:00:00Z" }), { text: WEEK_DUE_NOW, by: null });
  assertEquals(weekArrival({ ...due, beingWritten: true }), { text: WEEK_BEING_WRITTEN, by: null });
  for (const t of [WEEK_DUE_NOW, WEEK_DUE_RETRY, WEEK_BEING_WRITTEN]) assert(!/within the hour|few minutes/.test(t), t);
  assertEquals(WEEK_DUE_NOW, "Due now. It is written at the next hourly run.");
  // The retry time is the weekly job's own: one failed week job, started 02:00, waits an hour less the slack.
  const jobs = [{ status: "failed", created_at: "2026-12-09T02:00:00Z", month: 1, isWeekJob: true }];
  const months = [{ month_number: 1, created_at: BUILT, last_fill_error: null, last_fill_attempt_at: "2026-12-09T02:00:00Z" }, { month_number: 2, created_at: BUILT }];
  assertEquals([...retryTimesByMonth(months, jobs)], [[1, "2026-12-09T02:55:00.000Z"]]);
});

Deno.test("D126: a program is not written from a saved value the form no longer allows", () => {
  const ok = { days_per_week: 4, session_length_minutes: 60, units: "kg" };
  assertEquals(buildProblemOf(ok), null);
  assertEquals(buildProblemOf({ ...ok, session_length_minutes: null }), null);
  assertEquals(buildProblemOf({ ...ok, days_per_week: 12 })?.code, "DAYS_PER_WEEK_OUT_OF_RANGE");
  assertEquals(buildProblemOf({ ...ok, session_length_minutes: 180 })?.message, "Your profile says 180 minutes a session. Choose 30 to 120 minutes on your profile, save, then build.");
  assertEquals(buildProblemOf({ ...ok, session_length_minutes: 65 })?.code, "SESSION_LENGTH_OUT_OF_RANGE");
  assertEquals(buildProblemOf({ ...ok, units: null })?.code, "UNITS_REQUIRED");
  assertEquals(buildProblemOf({ ...ok, days_per_week: null })?.code, "DAYS_PER_WEEK_REQUIRED");
});

import { assembleMemberText, memberTextFromRecord, NONE_ON_FILE } from "./member-record-text.ts";
import { archivedAtOf, engineSettingsOf } from "./member-record.ts";
import { assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";

Deno.test("D117: a section that was read and holds nothing says so; one that was not read is left out", () => {
  assertEquals(NONE_ON_FILE, "None on file.");
  const src = read("./member-record-text.ts");
  // Read for every reader, so they say "None on file." when empty.
  for (const key of ["saved_requests", "position", "program", "last_month_metcons", "did", "logged", "outside", "competition", "evaluation"]) {
    assert(new RegExp(`\\{ key: "${key}",[^\\n]*, read: true \\},`).test(src), key);
  }
  // From the profile: not said to be none when the profile itself could not be read.
  for (const key of ["loads", "standings", "add_ons"]) assert(new RegExp(`\\{ key: "${key}",[^\\n]*, read: !profileUnread \\},`).test(src), key);
  // Read only for some readers: left out when it was not read.
  assert(src.includes("read: !!r.schedule }") && src.includes("read: !!r.coach_changes }") && src.includes("read: !!engineDetail }"));
  // About the screen, not the member: never "None on file.".
  for (const key of ["program_day", "engine_day", "library", "today"]) assert(!new RegExp(`\\{ key: "${key}",[^\\n]*read:`).test(src), key);
  // A member with nothing at all still has no text for a builder.
  assert(src.includes("anything && read && s.text.trim() === \"\" ? { ...s, text: NONE_ON_FILE } : s"));
  assertEquals(assembleMemberText([{ key: "outside", title: "TRAINING OUTSIDE THE PROGRAM", text: NONE_ON_FILE }]), "=== TRAINING OUTSIDE THE PROGRAM ===\nNone on file.");
  void memberTextFromRecord;
});

Deno.test("no stand-in for a missing Engine day or an unreadable archive date; a long conversation says it was cut", () => {
  assertEquals(engineSettingsOf({ engine_program_version: "main_5day", engine_current_day: null } as Any).startPos, null);
  assertEquals(engineSettingsOf({ engine_program_version: "main_5day", engine_current_day: 14 } as Any).startPos, 14);
  assertEquals(archivedAtOf({ programs_archived_at: null } as Any), null);
  assertEquals(archivedAtOf({ programs_archived_at: "2026-11-01T00:00:00Z" } as Any), "2026-11-01T00:00:00Z");
  assertThrows(() => archivedAtOf({ programs_archived_at: "soon" } as Any), Error, "is not a date");
  const chat = read("../chat/index.ts");
  assert(chat.includes("only the last ${CONVERSATION_TURNS_GIVEN} are given below") && chat.includes("prior.slice(-CONVERSATION_TURNS_GIVEN)"));
  assert(read("../../../src/App.tsx").includes("key.startsWith('wr_review_')"));
});

Deno.test("D101: the day writer's own reason for leaving a day alone does not reach the Coach", () => {
  const chat = read("../chat/index.ts");
  assert(!chat.includes("(${r.out.nothing})"));
  assert(chat.includes("untouched.push(dayName(r.d));"));
  assert(chat.includes("You are not given a reason: give none."));
  assert(!chat.includes("Tell the athlete what it found"));
});
