// D109 (owner, 2026-12-19): no value is put in the place of one that is not
// saved. A missing value is a logged error, or the text says it is not on file.
import { assert, assertEquals, assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { requireUnits, unitsOnFile } from "./units-on-file.ts";
import { memberProfileText } from "./profile-on-file.ts";
import { savedRequestsText } from "./coach-notes.ts";

const read = (f: string) => Deno.readTextFileSync(new URL(f, import.meta.url));
// deno-lint-ignore no-explicit-any
type Any = any;

Deno.test("the member's unit is the one saved; with none saved, pounds are not put in its place", () => {
  assertEquals(unitsOnFile("kg"), "kg");
  assertEquals(unitsOnFile("lbs"), "lbs");
  assertEquals(unitsOnFile(null), null);
  assertEquals(unitsOnFile("stone"), null);
  assertThrows(() => requireUnits(null), Error, "units are not on file");
  const none = memberProfileText({ age: 30, gender: "female", height: 165, bodyweight: 60, units: null, lifts: { back_squat: 100 } } as Any);
  assert(none.includes("Units: not set") && none.includes("back squat 100 (unit not set)") && !none.includes(" lbs"), none);
  const kg = memberProfileText({ age: 30, gender: "female", height: 165, bodyweight: 60, units: "kg", lifts: { back_squat: 100 } } as Any);
  assert(kg.includes("Height: 165 cm") && kg.includes("Bodyweight: 60 kg") && kg.includes("Units: kg"), kg);
});

Deno.test("no program writer or reader writes pounds for a member with no unit saved", () => {
  for (const f of ["./compose-metcons.ts", "./day-writer.ts", "./engine/pipeline.ts", "./engine/cohort.ts"]) {
    const src = read(f);
    assert(src.includes("requireUnits(") && !src.includes('units ?? "lbs"') && !src.includes('=== "kg" ? "kg" : "lbs"'), f);
  }
  assert(read("./build-writer-payload.ts").includes("units are not on file: a program cannot be written"));
  for (const f of ["./program-review.ts", "./standings.ts", "./profile-on-file.ts"]) assert(read(f).includes("unitsOnFile("), f);
  assert(!read("../workout-review/index.ts").includes('m.weight_unit ?? "lbs"'));
});

Deno.test("a saved request whose length is none of the three is said to be that, not read as one week", () => {
  const was = console.error; console.error = () => {};
  try {
    const text = savedRequestsText([{ id: "n", text: "more rowing", horizon: "for_ever" as Any, created_at: "2026-12-01T10:00:00Z", expires_at: null } as Any], { timezone: "UTC" });
    assert(text.includes("how long it lasts is not on file") && !text.includes("for the next week written"), text);
  } finally { console.error = was; }
});

Deno.test("today's question count: no row for today is none asked; anything else that is not a count is a failed read", () => {
  const src = read("./member-record.ts");
  assert(src.includes("if (value == null) return 0;") && src.includes("questionsToday: questionsCount(must(today, \"get_daily_usage\")),"));
  assert(!src.includes('?? 0) || 0'));
});

Deno.test("the 54 written weights with no unit are given the member's own unit by a prepared statement", () => {
  const sql = read("../../migrations/20261219110000_written_weights_get_their_unit.sql");
  assert(sql.includes("SET weight_unit = ap.units") && sql.includes("AND m.weight_unit IS NULL") && sql.includes("AND ap.units IN ('lbs', 'kg');"));
  assert(sql.includes("NOT APPLIED BY THE BUILD"));
});
