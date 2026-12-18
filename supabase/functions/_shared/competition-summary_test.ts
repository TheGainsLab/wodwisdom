// The Summary tab is worked out by the server (stage 6d-1).
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { ordinal, scoreWords, summaryAnswer } from "./competition-summary.ts";
import type { Tier4AllResultsEntry } from "./fetch-tier4-bundle.ts";

interface Over { id: string; year?: number; stage?: string; name?: string; bucket?: string; movements?: Array<{ name: string; equipment?: string[] }>; worldwide?: number | null; cohort?: number; rank?: number; field?: number; score?: number; unit?: string; text?: string | null }
const competed = (o: Over): Tier4AllResultsEntry => ({
  competition_workout_id: o.id, year: o.year ?? 2024, stage: o.stage ?? "open", workout_name: o.name ?? o.id,
  workout: { time_domain: { bucket: o.bucket ?? "short", seconds: null }, movements: o.movements ?? [{ name: "row", equipment: [] }] },
  result: { valid: true, worldwide_percentile: o.worldwide === undefined ? 50 : o.worldwide, cohort_percentile: o.cohort ?? 99, workout_rank: o.rank ?? 0, worldwide_n: o.field ?? 0, raw_score: o.score ?? 100, scoring_unit: o.unit ?? "reps", raw_score_text: o.text ?? null },
} as unknown as Tier4AllResultsEntry);
const cat = (id: string, bucket: string | null, movements: string[], over: Record<string, unknown> = {}) =>
  ({ competition_workout_id: id, season: 2020, stage: "open", workout_name: id, movements, time_domain: { bucket }, scoring: { scoring_unit: "reps" }, ...over });
const log = (id: string, worldwide: number | null, over: Record<string, unknown> = {}) =>
  ({ competition_workout_id: id, worldwide_percentile: worldwide, worldwide_rank: null, field_size: null, performed_at: "2026-01-01", score_value: 150, score_type: "reps", ...over });
const cell = (a: ReturnType<typeof summaryAnswer>, row: string, col: number) => a.grid.find((r) => r.key === row)!.cells[col];

Deno.test("the grid is the average worldwide percentile by time length and barbell, never the age-division one", () => {
  const a = summaryAnswer([
    competed({ id: "a", bucket: "short", worldwide: 80, cohort: 10, movements: [{ name: "thruster", equipment: ["barbell"] }] }),
    competed({ id: "b", bucket: "short", worldwide: 60, cohort: 10 }),
    competed({ id: "c", bucket: "long", worldwide: 41, cohort: 10 }),
  ], [], []);
  assertEquals(a.columns, ["Short", "Medium", "Long", "All"]);
  assertEquals(cell(a, "all", 0), { percentile: 70, workouts: 2 });
  assertEquals(cell(a, "all", 1), { percentile: null, workouts: 0 });
  assertEquals(cell(a, "all", 2), { percentile: 41, workouts: 1 });
  assertEquals(cell(a, "all", 3), { percentile: 60, workouts: 3 });
  assertEquals(cell(a, "barbell", 0), { percentile: 80, workouts: 1 });
  assertEquals(cell(a, "no_barbell", 3), { percentile: 51, workouts: 2 });
  assertEquals([a.total_workouts, a.grid_workouts], [3, 3]);
});

Deno.test("the weakest time length is marked only when it is 10 points under the overall", () => {
  const far = summaryAnswer([competed({ id: "a", bucket: "short", worldwide: 90 }), competed({ id: "b", bucket: "long", worldwide: 50 })], [], []);
  assertEquals(far.weakest_column, 2);
  const near = summaryAnswer([competed({ id: "a", bucket: "short", worldwide: 60 }), competed({ id: "b", bucket: "long", worldwide: 50 })], [], []);
  assertEquals(near.weakest_column, null);
});

Deno.test("a workout with no worldwide percentile is counted and left out of every figure", () => {
  const a = summaryAnswer([competed({ id: "a", worldwide: 70 }), competed({ id: "b", worldwide: null, cohort: 95 })], [], []);
  assertEquals([a.total_workouts, a.grid_workouts, cell(a, "all", 3).percentile, a.best.length], [2, 1, 70, 1]);
});

