// deno test supabase/functions/_shared/log-form_test.ts --no-check --allow-read --allow-env
//
// The logging form and the sets a tap saves are worked out here, on the
// server, and nowhere on the page (owner, 2026-12-16).
import { assert, assertEquals } from "jsr:@std/assert";
import { repoFile } from "./lock-files.ts";
import {
  blockForm, entriesFromTaps, type FormBlock, type FormMovement, type FormSavedEntry, loggedMovementIds, plannedSets, schemeRoundsFor,
} from "./log-form.ts";

const mv = (id: string, o: Partial<FormMovement> = {}): FormMovement => ({
  id, block_id: "b", movement: id, sort_order: 0, sets: null, reps: null, rep_scheme: null, weight: null,
  weight_unit: null, time_seconds: null, distance: null, distance_unit: null, calories: null, ...o,
});
const blk = (type: string, movements: FormMovement[], scheme: FormBlock["scheme_format"] = null): FormBlock =>
  ({ id: "b", sort_order: 2, block_type: type, scheme_format: scheme, movements });
const set = (movement: string, o: Partial<FormSavedEntry> = {}): FormSavedEntry => ({
  movement, set_number: 1, reps: null, hold_seconds: null, distance: null, weight: null, rpe: null, calories: null,
  faults_observed: null, completed: true, ...o,
});
const rows = (f: ReturnType<typeof blockForm>) => { assert(f?.type === "rows"); return f; };
const metcon = (f: ReturnType<typeof blockForm>) => { assert(f?.type === "metcon"); return f; };

Deno.test("set rows: one per set, counted as the work is written", () => {
  assertEquals(plannedSets(mv("a", { sets: 4, reps: 3 })), { kind: "reps", count: 4, prefill: [3, 3, 3, 3], unitLabel: "reps" });
  // A ladder is one row per rung; a one-number scheme is uniform reps, not one set.
  assertEquals(plannedSets(mv("a", { rep_scheme: [5, 3, 1] })).prefill, [5, 3, 1]);
  assertEquals(plannedSets(mv("a", { sets: 4, rep_scheme: [3] })).prefill, [3, 3, 3, 3]);
  assertEquals(plannedSets(mv("a", { sets: 3, time_seconds: 30 })), { kind: "seconds", count: 3, prefill: [30, 30, 30], unitLabel: "sec" });
  assertEquals(plannedSets(mv("a", { sets: 2, distance: 50, distance_unit: "m" })), { kind: "distance", count: 2, prefill: [50, 50], unitLabel: "m" });
  // Sets only: rows with nothing written to copy.
  assertEquals(plannedSets(mv("a", { sets: 3 })).prefill, [null, null, null]);
  // The block's rounds fill in only where the movement states no sets.
  assertEquals(plannedSets(mv("a", { reps: 3 }), 5).count, 5);
  assertEquals(plannedSets(mv("a", { sets: 2, reps: 3 }), 5).count, 2);
  assertEquals(schemeRoundsFor({ format: "rounds_ntf", rounds: 4 }, 2, 0), 4);
  assertEquals(schemeRoundsFor({ format: "emom", minutes: 10, stations: [[0], [1]] }, 2, 1), 5);
  assertEquals(schemeRoundsFor({ format: "emom", minutes: 8 }, 1, 0), 8);
  assertEquals(schemeRoundsFor({ format: "emom", minutes: 8 }, 2, 0), null);
  assertEquals(schemeRoundsFor({ format: "amrap", minutes: 8 }, 1, 0), null);
});

Deno.test("an Rx tap saves the written sets, with the written weight where one is written", () => {
  const block = blk("strength", [mv("Back Squat", { sets: 3, reps: 5, weight: 225, weight_unit: "lbs" })]);
  const sets = entriesFromTaps({ block, sent: [{ movement_id: "Back Squat", claim: "rx", rpe: 8, faults: ["Knees caved"] }], units: "kg" });
  assertEquals(sets.length, 3);
  for (const [i, s] of sets.entries()) {
    assertEquals([s.movement, s.program_movement_id, s.claim, s.set_number, s.reps, s.weight, s.weight_unit, s.rpe, s.completed, s.prescribed_reps, s.prescribed_weight],
      ["Back Squat", "Back Squat", "rx", i + 1, 5, 225, "lbs", 8, true, 5, 225]);
    assertEquals(s.faults_observed, ["Knees caved"]);
  }
  // Typed rows sent with an Rx tap are not read: Rx is the written set.
  const ignored = entriesFromTaps({ block, sent: [{ movement_id: "Back Squat", claim: "rx", rows: [{ weight: "999", value: "1" }] }], units: "lbs" });
  assertEquals([ignored[0].weight, ignored[0].reps], [225, 5]);
  // No weight written (a percentage alone): none is saved. The unit is the member's.
  const noWeight = entriesFromTaps({ block: blk("strength", [mv("a", { sets: 1, reps: 5 })]), sent: [{ movement_id: "a", claim: "rx" }], units: "kg" });
  assertEquals([noWeight[0].weight, noWeight[0].weight_unit], [null, "kg"]);
  // No amount written: the sets are saved with no reps, and reopen as Rx.
  const bare = blk("accessory", [mv("a", { sets: 3 })]);
  const bareSets = entriesFromTaps({ block: bare, sent: [{ movement_id: "a", claim: "rx" }], units: "lbs" });
  assertEquals(bareSets.map((s) => s.reps), [null, null, null]);
  assertEquals(rows(blockForm(bare, { rx: true, entries: bareSets }, "lbs")).tasks[0].claim, "rx");
});

