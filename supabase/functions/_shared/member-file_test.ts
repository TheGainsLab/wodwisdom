import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { addOnsSection, assembleMemberFile, filledPairs, numbersSection } from "./member-file.ts";

Deno.test("filledPairs lists only what holds a value", () => {
  assertEquals(filledPairs({ back_squat: 225, deadlift: null, bench_press: 0, snatch: "" }), "back squat 225");
  assertEquals(filledPairs(null), "");
});

Deno.test("the numbers are given as entered, in the member's units, and say when nothing is entered", () => {
  const text = numbersSection({ units: "kg", gender: "female", age: 34, lifts: { back_squat: 90 }, skills: {}, conditioning: null });
  assert(text.includes("1-rep max in kg: back squat 90"));
  assert(text.includes("Skills, as they rated them: none rated"));
  assert(text.includes("Conditioning benchmarks: none entered"));
  assertEquals(numbersSection(null), "");
});

Deno.test("add-ons are stated only when the member is on them", () => {
  assertEquals(addOnsSection({ days_per_week: 4 }), "");
  assert(addOnsSection({ days_per_week: 2 }).includes("two days a week"));
  assert(addOnsSection({ engine_program_version: "5-day", engine_current_day: 12 }).includes('"5-day", on day 12'));
});

Deno.test("empty sections are left out of the file", () => {
  const text = assembleMemberFile([
    { key: "a", title: "A", text: "one" },
    { key: "b", title: "B", text: "  " },
    { key: "c", title: "C", text: "three" },
  ]);
  assertEquals(text, "=== A ===\none\n\n=== C ===\nthree");
});

Deno.test("the file is not given the evaluation or the month in review", async () => {
  const src = await Deno.readTextFile(new URL("./member-file.ts", import.meta.url));
  const code = src.split("\n").filter((l) => !l.trim().startsWith("*") && !l.trim().startsWith("//") && !l.trim().startsWith("/*")).join("\n");
  for (const table of ["profile_evaluations", "training_evaluations", "coach_state"]) assert(!code.includes(table), table);
});

Deno.test("the file saves nothing", async () => {
  const src = await Deno.readTextFile(new URL("./member-file.ts", import.meta.url));
  for (const write of [".insert(", ".update(", ".upsert(", ".delete("]) assert(!src.includes(write), write);
});
