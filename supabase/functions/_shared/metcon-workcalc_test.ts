/**
 * A logged metcon's power: what is sent to the service, what is kept, and
 * the reason stored when there is none (stage 4d-2).
 * Run: deno test --no-check --no-lock --allow-env --allow-read supabase/functions/_shared/metcon-workcalc_test.ts
 */
import { assertEquals } from "jsr:@std/assert";
import { type MetconBlockInput, metconPowerOutcome, powerMovements, toKg } from "./metcon-workcalc.ts";
import type { WorkCalcResult } from "./work-calc.ts";
import { repoFile } from "./lock-files.ts";

const ATHLETE = { bodyweight: 200, units: "lbs", gender: "male" };
const block = (p: Partial<MetconBlockInput> = {}): MetconBlockInput => ({
  block_scheme: "3 rounds for time", block_text: "3 RFT: 15 cal row, 10 thrusters", score: "5:00", capped: false, capped_reps: null, time_cap_seconds: null,
  movements: powerMovements([
    { movement: "Row", calories: 15 },
    { movement: "Thruster", reps: 10, weight: 43, weight_unit: "kg" },
  ]),
  ...p,
});
const forTime = () => Promise.resolve({
  workout_type: "for_time" as const,
  movements: [{ index: 0, volume_by_round: [15, 15, 15] }, { index: 1, volume_by_round: [10, 10, 10] }],
  decomposed_result: { time_seconds: 300 },
});
const reply = (p: Partial<WorkCalcResult> = {}): WorkCalcResult => ({
  total_joules: 60000, watts: null, w_per_kg: null, body_mass_kg_used: 90.718474, body_mass_was_default: false, unit: "per_workout",
  compute_status: "computed", fully_modeled: true, fully_computed: true, ...p,
});

Deno.test("a calorie line goes to the service as calories, whichever way it was saved", () => {
  assertEquals(powerMovements([
    { movement: " Row ", calories: 15, reps: null, distance_unit: null },
    { movement: "Bike", reps: 12, distance_unit: "cal" }, // the older page
    { movement: "Run", distance: 400, distance_unit: "m" },
    { movement: "Thruster", reps: 21, weight: 95, weight_unit: "lbs" },
    { movement: "  " },
  ]), [
    { movement: "Row", reps: null, weight: null, weight_unit: null, distance: null, distance_unit: null, calories: 15 },
    { movement: "Bike", reps: null, weight: null, weight_unit: null, distance: null, distance_unit: null, calories: 12 },
    { movement: "Run", reps: null, weight: null, weight_unit: null, distance: 400, distance_unit: "m", calories: null },
    { movement: "Thruster", reps: 21, weight: 95, weight_unit: "lbs", distance: null, distance_unit: null, calories: null },
  ]);
});

Deno.test("power: calories and kilos reach the service; work time and the default-bodyweight flag are kept", async () => {
  let sent: unknown = null;
  let params: unknown = null;
  const out = await metconPowerOutcome(block(), ATHLETE, "k", {
    resolve: forTime,
    work: (w, p) => { sent = w; params = p; return Promise.resolve(reply({ body_mass_was_default: true })); },
  });
  assertEquals(sent, { movements: [
    { movement_name: "Row", calories: 45 },
    { movement_name: "Thruster", load_lbs_men: 43 / 0.45359237, reps_total: 30 },
  ] });
  assertEquals(params, { gender: "men", body_mass_kg: 200 * 0.45359237, time_seconds: 300 });
  assertEquals(out, { ok: true, power: { joules: 60000, avg_power_watts: 200, avg_w_per_kg: 2.2, body_mass_kg: 90.718474, work_seconds: 300, body_mass_was_default: true } });
});

Deno.test("no power: the reason is given, with the movements of the metcon", async () => {
  const none = () => { throw new Error("not called"); };
  const names = ["Row", "Thruster"];
  assertEquals(await metconPowerOutcome(block(), { ...ATHLETE, gender: null }, "k", { resolve: none, work: none }), { ok: false, reason: "no_gender", detail: { movements: names } });
  assertEquals(await metconPowerOutcome(block({ capped: true }), ATHLETE, "k", { resolve: none, work: none }), { ok: false, reason: "capped", detail: { movements: names } });
  assertEquals((await metconPowerOutcome(block(), ATHLETE, "k", { resolve: () => Promise.resolve(null), work: none })).ok === false, true);
  const other = await metconPowerOutcome(block(), ATHLETE, "k", { resolve: async () => ({ ...(await forTime()), workout_type: "other" as const }), work: none });
  assertEquals(other, { ok: false, reason: "format_not_covered", detail: { movements: names } });
  const silent = await metconPowerOutcome(block(), ATHLETE, "k", { resolve: forTime, work: () => Promise.resolve(null) });
  assertEquals(silent, { ok: false, reason: "service_no_answer", detail: { movements: names } });
  // The service could not compute every movement: its reply is kept.
  const partial = await metconPowerOutcome(block(), ATHLETE, "k", {
    resolve: forTime,
    work: () => Promise.resolve(reply({ fully_computed: false, reply: { fully_computed: false, unmodeled: ["Row"] } })),
  });
  assertEquals(partial, { ok: false, reason: "movement_not_computed", detail: { movements: names, reply: { fully_computed: false, unmodeled: ["Row"] } } });
});

Deno.test("a bodyweight's unit is what the profile says: with neither, nothing is assumed", () => {
  assertEquals(toKg(200, "lbs"), 200 * 0.45359237);
  assertEquals(toKg(90, "kg"), 90);
  assertEquals(toKg(90, null), null);
  assertEquals(toKg(0, "kg"), null);
});

Deno.test("the save stores the reason, the work time and the flag, and files a result under the length its written block states", () => {
  const save = repoFile("supabase/functions/save-workout-block/index.ts");
  for (const kept of ["power_skip_reason: outcome.reason", "work_seconds: Math.round(power.work_seconds)", "body_mass_was_default: power.body_mass_was_default", "movements: powerMovements(blockEntries)", "writtenDomain(written?.block_intent) ??"]) {
    assertEquals(save.includes(kept), true, kept);
  }
});
