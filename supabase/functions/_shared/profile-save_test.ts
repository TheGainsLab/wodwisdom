// deno test supabase/functions/_shared/profile-save_test.ts --no-check --allow-read --allow-env
//
// THE SERVER SAVES THE PROFILE (owner, 2026-12-17, stage 5a).
import { assert, assertEquals } from "jsr:@std/assert";
import { changedBySave, checkProfileForm, cleanAnswers, convertUnits, KG_PER_LB, readTime, saveEffect } from "./profile-save.ts";
import { numbersOf, numbersOutsideLimits } from "./profile-update.ts";
import { goalLines } from "./profile-on-file.ts";
import { getTierStatus, ALL_EQUIPMENT_KEYS, ALL_SKILL_KEYS } from "./tier-status.ts";
import { profileDrift } from "./weekly-fill.ts";
import { repoFile } from "./lock-files.ts";

const ok = { units: "lbs", age: "34", height: "70", bodyweight: "185", gender: "male", days_per_week: "5", session_length_minutes: "60" };
const fields = (form: Record<string, unknown>) => checkProfileForm(form).problems.map((p) => p.field);

Deno.test("a form inside every limit is saved as typed, numbers as numbers", () => {
  const { problems, row } = checkProfileForm({ ...ok, lifts: { back_squat: 315, deadlift: "405" }, goal: "  Get strong  " });
  assertEquals(problems, []);
  assertEquals([row!.age, row!.height, row!.bodyweight, row!.days_per_week, row!.session_length_minutes], [34, 70, 185, 5, 60]);
  assertEquals(row!.lifts, { back_squat: 315, deadlift: 405 });
  assertEquals(row!.goal, "Get strong");
});

Deno.test("the values found stored in real profiles are refused, each with its field named, and nothing is corrected", () => {
  assertEquals(fields({ ...ok, days_per_week: 12 }), ["days_per_week"]);
  assertEquals(fields({ ...ok, days_per_week: 1 }), ["days_per_week"]);
  assertEquals(fields({ ...ok, session_length_minutes: 180 }), ["session_length_minutes"]);
  assertEquals(fields({ ...ok, session_length_minutes: 65 }), ["session_length_minutes"]);
  for (const h of [5, 6, 170, 350, 6375]) assertEquals(fields({ ...ok, height: h }), ["height"]);
  for (const bw of [2, 4]) assertEquals(fields({ ...ok, bodyweight: bw }), ["bodyweight"]);
  assertEquals(fields({ ...ok, age: 12 }), ["age"]);
  assertEquals(fields({ ...ok, age: 101 }), ["age"]);
  assertEquals(fields({ ...ok, gender: "other" }), ["gender"]);
  assertEquals(fields({ ...ok, units: "stone" }), ["units"]);
  assertEquals(fields({ ...ok, lifts: { back_squat: 3000 } }), ["lifts"]);
  assertEquals(checkProfileForm({ ...ok, height: 6 }).row, null);
  assert(checkProfileForm({ ...ok, height: 6 }).problems[0].message.includes("48 to 90 inches"));
});

Deno.test("height and bodyweight are held to the range of the profile's own units", () => {
  assertEquals(fields({ ...ok, units: "kg", height: 180, bodyweight: 84 }), []);
  assertEquals(fields({ ...ok, units: "kg", height: 70, bodyweight: 84 }), ["height"]);
  assertEquals(fields({ ...ok, units: "kg", height: 180, bodyweight: 400 }), ["bodyweight"]);
  assertEquals(fields({ ...ok, units: "kg", height: 180, bodyweight: 84, lifts: { deadlift: 701 } }), ["lifts"]);
});

Deno.test("blank is allowed: nothing is assumed for a box left empty", () => {
  const { problems, row } = checkProfileForm({ units: "kg", age: "", height: null, bodyweight: "", gender: "", days_per_week: "" });
  assertEquals(problems, []);
  assertEquals([row!.age, row!.height, row!.bodyweight, row!.gender, row!.days_per_week], [null, null, null, null, null]);
});

Deno.test("the defaults the member sees are their answer: skills none, the slider on 60, a box ticked unless unticked", () => {
  const { row } = checkProfileForm({ ...ok, session_length_minutes: "", skills: { hspu: "advanced" }, equipment: { rower: false } });
  assertEquals(row!.session_length_minutes, 60);
  assertEquals(Object.keys(row!.skills).length, ALL_SKILL_KEYS.length);
  assertEquals([row!.skills.hspu, row!.skills.pistols], ["advanced", "none"]);
  assertEquals(Object.keys(row!.equipment).length, ALL_EQUIPMENT_KEYS.length);
  assertEquals([row!.equipment.rower, row!.equipment.bands, row!.equipment.blocks], [false, true, true]);
  // An untouched checklist stays empty: the review is still to do.
  assertEquals(checkProfileForm({ ...ok, equipment: {} }).row!.equipment, {});
});

Deno.test("an empty injury box is stored empty, not as the word None, and is not needed to finish step 3", () => {
  assertEquals(checkProfileForm({ ...ok, injuries_constraints: "   " }).row!.injuries_constraints, null);
  assertEquals(checkProfileForm({ ...ok, injuries_constraints: " bad left knee " }).row!.injuries_constraints, "bad left knee");
  const t3 = getTierStatus({ days_per_week: 5, goal: "Get strong", equipment: { rower: true }, injuries_constraints: null }).tier3;
  assertEquals([t3.complete, t3.missing], [true, []]);
  // The browser's copy of the rule says the same.
  assert(!repoFile("src/utils/tier-status.ts")!.includes("t3Missing.push('injuries_constraints')"));
  // "None" on file and an empty box are the same answer: no re-plan for it.
  const built = { days_per_week: 5, goal: "g", session_length_minutes: 60, injuries: "None", equipment_lacking: [] };
  assertEquals(profileDrift(built, { ...built, injuries: null }), []);
  assertEquals(profileDrift(built, { ...built, injuries: "bad knee" }).length, 1);
});