Deno.test("a logged result takes its time length and movements from the workout list, not from what was stored", () => {
  const a = summaryAnswer([], [log("x", 40, { time_domain: "mid" }), log("y", 60), log("gone", 99)], [
    cat("x", "long", ["deadlift", "row"]),
    cat("y", null, ["run"]),
  ]);
  // x: long and barbell from the list. y: no time length, so out of the grid. gone: not in the list at all.
  assertEquals([a.total_workouts, a.grid_workouts], [2, 1]);
  assertEquals(cell(a, "barbell", 2), { percentile: 40, workouts: 1 });
  assertEquals(a.best.map((b) => [b.competition_workout_id, b.logged]), [["y", true], ["x", true]]);
  assertEquals(a.best[0].label, "2020 Open y (logged)");
});

Deno.test("the official result wins over a logged one for the same workout; else the newest logged", () => {
  const a = summaryAnswer([competed({ id: "a", worldwide: 30 })], [
    log("a", 99), log("b", 10, { performed_at: "2025-01-01" }), log("b", 20, { performed_at: "2026-06-01" }),
  ], [cat("a", "short", ["row"]), cat("b", "short", ["row"])]);
  assertEquals(a.total_workouts, 2);
  assertEquals(cell(a, "all", 0), { percentile: 25, workouts: 2 });
});

Deno.test("best results: the three highest worldwide percentiles, newest first on a tie, with the finish in words", () => {
  const a = summaryAnswer([
    competed({ id: "a", worldwide: 88.4, year: 2021, rank: 1203, field: 41250, unit: "time", score: 605 }),
    competed({ id: "b", worldwide: 88.4, year: 2023, text: "7 rounds + 3" }),
    competed({ id: "c", worldwide: 95, cohort: 1 }),
    competed({ id: "d", worldwide: 20, cohort: 99 }),
  ], [], []);
  assertEquals(a.best.map((b) => b.competition_workout_id), ["c", "b", "a"]);
  assertEquals(a.best[2], { competition_workout_id: "a", label: "2021 Open a", score: "10:05", finish: "1203rd of 41,250", logged: false });
  assertEquals([a.best[1].score, a.best[1].finish], ["7 rounds + 3", "88th percentile"]);
});

Deno.test("skill cost: the average on workouts with the skill against the overall, with its band and its workouts", () => {
  const a = summaryAnswer([
    competed({ id: "a", worldwide: 30, movements: [{ name: "bar muscle-up" }] }),
    competed({ id: "b", worldwide: 40, movements: [{ name: "ring muscle up" }] }),
    competed({ id: "c", worldwide: 80, movements: [{ name: "double-under" }] }),
    competed({ id: "d", worldwide: 90 }),
  ], [], []);
  assertEquals(a.skills.map((s) => [s.skill, s.percentile, s.workouts, s.difference, s.cost]), [
    ["Muscle-ups", 35, 2, -25, "costly"],
    ["Double-unders", 80, 1, 20, null],
  ]);
  assertEquals(a.skills[0].results, [{ label: "2024 Open a", percentile: 30 }, { label: "2024 Open b", percentile: 40 }]);
});

Deno.test("words: ordinals and scores", () => {
  assertEquals([1, 2, 3, 4, 11, 12, 13, 21, 112].map(ordinal), ["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "112th"]);
  assertEquals([scoreWords(59.6, "time"), scoreWords(125, "time"), scoreWords(225, "load_lbs"), scoreWords(null, "reps"), scoreWords(5, "reps", "as written")], ["1:00", "2:05", "225", "", "as written"]);
});

Deno.test("nothing to show: no workouts", () => {
  const a = summaryAnswer([], [], []);
  assertEquals([a.total_workouts, a.grid_workouts, a.weakest_column, a.skills, a.best], [0, 0, null, [], []]);
});
