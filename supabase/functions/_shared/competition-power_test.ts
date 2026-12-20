// Power on the competition screens is worked out here (stage 6d-4).
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { powerAnswer, powerForReaders } from "./competition-power.ts";
import type { Tier4AllResultsEntry } from "./fetch-tier4-bundle.ts";

const competed = (id: string, over: Record<string, unknown> = {}, result: Record<string, unknown> = {}): Tier4AllResultsEntry =>
  ({
    competition_workout_id: id, year: 2024, stage: "open", ordinal: 1, workout_name: id, division: 1, scaled_tier: "rx",
    workout: { time_domain: { bucket: "short", seconds: 300 }, movements: [] },
    result: {
      raw_score: 300, scoring_unit: "time", workout_rank: 1000, worldwide_n: 5000, worldwide_percentile: 80,
      cohort_percentile: 70, cohort_n: 900, joules: 84000, joules_bodyweight_component: 42000,
      avg_power_watts: 280, avg_w_per_kg: 3.3333, cohort_p99_threshold: 200, cohort_p99_threshold_unit: "time", ...result,
    },
    ...over,
  }) as unknown as Tier4AllResultsEntry;

Deno.test("with a bodyweight on file the work is rescaled to it; the time worked does not change", () => {
  // 84,000 J in 300 s at 84 kg. At 42 kg the body part halves: 63,000 J / 300 s = 210 W = 5.0 W/kg.
  const a = powerAnswer([competed("a")], [], [], 42);
  assertEquals(a.results["competed:a"].power, { watts: 210, w_per_kg: 5, watts_text: "210", w_per_kg_text: "5.0", basis: "your_bodyweight", basis_words: "at your bodyweight" });
  assertEquals(a.bodyweight_on_file, true);
});

Deno.test("no bodyweight on file: the service's figure, labelled as standard body mass, nothing estimated", () => {
  const a = powerAnswer([competed("a"), competed("b", { division: 2 })], [], [], null);
  assertEquals(a.results["competed:a"].power, { watts: 280, w_per_kg: 3.3, watts_text: "280", w_per_kg_text: "3.3", basis: "standard_body_mass", basis_words: "at standard body mass (84 kg)" });
  assertEquals(a.results["competed:b"].power?.basis_words, "at standard body mass (64 kg)");
  assertEquals(a.bodyweight_on_file, false);
});

Deno.test("no body part of the work sent: not rescaled even with a bodyweight", () => {
  const a = powerAnswer([competed("a", {}, { joules_bodyweight_component: null })], [], [], 70);
  assertEquals(a.results["competed:a"].power?.basis, "standard_body_mass");
});

Deno.test("top 1% of the age division: timed workouts only, same work in less time", () => {
  const a = powerAnswer([
    competed("timed"),
    competed("reps", {}, { scoring_unit: "reps", cohort_p99_threshold_unit: "reps" }),
    competed("capped", {}, { cohort_p99_threshold_unit: "reps" }),
  ], [], [], null);
  // 3.3333 W/kg x (300 s / 200 s) = 5.0
  assertEquals([a.results["competed:timed"].top1_age_division_w_per_kg, a.results["competed:timed"].at_or_above_top1], [5, false]);
  assertEquals(a.results["competed:reps"].top1_age_division_w_per_kg, null);
  assertEquals(a.results["competed:capped"].top1_age_division_w_per_kg, null);
});

Deno.test("athletes beaten is the worldwide field size minus the rank; none without both", () => {
  const a = powerAnswer([competed("a"), competed("b", {}, { worldwide_n: 0 })], [], [], null);
  assertEquals([a.results["competed:a"].athletes_beaten, a.results["competed:b"].athletes_beaten], [4000, null]);
});

Deno.test("share card: Top X% only from the 75th worldwide percentile, never Top 0%", () => {
  const top = (p: number | null) => powerAnswer([competed("a", {}, { worldwide_percentile: p })], [], [], null).results["competed:a"].share_top_percent;
  assertEquals([top(74.9), top(75), top(99.6), top(null)], [null, 25, 1, null]);
});

const CATALOG = [
  { competition_workout_id: "w1", season: 2020, stage: "open", ordinal: 2, workout_name: "20.2", time_domain: { bucket: "mid" } },
  { competition_workout_id: "a", season: 2024, stage: "open", ordinal: 1, workout_name: "a", time_domain: { bucket: "short" } },
];
const logged = (id: string, over: Record<string, unknown> = {}) => ({
  competition_workout_id: id, worldwide_percentile: 60, worldwide_rank: 40, field_size: 100,
  avg_power_watts: 200.4, avg_w_per_kg: 2.52, performed_at: "2026-01-01", ...over,
});

Deno.test("a logged result shows the power stored when it was logged; its time length is the service's label, unchanged", () => {
  const a = powerAnswer([], [logged("w1"), logged("not-in-catalog")], CATALOG, 80);
  assertEquals(a.results["logged:w1"], {
    power: { watts: 200, w_per_kg: 2.5, watts_text: "200", w_per_kg_text: "2.5", basis: "as_logged", basis_words: "as logged" },
    top1_age_division_w_per_kg: null, at_or_above_top1: false, athletes_beaten: 60, share_top_percent: null,
  });
  assertEquals(a.rows["logged:w1"], { key: "logged:w1", competition_workout_id: "w1", year: 2020, stage: "open", workout_name: "20.2", logged: true, time_length: "mid" });
  assertEquals([a.total_workouts, a.views.any.workouts, a.views.medium.workouts], [1, 1, 0]);
});