Deno.test("Modify saves what was typed; a skipped set is saved as not done; a movement not tapped is not logged", () => {
  const block = blk("accessory", [mv("Curl", { sets: 3, reps: 10, weight: 30 }), mv("Dip", { sets: 2, reps: 8 })]);
  const sets = entriesFromTaps({
    block, units: "lbs",
    sent: [
      { movement_id: "Curl", claim: "mod", rows: [{ weight: "35", value: "8" }, { weight: "35 lb", value: "7.9" }, { weight: "", value: "", skipped: true }] },
      { movement_id: "Dip", claim: null, rpe: 9 },
    ],
  });
  assertEquals(sets.map((s) => s.movement), ["Curl", "Curl", "Curl"]);
  assertEquals(sets.map((s) => [s.weight, s.reps, s.completed, s.skip_reason, s.claim]), [
    [35, 8, true, null, "mod"], [35, 7, true, null, "mod"], [null, null, false, "skipped", "mod"],
  ]);
  // What is written stays on each set, whatever was done.
  assertEquals(sets.map((s) => [s.prescribed_reps, s.prescribed_weight]), [[10, 30], [10, 30], [10, 30]]);
  // An id the block does not have saves nothing.
  assertEquals(entriesFromTaps({ block, units: "lbs", sent: [{ movement_id: "nope", claim: "rx" }] }), []);
  // An effort outside 1 to 10 is not saved.
  assertEquals(entriesFromTaps({ block, units: "lbs", sent: [{ movement_id: "Dip", claim: "rx", rpe: 14 }] })[0].rpe, null);
});

Deno.test("a skills block never saves a weight; holds are seconds, carries are distance", () => {
  const block = blk("skills", [mv("Handstand Hold", { sets: 2, time_seconds: 30, weight: 20 }), mv("Sled", { sets: 1, distance: 40, distance_unit: "m" })]);
  const sets = entriesFromTaps({ block, units: "lbs", sent: [{ movement_id: "Handstand Hold", claim: "rx" }, { movement_id: "Sled", claim: "mod", rows: [{ value: "37.5" }] }] });
  assertEquals(sets.map((s) => [s.movement, s.hold_seconds, s.distance, s.distance_unit, s.weight, s.reps]), [
    ["Handstand Hold", 30, null, null, null, null], ["Handstand Hold", 30, null, null, null, null], ["Sled", null, 37.5, "m", null, null],
  ]);
  assertEquals(rows(blockForm(block, null, "lbs")).show_weight, false);
});

Deno.test("the form of a block nobody has logged: the written sets, nothing tapped", () => {
  const strength = rows(blockForm(blk("strength", [mv("Clean", { sets: 2, reps: 3, weight: 60, weight_unit: "kg" }), mv("Jerk", { sets: 2, reps: 1 })]), null, "lbs"));
  // A strength block is one thing to tap; skills and accessory are one per movement.
  assertEquals(strength.tasks.length, 1);
  assertEquals(strength.tasks[0], {
    claim: null, rpe: null,
    movements: [
      { id: "Clean", unit_label: "reps", weight_unit: "kg", rows: [{ weight: "60", value: "3", skipped: false }, { weight: "60", value: "3", skipped: false }], faults: [] },
      { id: "Jerk", unit_label: "reps", weight_unit: "lbs", rows: [{ weight: "", value: "1", skipped: false }, { weight: "", value: "1", skipped: false }], faults: [] },
    ],
  });
  assertEquals(rows(blockForm(blk("accessory", [mv("a", { reps: 5 }), mv("b", { reps: 5 })]), null, "lbs")).tasks.length, 2);
  // Cardio and blocks that are not logged have no form.
  for (const type of ["cardio", "warm-up", "cool-down", "other"]) assertEquals(blockForm(blk(type, [mv("a")]), null, "lbs"), null);
});