Deno.test("a time is read as minutes:seconds or refused; a count box left at zero is blank", () => {
  assertEquals([readTime("7:10"), readTime("710"), readTime("07:05"), readTime("7"), readTime("?"), readTime("3.45")], ["7:10", "7:10", "7:05", null, null, null]);
  const { row } = checkProfileForm({ ...ok, conditioning: { "2k_row": "0730", "1min_bike_cals": 0, "10min_bike_cals": "150", "5k_run": "" } });
  assertEquals(row!.conditioning, { "2k_row": "7:30", "10min_bike_cals": 150 });
  assertEquals(fields({ ...ok, conditioning: { "5k_run": "30" } }), ["conditioning"]);
});

Deno.test("switching units converts the numbers on screen with the one exact factor, and saves nothing", () => {
  assertEquals(KG_PER_LB, 0.45359237);
  const toKg = convertUnits({ lifts: { back_squat: 315, press: 0 }, bodyweight: "185", height: 70 }, "lbs", "kg");
  assertEquals(toKg, { units: "kg", lifts: { back_squat: 143, press: 0 }, bodyweight: 84, height: 178 });
  const toLb = convertUnits({ lifts: { back_squat: 140 }, bodyweight: 84, height: 178 }, "kg", "lbs");
  assertEquals(toLb, { units: "lbs", lifts: { back_squat: 309 }, bodyweight: 185, height: 70 });
  // The same unit changes nothing; an empty box stays empty.
  assertEquals(convertUnits({ lifts: { back_squat: 315 }, bodyweight: "", height: null }, "lbs", "lbs").lifts, { back_squat: 315 });
  assertEquals(convertUnits({ lifts: {}, bodyweight: "", height: null }, "lbs", "kg").bodyweight, "");
});

Deno.test("there are two goals, kept apart: nothing copies one into the other, and every reader is given both in the same words", () => {
  const lines = goalLines({ goal: "Get strong", engine_goal: null });
  assertEquals(lines, ['Goal (whole, their words): "Get strong"', "Engine goal (whole, their words): none saved"]);
  // The page no longer writes the profile row or copies the goal; the card and the Engine screens neither.
  const page = repoFile("src/pages/AthletePage.tsx")!;
  assert(!page.includes("engine_goal"));
  assert(!page.includes(".upsert(payload"));
  assert(page.includes("supabase.functions.invoke('profile-save', { body: { action: 'save', form } })"));
  assert(!repoFile("supabase/functions/_shared/profile-update.ts")!.includes("update.engine_goal"));
  assert(!repoFile("src/lib/engineService.ts")!.includes("goal: t"));
  // The sequencer is handed the same two lines.
  assert(repoFile("supabase/functions/_shared/run-resequence.ts")!.includes("...goalLines(prof ?? {})"));
  // Nothing in the row a checked form becomes names the Engine goal.
  assert(!("engine_goal" in checkProfileForm(ok).row!));
});

Deno.test("lift levels are gone: nothing works them out and nothing saves them", () => {
  assertEquals(repoFile("src/utils/classify-athlete.ts"), null);
  assertEquals(repoFile("supabase/functions/_shared/classify-athlete.ts"), null);
  assert(!repoFile("src/pages/AthletePage.tsx")!.includes("classifyAthlete"));
  assert(!JSON.stringify(checkProfileForm(ok).row).includes("_level"));
});

Deno.test("the signup answers are stored as typed; no AI rewrites them", () => {
  assertEquals(cleanAnswers({ anything_else: "  I love chippers  ", history: "   ", n: 4 }), { anything_else: "I love chippers" });
  const page = repoFile("src/pages/AthletePage.tsx")!;
  assert(!page.includes("process-coaching-intake"));
  assert(!page.includes("coaching_intake: null"));
});

Deno.test("what a save changes is worked out from what was stored before, and said only to a member with a program", () => {
  const { row } = checkProfileForm({ ...ok, goal: "Get strong", equipment: { rower: true } });
  const before = { days_per_week: 5, session_length_minutes: 60, goal: "Get strong", injuries_constraints: "None", equipment: {} };
  // "None" on file and an empty box: no change. A never-reviewed checklist saved all ticked: no change.
  assertEquals(Object.values(changedBySave(before, row!)).some(Boolean), false);
  const change = changedBySave({ ...before, days_per_week: 4 }, row!);
  assertEquals(change.days, true);
  const facts = { hasProgramming: true, hasEngine: true, engineProgramChosen: true, engineSequencing: true };
  assertEquals(saveEffect(change, { ...facts, program: null }), { schedule: [], equipment: [], coach: [] });
  const said = saveEffect(change, { ...facts, program: { weekly: true, outlineWeeksLeft: 2 } });
  assert(said.schedule.length > 0 && said.coach.length === 0 && said.equipment.length === 0);
});

Deno.test("the coach's card is held to the same limits as the page", () => {
  assertEquals(numbersOutsideLimits(numbersOf({ lifts: { back_squat: 425 }, bodyweight: 190 }), "lbs"), []);
  assertEquals(numbersOutsideLimits(numbersOf({ lifts: { back_squat: 1600 } }), "lbs").length, 1);
  assertEquals(numbersOutsideLimits(numbersOf({ bodyweight: 4 }), "lbs").length, 1);
  assertEquals(numbersOutsideLimits(numbersOf({ bodyweight: 84 }), "kg"), []);
});
