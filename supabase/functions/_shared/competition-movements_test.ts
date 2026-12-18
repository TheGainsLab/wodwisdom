// The Movements tab is worked out here (stage 6d-3): worldwide percentile only,
// at least two placed workouts for a read, the same thresholds as before.
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { bandOf, movementsAnswer } from "./competition-movements.ts";
import type { Tier4AllResultsEntry } from "./fetch-tier4-bundle.ts";

const competed = (id: string, stage: string, movements: string[], worldwide: number | null, cohort = 99): Tier4AllResultsEntry =>
  ({
    competition_workout_id: id, year: 2024, stage, ordinal: 1, workout_name: id, division: 1, scaled_tier: "rx",
    workout: { movements: movements.map((name) => ({ name })) },
    result: { worldwide_percentile: worldwide, cohort_percentile: cohort },
  }) as unknown as Tier4AllResultsEntry;

Deno.test("bands: red under 50, yellow 50 to 80, green from 80", () => {
  assertEquals([49.9, 50, 79.9, 80].map(bandOf), ["red", "yellow", "yellow", "green"]);
});

Deno.test("the average is the worldwide percentile, never the age-division one", () => {
  const a = movementsAnswer([competed("a", "open", ["thruster"], 40, 90), competed("b", "open", ["thruster"], 61, 90)], [], []);
  assertEquals(a.levels[0].weakest_first, [{ name: "thruster", workouts: 2, worldwide_percentile: 51, band: "yellow", logged: false }]);
});

Deno.test("the colour comes from the average before rounding", () => {
  const a = movementsAnswer([competed("a", "open", ["row"], 49.2), competed("b", "open", ["row"], 50.2)], [], []);
  assertEquals([a.levels[0].weakest_first[0].worldwide_percentile, a.levels[0].weakest_first[0].band], [50, "red"]);
});

Deno.test("a workout with no worldwide percentile does not count toward the two needed", () => {
  const a = movementsAnswer([competed("a", "open", ["row"], 70), competed("b", "open", ["row"], null)], [], []);
  assertEquals(a.levels[0].weakest_first, [{ name: "row", workouts: 2, worldwide_percentile: null, band: null, logged: false }]);
});

Deno.test("levels are kept apart and in competition order", () => {
  const a = movementsAnswer([
    competed("g1", "games", ["row"], 10), competed("g2", "games", ["row"], 20),
    competed("o1", "open", ["row"], 90), competed("o2", "open", ["row"], 80),
  ], [], []);
  assertEquals(a.levels.map((l) => [l.stage, l.weakest_first[0].worldwide_percentile]), [["open", 85], ["games", 15]]);
  assertEquals(a.movement_count, 1);
});

Deno.test("both orders: weakest first puts unread rows last; by frequency puts the most common first", () => {
  const a = movementsAnswer([
    competed("a", "open", ["row", "thruster"], 80), competed("b", "open", ["row", "thruster"], 60),
    competed("c", "open", ["row", "burpee"], 10), competed("d", "open", ["burpee"], 20),
    competed("e", "open", ["snatch"], 5),
  ], [], []);
  assertEquals(a.levels[0].weakest_first.map((r) => r.name), ["burpee", "row", "thruster", "snatch"]);
  assertEquals(a.levels[0].by_frequency.map((r) => r.name), ["row", "burpee", "thruster", "snatch"]);
});

Deno.test("a logged result takes its level and movements from the catalog and is flagged", () => {
  const catalog = [{ competition_workout_id: "w1", stage: "open", movements: ["row", "row"] }, { competition_workout_id: "w2", stage: "open", movements: ["row"] }];
  const a = movementsAnswer([], [
    { competition_workout_id: "w1", worldwide_percentile: 30, performed_at: "2026-01-01" },
    { competition_workout_id: "w2", worldwide_percentile: 50, performed_at: "2026-01-02" },
    { competition_workout_id: "not-in-catalog", worldwide_percentile: 99, performed_at: "2026-01-03" },
  ], catalog);
  assertEquals(a.levels[0].weakest_first, [{ name: "row", workouts: 2, worldwide_percentile: 40, band: "red", logged: true }]);
});

Deno.test("a workout both competed and logged counts once, with the official result; logged twice uses the newest", () => {
  const catalog = [{ competition_workout_id: "a", stage: "open", movements: ["row"] }, { competition_workout_id: "b", stage: "open", movements: ["row"] }];
  const a = movementsAnswer([competed("a", "open", ["row"], 40)], [
    { competition_workout_id: "a", worldwide_percentile: 90, performed_at: "2026-01-01" },
    { competition_workout_id: "b", worldwide_percentile: 10, performed_at: "2025-01-01" },
    { competition_workout_id: "b", worldwide_percentile: 60, performed_at: "2026-01-01" },
  ], catalog);
  assertEquals(a.levels[0].weakest_first, [{ name: "row", workouts: 2, worldwide_percentile: 50, band: "yellow", logged: false }]);
});

Deno.test("nothing on file: no levels", () => {
  assertEquals(movementsAnswer([], [], []), { movement_count: 0, min_workouts_for_read: 2, levels: [] });
});