Deno.test("reopening: the stored tap is the answer; a set saved before taps were stored is read against the plan", () => {
  const block = blk("accessory", [mv("Curl", { sets: 2, reps: 10, weight: 30 })]);
  const reopen = (entries: FormSavedEntry[]) => rows(blockForm(block, { rx: false, entries }, "lbs")).tasks[0];
  // Stored taps. A Modify that happens to equal the plan is still Modify.
  assertEquals(reopen([set("Curl", { reps: 10, weight: 30, claim: "mod", program_movement_id: "Curl" }), set("Curl", { set_number: 2, reps: 10, weight: 30, claim: "mod", program_movement_id: "Curl" })]).claim, "mod");
  // An Rx whose set was later edited in the Training Log (its tap is Modify by then).
  assertEquals(reopen([set("Curl", { reps: 10, weight: 30, claim: "rx" }), set("Curl", { set_number: 2, reps: 6, weight: 30, claim: "mod" })]).claim, "mod");
  assertEquals(reopen([set("Curl", { reps: 10, weight: 30, claim: "rx" }), set("Curl", { set_number: 2, reps: 10, weight: 30, claim: "rx" })]).claim, "rx");
  // Older sets, no tap stored: equal to the plan is Rx, anything else Modify.
  assertEquals(reopen([set("Curl", { reps: 10, weight: 30 }), set("Curl", { set_number: 2, reps: 10, weight: 30 })]).claim, "rx");
  assertEquals(reopen([set("Curl", { reps: 10, weight: 30 }), set("Curl", { set_number: 2, reps: 9, weight: 30 })]).claim, "mod");
  assertEquals(reopen([set("Curl", { reps: 10, weight: 30 }), set("Curl", { set_number: 2, completed: false })]).claim, "mod");
  // What was saved is what the rows hold; effort and fault notes come back.
  const t = reopen([set("Curl", { set_number: 2, reps: 9, weight: 35, rpe: 8, faults_observed: ["Swinging"] }), set("Curl", { reps: 10, weight: 30, rpe: 8 })]);
  assertEquals(t.movements[0].rows, [{ weight: "30", value: "10", skipped: false }, { weight: "35", value: "9", skipped: false }]);
  assertEquals([t.rpe, t.movements[0].faults], [8, ["Swinging"]]);
  // Nothing saved for the movement: nothing tapped.
  assertEquals(reopen([set("Something else", { reps: 5 })]).claim, null);
});

Deno.test("a saved set belongs to its written movement by id, and by name only when it has none", () => {
  // Two written movements of the same name: each set goes to its own.
  const twins = blk("accessory", [mv("m1", { movement: "Row", sets: 1, reps: 10 }), mv("m2", { movement: "Row", sets: 1, reps: 20 })]);
  const saved = { rx: false, entries: [set("Row", { reps: 20, claim: "rx", program_movement_id: "m2" })] };
  assertEquals(loggedMovementIds(twins, saved), ["m2"]);
  assertEquals(rows(blockForm(twins, saved, "lbs")).tasks.map((t) => t.claim), [null, "rx"]);
  // The movement was renamed since: the set is still its own.
  const renamed = blk("accessory", [mv("m2", { movement: "Ring Row", sets: 1, reps: 20 })]);
  assertEquals(loggedMovementIds(renamed, saved), ["m2"]);
  // Older sets carry no id, and a coach edit gives movements new ids: by name.
  assertEquals(loggedMovementIds(twins, { rx: false, entries: [set("Row", { reps: 10 })] }), ["m1", "m2"]);
  assertEquals(loggedMovementIds(blk("accessory", [mv("new", { movement: "Row", reps: 10 })]), saved), ["new"]);
  assertEquals(loggedMovementIds(twins, null), []);
});

