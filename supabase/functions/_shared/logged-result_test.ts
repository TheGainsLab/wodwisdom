/**
 * Stage 6b: the server saves a logged competition result whole.
 * Run: deno test --no-check --allow-read --allow-env
 */
import { assert, assertEquals } from "jsr:@std/assert";
import {
  ageBandFor, divisionOfField, fieldOfDivision, fieldOfGender, fieldRefusal, LOGGED_RESULT_REFUSALS,
  performedDate, placementColumns, readPlacement, readWorkoutEntry,
} from "./logged-result.ts";

const read = (p: string) => Deno.readTextFileSync(new URL(p, import.meta.url));

Deno.test("the field comes from the profile's gender and the entry's division, nothing else", () => {
  assertEquals(fieldOfGender("male"), "men");
  assertEquals(fieldOfGender("Female"), "women");
  assertEquals(fieldOfGender(""), null);
  assertEquals(fieldOfGender(null), null);
  assertEquals(fieldOfDivision(1), "men");
  assertEquals(fieldOfDivision(2), "women");
  assertEquals(fieldOfDivision(0), null);
  assertEquals(fieldOfDivision("1"), null);
  assertEquals(divisionOfField("men"), 1);
  assertEquals(divisionOfField("women"), 2);
  assertEquals(divisionOfField(null), null);
});

Deno.test("a result against the other field is refused; no gender asks for it; an unread field is never let through", () => {
  assertEquals(fieldRefusal("men", "men"), null);
  assertEquals(fieldRefusal("women", "women"), null);
  assertEquals(fieldRefusal("women", "men"), "OTHER_FIELD_MEN");
  assertEquals(fieldRefusal("men", "women"), "OTHER_FIELD_WOMEN");
  assertEquals(fieldRefusal(null, "men"), "GENDER_NOT_SET");
  assertEquals(fieldRefusal("men", null), "WORKOUT_UNREADABLE");
  assert(LOGGED_RESULT_REFUSALS.GENDER_NOT_SET.error.includes("Set your gender on your profile"));
  assert(LOGGED_RESULT_REFUSALS.WORKOUT_UNREADABLE.error.includes("nothing was saved"));
});

Deno.test("the age band is the service's seven bands; none without an age", () => {
  assertEquals([17, 18, 34, 35, 39, 40, 44, 45, 49, 50, 54, 55, 80].map(ageBandFor), [
    "under_18", "open_18_34", "open_18_34", "masters_35_39", "masters_35_39", "masters_40_44", "masters_40_44",
    "masters_45_49", "masters_45_49", "masters_50_54", "masters_50_54", "masters_55_plus", "masters_55_plus",
  ]);
  assertEquals(ageBandFor(null), null);
  assertEquals(ageBandFor(0), null);
  assertEquals(ageBandFor("30"), null);
});

Deno.test("the date is the one sent or the member's own date, and never after it", () => {
  assertEquals(performedDate(undefined, "2026-12-17"), { date: "2026-12-17" });
  assertEquals(performedDate("not a date", "2026-12-17"), { date: "2026-12-17" });
  assertEquals(performedDate("2026-12-01", "2026-12-17"), { date: "2026-12-01" });
  assertEquals(performedDate("2026-12-17", "2026-12-17"), { date: "2026-12-17" });
  // The 18th in UTC is still the 17th for this member: the 18th is refused.
  assertEquals(performedDate("2026-12-18", "2026-12-17"), { refusal: "PERFORMED_AT_IN_FUTURE" });
});

Deno.test("a placement is stored as the service gave it; with none, the five figures are empty", () => {
  const p = readPlacement({ field_size: 168287, worldwide_percentile: 61.4, worldwide_rank: 64958, cohort: { age_band: "open_18_34", cohort_size: 90000, cohort_percentile: 58.2 } });
  assertEquals(placementColumns(p), { worldwide_percentile: 61.4, worldwide_rank: 64958, field_size: 168287, cohort_percentile: 58.2, cohort_size: 90000 });
  assertEquals(placementColumns(readPlacement({ field_size: 10, worldwide_percentile: 50, worldwide_rank: 5 })).cohort_percentile, null);
  assertEquals(readPlacement({ error: "NO_CURVE" }), null);
  assertEquals(readPlacement(null), null);
  assertEquals(placementColumns(null), { worldwide_percentile: null, worldwide_rank: null, field_size: null, cohort_percentile: null, cohort_size: null });
});

Deno.test("the workout entry is read as the service sends it: its division, catalog id, name and movements", () => {
  const e = readWorkoutEntry({ division: 1, division_name: "Men", workout_catalog_id: "cat-1", workout_name: "18.1", movements: [{ name: "row" }, "toes-to-bar"], time_domain: { bucket: "long" }, classification: "mixed" });
  assertEquals(e, { division: 1, workout_catalog_id: "cat-1", workout_name: "18.1", movements: ["row", "toes-to-bar"], time_domain: "long", classification: "mixed" });
  assertEquals(readWorkoutEntry(null), null);
  assertEquals(fieldOfDivision(readWorkoutEntry({ workout_name: "x" })?.division), null);
});

Deno.test("the save function: one call saves it whole, in the order the rule needs", () => {
  const s = read("../log-throwback/index.ts");
  const order = ['refuse("PROFILE_UNREADABLE")', 'refuse("GENDER_NOT_SET")', "memberDay(zone.timezone).date", 'refuse("WORKOUT_UNREADABLE")', "fieldRefusal(gender, fieldOfDivision(meta.division))", "fetchPlacement(", ".insert({"];
  let at = 0;
  for (const step of order) {
    const next = s.indexOf(step, at);
    assert(next > at, `log-throwback: "${step}" is missing or out of order`);
    at = next;
  }
  assert(s.includes("standards_met: null"), "standards met is not stored empty");
  assert(s.includes("...placementColumns(placement)"), "the placement is not stored in the same save");
  assert(!s.includes("toISOString().slice(0, 10)"), "the date is still worked out in UTC");
  assert(!s.includes("body.standards_met"), "standards met is still taken from the browser");
});

Deno.test("the browser makes one call, writes nothing, and works out no date, age band or field", () => {
  const form = read("../../../src/components/competitionHistory/LogResultForm.tsx");
  assert(!form.includes("competition-placement"), "the form still fetches the placement itself");
  assert(!/\.from\(\s*'competition_workout_results'\s*\)/.test(form), "the form still writes the result row");
  assert(!form.includes("new Date()"), "the form still works out a date");
  assert(!form.includes("standards_met"), "the form still sends standards met");
  const list = read("../../../src/components/competitionHistory/CompetitionExplorer.tsx");
  assert(!list.includes("ageBandFor") && !list.includes("athleteDivision"), "the list still works out the age band or the field");
  // Since stage 6d-2 the server picks the rows for the member's field itself.
  assert(list.includes("library.workouts") && !list.includes("member_division"), "the list does not use the server's rows");
  assert(read("../competition-workouts/index.ts").includes("divisionOfField(fieldOfGender("), "the workouts answer does not use the member's field");
  let gone = false;
  try { Deno.statSync(new URL("../competition-placement/index.ts", import.meta.url)); } catch { gone = true; }
  assert(gone, "the separate placement function is still there");
  assert(read("../competition-catalog/index.ts").includes("member_division"), "the catalog answer does not carry the member's field");
});