Deno.test("a workout both competed and logged: one row (the official result), each result keeps its own read", () => {
  const a = powerAnswer([competed("a")], [logged("a"), logged("a", { performed_at: "2025-01-01", avg_power_watts: 999 })], CATALOG, null);
  assertEquals([a.total_workouts, a.with_power, a.views.any.ranked], [1, 1, ["competed:a"]]);
  assertEquals(a.results["logged:a"].power?.watts, 200);
});

Deno.test("views: counts, average, ranked and oldest first, per time length", () => {
  const a = powerAnswer([
    competed("new-low", { year: 2025 }, { avg_w_per_kg: 2, avg_power_watts: 168 }),
    competed("old-high", { year: 2019 }, { avg_w_per_kg: 4, avg_power_watts: 336 }),
    competed("long", { workout: { time_domain: { bucket: "long" } } }, { avg_w_per_kg: 3 }),
    competed("no-power", {}, { avg_power_watts: null, avg_w_per_kg: null }),
  ], [], [], null);
  assertEquals([a.total_workouts, a.with_power], [4, 3]);
  assertEquals(a.views.any, { workouts: 3, average_w_per_kg: 3, peak_w_per_kg: 4, ranked: ["competed:old-high", "competed:long", "competed:new-low"], oldest_first: ["competed:old-high", "competed:long", "competed:new-low"] });
  assertEquals(a.views.short, { workouts: 2, average_w_per_kg: 3, peak_w_per_kg: 4, ranked: ["competed:old-high", "competed:new-low"], oldest_first: ["competed:old-high", "competed:new-low"] });
  assertEquals(a.views.medium, { workouts: 0, average_w_per_kg: null, peak_w_per_kg: null, ranked: [], oldest_first: [] });
  assertEquals(a.results["competed:no-power"].power, null);
});

Deno.test("every other reader is given the screen's figures: basis counted, by time length, the peak, and the service's ranks only", () => {
  const a = powerAnswer([
    competed("new-low", { year: 2025, workout_name: "25.1" }, { avg_w_per_kg: 2, avg_power_watts: 168 }),
    competed("old-high", { year: 2019, workout_name: "19.1" }, { avg_w_per_kg: 4, avg_power_watts: 336 }),
    competed("no-power", {}, { avg_power_watts: null, avg_w_per_kg: null }),
  ], [], [], null);
  const service = {
    overall: { avg_power_watts: 245, avg_w_per_kg: 2.9, cohort_percentile: 92, n_results: 2 },
    by_time_domain: { short: { avg_power_watts: 295, avg_w_per_kg: 3.5, n_results: 2, cohort_percentile: 94.5 } },
    by_modality: { M: { avg_power_watts: null, avg_w_per_kg: null, n_results: 0, cohort_percentile: null } },
    watts_trend: { direction: "improving", slope_watts_per_year: 4, from_year: 2019, to_year: 2025, n_results_basis: 2, confidence: "low" },
  } as never;
  const r = powerForReaders(a, service);
  assertEquals(r.workouts_with_power, 2);
  assertEquals(r.basis, [{ basis_words: "at standard body mass (84 kg)", workouts: 2 }]);
  assertEquals(r.by_time_length.any, { workouts: 2, average_w_per_kg: 3, peak_w_per_kg: 4 });
  assertEquals(r.peak_result, { workout_name: "19.1", year: 2019, stage: a.rows["competed:old-high"].stage, logged_by_the_athlete: false, watts: 336, w_per_kg: 4, basis_words: "at standard body mass (84 kg)" });
  assertEquals(r.service_ranks, {
    overall_cohort_percentile: 92,
    by_time_domain: { short: { n_results: 2, cohort_percentile: 94.5 } },
    by_modality: { M: { n_results: 0, cohort_percentile: null } },
    trend: { direction: "improving", from_year: 2019, to_year: 2025, confidence: "low" },
  });
  // No wattage of the service's at its standard mass is passed on.
  for (const gone of ["avg_power_watts", "avg_w_per_kg", "slope_watts_per_year"]) assertEquals(JSON.stringify(r).includes(gone), false, gone);
  // With the bodyweight on file the same call gives the rescaled figures.
  const own = powerForReaders(powerAnswer([competed("a")], [], [], 42), null);
  assertEquals(own.basis, [{ basis_words: "at your bodyweight", workouts: 1 }]);
  assertEquals(own.by_time_length.any, { workouts: 1, average_w_per_kg: 5, peak_w_per_kg: 5 });
  assertEquals([own.peak_result?.watts, own.peak_result?.w_per_kg, own.peak_result?.basis_words], [210, 5, "at your bodyweight"]);
  assertEquals(own.service_ranks, null);
});