Deno.test("a metcon has one tap for the block; its sets are the written numbers, or the typed ones for Modify", () => {
  const block = blk("metcon", [mv("Row", { calories: 15 }), mv("Thruster", { reps: 21, weight: 95 }), mv("Run", { distance: 400, distance_unit: "m" })]);
  const sent = [{ movement_id: "Row", value: "12" }, { movement_id: "Thruster", weight: "65", value: "15", faults: ["Elbows dropped"] }, { movement_id: "Run", value: "200" }];
  const pick = (claim: string | null) => entriesFromTaps({ block, sent, claim, units: "lbs" })
    .map((s) => [s.movement, s.claim, s.reps, s.calories, s.weight, s.distance, s.distance_unit]);
  const writtenSets = (claim: string | null) => [["Row", claim, null, 15, null, null, null], ["Thruster", claim, 21, null, 95, null, null], ["Run", claim, null, null, null, 400, "m"]];
  // Rx and no tap save what is written, whatever sits in the typed boxes.
  assertEquals(pick("rx"), writtenSets("rx"));
  assertEquals(pick(null), writtenSets(null));
  assertEquals(pick("mod"), [["Row", "mod", null, 12, null, null, null], ["Thruster", "mod", 15, null, 65, null, null], ["Run", "mod", null, null, null, 200, "m"]]);
  // Fault notes are saved with any tap.
  assertEquals(entriesFromTaps({ block, sent, claim: null, units: "lbs" })[1].faults_observed, ["Elbows dropped"]);

  // The form: nothing tapped, the written numbers.
  const fresh = metcon(blockForm(block, null, "kg"));
  assertEquals(fresh.claim, null);
  assertEquals(fresh.movements, [
    { id: "Row", unit: "cal", has_weight: false, weight_unit: "kg", weight: "", value: "15", faults: [] },
    { id: "Thruster", unit: "reps", has_weight: true, weight_unit: "kg", weight: "95", value: "21", faults: [] },
    { id: "Run", unit: "m", has_weight: false, weight_unit: "kg", weight: "", value: "400", faults: [] },
  ]);
  // Reopened: the block's Rx flag, then the stored tap.
  const stored = (claim: string | null) => entriesFromTaps({ block, sent, claim, units: "lbs" });
  assertEquals(metcon(blockForm(block, { rx: true, entries: stored("rx") }, "lbs")).claim, "rx");
  const mod = metcon(blockForm(block, { rx: false, entries: stored("mod") }, "lbs"));
  assertEquals([mod.claim, mod.movements[1].weight, mod.movements[1].value, mod.movements[1].faults], ["mod", "65", "15", ["Elbows dropped"]]);
  // Saved with a result and no tap: it reopens with no tap, not as Modify.
  assertEquals(metcon(blockForm(block, { rx: false, entries: stored(null) }, "lbs")).claim, null);
  // An older save (no tap stored) with sets and no Rx reads as Modify, as the page read it.
  assertEquals(metcon(blockForm(block, { rx: false, entries: [set("Thruster", { reps: 21, weight: 95 })] }, "lbs")).claim, "mod");
  assertEquals(metcon(blockForm(block, { rx: false, entries: [] }, "lbs")).claim, null);
});

Deno.test("a cardio block has no tap: its written movements are saved with the block's effort", () => {
  const sets = entriesFromTaps({ block: blk("cardio", [mv("Row", { distance: 2000, distance_unit: "m" })]), sent: [], rpe: 6, units: "lbs" });
  assertEquals(sets.map((s) => [s.movement, s.distance, s.distance_unit, s.rpe, s.claim, s.program_movement_id]), [["Row", 2000, "m", 6, null, "Row"]]);
  assertEquals(entriesFromTaps({ block: blk("warm-up", [mv("Row")]), sent: [], units: "lbs" }), []);
});

Deno.test("the page builds no sets and compares nothing with the plan: the server does", () => {
  const logger = repoFile("src/components/blockLog.tsx") ?? "";
  const card = repoFile("src/pages/ProgramDetailPage.tsx") ?? "";
  const page = repoFile("src/pages/DayPage.tsx") ?? "";
  assert(logger && card && page, "the three files are read");
  for (const gone of ["plannedSets", "schemeRoundsFor", "hydrateFromSnapshot", "loggedMovementNames", "emptyEntry", "matchesPlan", "prescribed_reps", "prescribed_weight", "set_number", "entries:", "LogEntry", "e.movement ===", "rx: claim"]) {
    assert(!logger.includes(gone), `blockLog.tsx still has ${gone}`);
  }
  assert(logger.includes("controller.form(") && logger.includes("movement_id: m.id"), "the logger draws the server's form and sends taps by movement id");
  assert(!card.includes("loggedMovementNames") && card.includes("logging?.ticks("), "the card's ticks are the server's");
  assert(page.includes("forms") && page.includes("ticks"), "the day page keeps the server's forms and ticks");
  const save = repoFile("supabase/functions/save-workout-block/index.ts") ?? "";
  const read = repoFile("supabase/functions/day-log/index.ts") ?? "";
  assert(save.includes("entriesFromTaps(") && save.includes("BLOCK_CHANGED") && save.includes("program_movement_id"), "the save builds the sets and stores the tap and the movement");
  assert(read.includes("pullWrittenMovements") && read.includes("dayLogState("), "the read returns the forms");
  // The sets are built before anything is written.
  const built = save.indexOf("entriesFromTaps(");
  assert(built > 0 && built < save.indexOf("// Create a new in-progress log") && built < save.indexOf(".delete()"), "the sets are built before the first write");
});
