/**
 * A logged metcon's power: what is sent to the service, what is kept, and
 * the reason stored when there is none (stage 4d-2).
 * Run: deno test --no-check --no-lock --allow-env --allow-read supabase/functions/_shared/metcon-workcalc_test.ts
 */
import { assertEquals } from "jsr:@std/assert";
import { finishSeconds, type MetconBlockInput, metconPowerOutcome, powerMovements, roundsScore, shapeFromFormat, toKg } from "./metcon-workcalc.ts";
import type { WorkCalcResult } from "./work-calc.ts";
import { repoFile } from "./lock-files.ts";

const ATHLETE = { bodyweight: 200, units: "lbs", gender: "male" };
/** 3 rounds for time of 15 cal row and 10 thrusters, logged from its written block. */
const block = (p: Partial<MetconBlockInput> = {}): MetconBlockInput => ({
  block_scheme: "3 rounds for time", block_text: "3 RFT: 15 cal row, 10 thrusters", score: "5:00", capped: false, capped_reps: null, time_cap_seconds: null,
  movements: powerMovements([
    { movement: "Row", calories: 15 },
    { movement: "Thruster", reps: 10, weight: 43, weight_unit: "kg" },
  ]),
  scheme_format: { format: "rft", rounds: 3 },
  written: [{ calories: 15 }, { reps: 10 }],
  ...p,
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

Deno.test("power: calories and kilos reach the service with the member's own bodyweight; work time is kept", async () => {
  let sent: unknown = null;
  let params: unknown = null;
  const out = await metconPowerOutcome(block(), ATHLETE, {
    work: (w, p) => { sent = w; params = p; return Promise.resolve(reply()); },
  });
  assertEquals(sent, { movements: [
    { movement_name: "Row", calories: 45 },
    { movement_name: "Thruster", load_lbs_men: 43 / 0.45359237, reps_total: 30 },
  ] });
  assertEquals(params, { gender: "men", body_mass_kg: 200 * 0.45359237, time_seconds: 300 });
  assertEquals(out, { ok: true, power: { joules: 60000, avg_power_watts: 200, avg_w_per_kg: 2.2, body_mass_kg: 90.718474, work_seconds: 300, body_mass_was_default: false } });
});

Deno.test("no power: the reason is given, with the movements of the metcon", async () => {
  const none = () => { throw new Error("not called"); };
  const names = ["Row", "Thruster"];
  assertEquals(await metconPowerOutcome(block(), { ...ATHLETE, gender: null }, { work: none }), { ok: false, reason: "no_gender", detail: { movements: names } });
  assertEquals(await metconPowerOutcome(block({ capped: true }), ATHLETE, { work: none }), { ok: false, reason: "capped", detail: { movements: names } });
  const silent = await metconPowerOutcome(block(), ATHLETE, { work: () => Promise.resolve(null) });
  assertEquals(silent, { ok: false, reason: "service_no_answer", detail: { movements: names } });
  // The service could not compute every movement: its reply is kept.
  const partial = await metconPowerOutcome(block(), ATHLETE, {
    work: () => Promise.resolve(reply({ fully_computed: false, reply: { fully_computed: false, unmodeled: ["Row"] } })),
  });
  assertEquals(partial, { ok: false, reason: "movement_not_computed", detail: { movements: names, reply: { fully_computed: false, unmodeled: ["Row"] } } });
});

Deno.test("no bodyweight on file: no power, and the service is not asked (owner, 2026-12-20)", async () => {
  const none = () => { throw new Error("not called"); };
  for (const athlete of [{ ...ATHLETE, bodyweight: null }, { ...ATHLETE, units: null }, { ...ATHLETE, bodyweight: 0 }]) {
    const out = await metconPowerOutcome(block(), athlete, { work: none });
    assertEquals(out.ok === false && out.reason, "no_bodyweight");
  }
  // The service says it used its default all the same: not stored.
  const out = await metconPowerOutcome(block(), ATHLETE, { work: () => Promise.resolve(reply({ body_mass_was_default: true })) });
  assertEquals(out.ok === false && out.reason, "no_bodyweight");
  // Nor when the service does not confirm the mass it used, or names another.
  for (const r of [reply({ body_mass_was_default: null, body_mass_kg_used: null }), reply({ body_mass_kg_used: 84 })]) {
    const o = await metconPowerOutcome(block(), ATHLETE, { work: () => Promise.resolve(r) });
    assertEquals(o.ok === false && o.reason, "service_no_answer");
  }
});

Deno.test("no saved format: no power, and nothing is read from the workout's text", async () => {
  const none = () => { throw new Error("not called"); };
  for (const b of [block({ scheme_format: null }), block({ written: null }), block({ scheme_format: undefined, written: undefined }), block({ written: [{ calories: 15 }] })]) {
    const out = await metconPowerOutcome(b, ATHLETE, { work: none });
    assertEquals(out.ok === false && out.reason, "no_saved_format");
  }
  const intervals = await metconPowerOutcome(block({ scheme_format: { format: "intervals" } }), ATHLETE, { work: none });
  assertEquals(intervals.ok === false && intervals.reason, "format_not_covered");
});

Deno.test("a result is read only when it says what it is", () => {
  assertEquals(finishSeconds("6:45"), 405);
  assertEquals(finishSeconds("1:02:10"), 3730);
  assertEquals(finishSeconds("405"), null);
  assertEquals(finishSeconds("6:75"), null);
  assertEquals(finishSeconds(null), null);
  assertEquals(roundsScore("8+12"), { rounds: 8, partial: 12 });
  assertEquals(roundsScore("8"), { rounds: 8, partial: 0 });
  assertEquals(roundsScore("8 rounds"), { rounds: 8, partial: 0 });
  assertEquals(roundsScore("6:45"), null);
});

const shape = (p: Partial<MetconBlockInput>) => {
  const s = shapeFromFormat(block(p));
  return s.ok ? s.resolution : s.reason;
};

Deno.test("the shape from the saved format: rounds for time, a ladder, one pass", () => {
  assertEquals(shape({}), { workout_type: "for_time", movements: [{ index: 0, volume_by_round: [15, 15, 15] }, { index: 1, volume_by_round: [10, 10, 10] }], decomposed_result: { time_seconds: 300 } });
  assertEquals(shape({ score: "300" }), "no_time");
  assertEquals(shape({ scheme_format: { format: "rft" } }), "format_not_covered");
  // 21-15-9: each movement carries the ladder.
  const ladder = {
    scheme_format: { format: "for_time", rounds_pattern: [21, 15, 9] },
    movements: powerMovements([{ movement: "Thruster", reps: 45, weight: 95, weight_unit: "lbs" }, { movement: "Pull-up", reps: 45 }]),
    written: [{ reps: 45, rep_scheme: [21, 15, 9] }, { reps: 45, rep_scheme: [21, 15, 9] }],
  };
  assertEquals(shape(ladder), { workout_type: "for_time", movements: [{ index: 0, volume_by_round: [21, 15, 9] }, { index: 1, volume_by_round: [21, 15, 9] }], decomposed_result: { time_seconds: 300 } });
  // A count the member changed on a scheme does not say where the change fell.
  assertEquals(shape({ ...ladder, movements: powerMovements([{ movement: "Thruster", reps: 40 }, { movement: "Pull-up", reps: 45 }]) }), "format_not_covered");
  // A fixed count beside a ladder: once, or every round? Not read.
  assertEquals(shape({ ...ladder, movements: powerMovements([{ movement: "Thruster", reps: 45 }, { movement: "Run", distance: 400, distance_unit: "m" }]), written: [{ reps: 45, rep_scheme: [21, 15, 9] }, { distance: 400 }] }), "format_not_covered");
  // One pass.
  assertEquals(shape({ scheme_format: { format: "for_time" } }), { workout_type: "for_time", movements: [{ index: 0, volume_by_round: [15] }, { index: 1, volume_by_round: [10] }], decomposed_result: { time_seconds: 300 } });
});

Deno.test("the shape from the saved format: an AMRAP and an EMOM run on the format's own minutes", () => {
  assertEquals(shape({ scheme_format: { format: "amrap", minutes: 12 }, score: "5+20" }), {
    workout_type: "amrap", movements: [{ index: 0, volume_by_round: [15] }, { index: 1, volume_by_round: [10] }], decomposed_result: { rounds: 5, partial_reps: 20 }, clock_seconds: 720,
  });
  assertEquals(shape({ scheme_format: { format: "amrap", minutes: 12 }, score: "5+25" }), "no_rounds");
  assertEquals(shape({ scheme_format: { format: "amrap", minutes: 12 }, score: "5:00" }), "no_rounds");
  assertEquals(shape({ scheme_format: { format: "amrap" }, score: "5" }), "no_time");
  assertEquals(shape({ scheme_format: { format: "emom", minutes: 10, stations: [[0], [1]] } }), {
    workout_type: "emom", movements: [{ index: 0, volume_by_round: Array(5).fill(15) }, { index: 1, volume_by_round: Array(5).fill(10) }], decomposed_result: {}, clock_seconds: 600,
  });
  assertEquals(shape({ scheme_format: { format: "emom", minutes: 9, stations: [[0], [1]] } }), "format_not_covered");
  assertEquals(shape({ scheme_format: { format: "emom", minutes: 10 } }), "format_not_covered");
  assertEquals(shape({ scheme_format: { format: "emom", minutes: 10, stations: [[0], [0]] } }), "format_not_covered");
});

Deno.test("the AMRAP's extra reps go to the movements in order, over the format's minutes", async () => {
  let sent: unknown = null;
  let params: { time_seconds?: number } = {};
  await metconPowerOutcome(block({ scheme_format: { format: "amrap", minutes: 12 }, score: "5+20" }), ATHLETE, {
    work: (w, p) => { sent = w; params = p as never; return Promise.resolve(reply()); },
  });
  assertEquals(sent, { movements: [
    { movement_name: "Row", calories: 90 },
    { movement_name: "Thruster", load_lbs_men: 43 / 0.45359237, reps_total: 55 },
  ] });
  assertEquals(params.time_seconds, 720);
});

Deno.test("the power step makes no AI call", () => {
  const src = repoFile("supabase/functions/_shared/metcon-workcalc.ts");
  for (const gone of ["api.anthropic.com", "ANTHROPIC_API_KEY", "MODELS", "apiKey"]) assertEquals(src.includes(gone), false, gone);
  for (const f of ["supabase/functions/save-workout-block/index.ts", "supabase/functions/log-workout/index.ts"]) {
    assertEquals(repoFile(f).includes("ANTHROPIC_API_KEY"), false, f);
  }
});

Deno.test("a bodyweight's unit is what the profile says: with neither, nothing is assumed", () => {
  assertEquals(toKg(200, "lbs"), 200 * 0.45359237);
  assertEquals(toKg(90, "kg"), 90);
  assertEquals(toKg(90, null), null);
  assertEquals(toKg(0, "kg"), null);
});

Deno.test("the save stores the reason, the work time and the flag, and files a result under the length its written block states", () => {
  const save = repoFile("supabase/functions/save-workout-block/index.ts");
  for (const kept of ["power_skip_reason: outcome.reason", "work_seconds: Math.round(power.work_seconds)", "body_mass_was_default: power.body_mass_was_default", "movements: powerMovements(blockEntries)", "scheme_format: fromWritten ? (fromWritten.scheme_format ?? null) : null", "written: fromWritten ? writtenRows : null", "writtenDomain(written?.block_intent) ??"]) {
    assertEquals(save.includes(kept), true, kept);
  }
});
