// The Workouts tab is worked out by the server (stage 6d-2).
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { libraryRows, workoutsAnswer, type WorkoutsCatalogRow } from "./competition-workouts.ts";
import type { Tier4AllResultsEntry } from "./fetch-tier4-bundle.ts";

interface Over { id: string; year?: number; stage?: string; ordinal?: number | null; bucket?: string; movements?: string[]; worldwide?: number | null; cohort?: number | null }
const competed = (o: Over): Tier4AllResultsEntry => ({
  competition_workout_id: o.id, year: o.year ?? 2024, stage: o.stage ?? "open", ordinal: o.ordinal ?? 1, workout_name: o.id, division: 1, scaled_tier: "rx",
  workout: { time_domain: { bucket: o.bucket ?? "short", seconds: null }, movements: (o.movements ?? ["row"]).map((name) => ({ name, family: `${name}-family`, equipment: [] })) },
  result: { valid: true, worldwide_percentile: o.worldwide === undefined ? 50 : o.worldwide, cohort_percentile: o.cohort === undefined ? 99 : o.cohort, workout_rank: 3, worldwide_n: 100, raw_score: 100, scoring_unit: "reps", raw_score_text: null },
} as unknown as Tier4AllResultsEntry);
const cat = (id: string, over: Partial<WorkoutsCatalogRow> = {}): WorkoutsCatalogRow => ({
  competition_workout_id: id, season: 2020, stage: "open", ordinal: null, workout_name: id, scaled_tier: "rx",
  movements: ["run"], time_domain: { bucket: "long", seconds: null },
  scoring: { scoring_unit: "time", scoring_direction: "lower_is_better", is_dual_scoring: false, time_cap_seconds: 600 }, ...over,
});
const log = (id: string, worldwide: number | null, over: Record<string, unknown> = {}) =>
  ({ competition_workout_id: id, worldwide_percentile: worldwide, worldwide_rank: 7, field_size: 900, avg_power_watts: 200, avg_w_per_kg: 2.5, performed_at: "2026-01-01", score_value: 305, score_type: "time", cohort_percentile: null, cohort_size: null, joules: 5000, ...over });

Deno.test("a season line is the count and the average worldwide percentile per level, never the age-division one", () => {
  const a = workoutsAnswer([
    competed({ id: "a", year: 2024, stage: "open", worldwide: 80, cohort: 10 }),
    competed({ id: "b", year: 2024, stage: "open", worldwide: 61, cohort: 10 }),
    competed({ id: "c", year: 2024, stage: "quarterfinals", worldwide: 40, cohort: 10 }),
    competed({ id: "d", year: 2019, stage: "games", worldwide: null, cohort: 95 }),
  ], [], null, null);
  assertEquals(a.seasons, [
    { year: 2024, summary: "Open 2 · 71 · QF 1 · 40" },
    // No worldwide percentile: counted, no average, and the age-division one is not used in its place.
    { year: 2019, summary: "Games 1" },
  ]);
  assertEquals([a.total, a.logged, a.library], [4, 0, null]);
});

Deno.test("a logged result takes its year, level, time length and movements from the workout list, not from what was stored", () => {
  const a = workoutsAnswer([], [log("x", 44, { time_domain: "mid" }), log("gone", 90)], [cat("x", { season: 2015, stage: "regional", movements: ["deadlift", "row"] })], null);
  assertEquals(a.entries.length, 1);
  const e = a.entries[0];
  assertEquals([e.year, e.stage, e.source, e.counted], [2015, "regional", "logged", true]);
  assertEquals(e.workout.time_domain, { bucket: "long", seconds: null });
  assertEquals(e.workout.movements.map((m) => m.name), ["deadlift", "row"]);
  assertEquals([e.result.worldwide_percentile, e.result.cohort_percentile, e.result.raw_score, e.result.workout_rank, e.result.worldwide_n], [44, null, 305, 7, 900]);
  assertEquals(a.seasons, [{ year: 2015, summary: "Regionals 1 · 44" }]);
  assertEquals([a.total, a.logged], [1, 1]);
});

Deno.test("every result is listed, and the figures use the official one, else the newest logged", () => {
  const a = workoutsAnswer([competed({ id: "a", year: 2020, worldwide: 30 })], [
    log("a", 99), log("b", 10, { performed_at: "2025-01-01" }), log("b", 20, { performed_at: "2026-06-01" }),
  ], [cat("a"), cat("b")], null);
  assertEquals(a.entries.map((e) => [e.competition_workout_id, e.source, e.result.worldwide_percentile, e.counted]), [
    ["a", "competed", 30, true], ["b", "logged", 20, true], ["a", "logged", 99, false], ["b", "logged", 10, false],
  ]);
  assertEquals([a.total, a.logged], [2, 3]);
  assertEquals(a.seasons, [{ year: 2020, summary: "Open 2 · 25" }]);
});

Deno.test("movements are counted once per workout, most common first", () => {
  const a = workoutsAnswer([
    competed({ id: "a", movements: ["row", "thruster", "row"] }),
    competed({ id: "b", movements: ["thruster"] }),
  ], [log("a", 50)], [cat("a", { movements: ["thruster"] })], null);
  assertEquals(a.movements, [
    { name: "thruster", family: "thruster-family", workouts: 2 },
    { name: "row", family: "row-family", workouts: 1 },
  ]);
});

Deno.test("the library is one row per workout, with done / total and the worldwide average per level", () => {
  const catalog = [
    cat("m1", { season: 2024, stage: "open", ordinal: 1, division: 1 }),
    cat("w1", { season: 2024, stage: "open", ordinal: 1, division: 2 }),
    cat("m2", { season: 2024, stage: "open", ordinal: 2, division: 1 }),
    cat("m2s", { season: 2024, stage: "open", ordinal: 2, division: 1, scaled_tier: "scaled" }),
    cat("g1", { season: 2024, stage: "games", workout_name: "Mary", division: 1 }),
    cat("o1", { season: 2019, stage: "open", ordinal: 1, division: 1 }),
  ];
  const a = workoutsAnswer([competed({ id: "m1", worldwide: 70 }), competed({ id: "m2s", worldwide: 50 })], [], catalog, 1);
  const lib = a.library!;
  assertEquals(lib.workouts.map((w) => w.competition_workout_id), ["m1", "m2s", "g1", "o1"]);
  assertEquals([lib.total, lib.done, lib.done_line], [4, 2, "2 of 4 workouts done · 50%"]);
  assertEquals(lib.seasons, [{ year: 2024, summary: "Open 2/2 · 60" }, { year: 2019, summary: "0/1" }]);
});

Deno.test("with nothing done the library has no done line; rx is kept when the member has neither row", () => {
  const a = workoutsAnswer([], [], [cat("s", { ordinal: 1, scaled_tier: "scaled" }), cat("r", { ordinal: 1 })], null);
  assertEquals([a.library!.done, a.library!.done_line, a.library!.workouts.map((w) => w.competition_workout_id)], [0, null, ["r"]]);
  assertEquals(libraryRows([cat("x", { division: 2 })], new Set(), 1), []);
});

Deno.test("the workout list's time-length label is passed on as sent", () => {
  const a = workoutsAnswer([], [], [cat("x", { time_domain: { bucket: "mid", seconds: null } })], null);
  assertEquals(a.library!.workouts[0].time_domain?.bucket, "mid");
});
