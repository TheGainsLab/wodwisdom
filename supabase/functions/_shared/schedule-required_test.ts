// deno test supabase/functions/_shared/schedule-required_test.ts --no-check --allow-read --allow-env
//
// Owner, 2026-12-19 (D108): the schedule cannot be saved without days per
// week, the session length is 60 from the start, and no program is built on
// an assumed number of days.
import { buildProblemOf } from "./build-ready.ts";
import { assert, assertEquals, assertThrows } from "jsr:@std/assert";
import { checkProfileForm } from "./profile-save.ts";
import { clampDaysPerWeek, daysPerWeekLogLine } from "./build-writer-payload.ts";
import { TRACK_RECOMMENDATION_UNREAD, trackRecommendationLine } from "./engine-track-advice.ts";

const form = { units: "lbs", age: "34", height: "70", bodyweight: "185", gender: "male", session_length_minutes: "60" };

Deno.test("the schedule card is not saved with days per week blank; the member is told what to enter", () => {
  const { row, problems } = checkProfileForm({ ...form, days_per_week: "", section: "schedule" });
  assertEquals(row, null);
  assertEquals(problems.map((p) => p.field), ["days_per_week"]);
  assert(/whole number from 2 to 6/.test(problems[0].message));
});

Deno.test("another card still saves while days per week is blank: a new member fills in their numbers first", () => {
  const { row, problems } = checkProfileForm({ ...form, days_per_week: "" });
  assertEquals(problems, []);
  assertEquals(row!.days_per_week, null);
});

Deno.test("the schedule card saves once days per week is given", () => {
  const { row } = checkProfileForm({ ...form, days_per_week: "4", section: "schedule" });
  assertEquals([row!.days_per_week, row!.session_length_minutes], [4, 60]);
});

Deno.test("no number of days is assumed for a build", () => {
  assertThrows(() => clampDaysPerWeek(null), Error, "days per week is not on file");
  assertThrows(() => clampDaysPerWeek(undefined), Error, "days per week is not on file");
  assertEquals(clampDaysPerWeek(4), 4);
  assertEquals(daysPerWeekLogLine(null), null);
  assertEquals(daysPerWeekLogLine(12), "days_per_week: profile says 12; built with 6 days (the range is 2 to 6).");
});

Deno.test("the builder itself refuses a member with no days per week, before a job is made", () => {
  const src = Deno.readTextFileSync(new URL("../generate-program-v3/index.ts", import.meta.url));
  // The check is the one rule (build-ready.ts), which says DAYS_PER_WEEK_REQUIRED.
  const guard = src.indexOf("const problem = buildProblemOf(profile.data);");
  assert(guard > 0);
  assertEquals(buildProblemOf({ units: "lbs" })?.code, "DAYS_PER_WEEK_REQUIRED");
  assert(guard < src.indexOf("Create the job already at stage 1"), "the check comes before the job is created");
});

Deno.test("a track recommendation that could not be read is said to be unread, never 'none'", () => {
  const line = trackRecommendationLine(TRACK_RECOMMENDATION_UNREAD, []);
  assert(line.includes("could not be read"));
  assert(!line.includes("none"));
});

Deno.test("the profile page starts the session length at 60 as a real value and sends the schedule card's save as one", () => {
  const page = Deno.readTextFileSync(new URL("../../../src/pages/AthletePage.tsx", import.meta.url));
  assert(page.includes("useState<string>(String(DEFAULT_SESSION_LENGTH_MINUTES))"));
  assert(page.includes("saveProfile({ section: 'schedule' })"));
  assert(!page.includes("sessionLengthMinutes || "), "nowhere shows 60 for a blank");
});
