// Build 20: the small rules moved from screens to the server.
import { assertEquals } from "jsr:@std/assert";
import { scoreSent } from "./logged-result.ts";
import { programCounts } from "./training-overview-answer.ts";
import { upToDateCard } from "./program-position-answer.ts";
import { bundleAsShown, cohortGridSource, gridAnswer, percentileText, trainingGridSource } from "./competition-summary.ts";
import { repoFile } from "./lock-files.ts";

Deno.test("a logged time is summed here from the minutes and seconds typed, and checked against the cap", () => {
  assertEquals(scoreSent({ score_type: "time", minutes: 5, seconds: 30 }), { value: 330 });
  assertEquals(scoreSent({ score_type: "time", minutes: 0, seconds: 0 }), { refusal: "INVALID_SCORE_VALUE" });
  assertEquals(scoreSent({ score_type: "time", minutes: 5, seconds: 60 }), { refusal: "INVALID_SCORE_VALUE" });
  assertEquals(scoreSent({ score_type: "time", minutes: 5.5, seconds: 0 }), { refusal: "INVALID_SCORE_VALUE" });
  assertEquals(scoreSent({ score_type: "time", minutes: 5 }), { refusal: "INVALID_SCORE_VALUE" });
  // Finished at or over the cap is refused, in words; under it, or not finished, is taken.
  const capped = scoreSent({ score_type: "time", minutes: 10, seconds: 0, time_cap_seconds: 600, finished: true });
  assertEquals("refusal" in capped && capped.refusal, "TIME_NOT_UNDER_CAP");
  assertEquals(scoreSent({ score_type: "time", minutes: 9, seconds: 59, time_cap_seconds: 600, finished: true }), { value: 599 });
  // Reps and loads are the number typed.
  assertEquals(scoreSent({ score_type: "reps", score_value: 120 }), { value: 120 });
  assertEquals(scoreSent({ score_type: "reps", score_value: 0 }), { refusal: "INVALID_SCORE_VALUE" });
  assertEquals(scoreSent({ score_type: "reps" }), { refusal: "INVALID_SCORE_VALUE" });
});

Deno.test("a program's workouts are its written days, by month; an outline day is not a workout", () => {
  const days = [
    { program_id: "a", month_number: 1, status: "written" }, { program_id: "a", month_number: 1, status: null },
    { program_id: "a", month_number: 2, status: "outline" }, { program_id: "a", month_number: null, status: "written" },
    { program_id: "b", month_number: 1, status: "written" },
  ];
  assertEquals(programCounts(["a", "b", "c"], days), [
    { id: "a", workouts: 3, months: [{ month: 1, workouts: 2 }, { month: 2, workouts: 0 }] },
    { id: "b", workouts: 1, months: [{ month: 1, workouts: 1 }] },
    { id: "c", workouts: 0, months: [] },
  ]);
});

Deno.test("the up-to-date card: the next-week sentence only when a week is still to be written", () => {
  assertEquals(upToDateCard(0, false), { title: "You're up to date", body: "Every written day has training logged." });
  assertEquals(upToDateCard(2, false).body, "You have trained to the end of what is written.");
  assertEquals(upToDateCard(0, true).body, "Every written day has training logged. Your next week is written from what you logged and what you tell your coach.");
});

Deno.test("a percentile is written once, to one decimal, on the bundle a screen is given", () => {
  assertEquals([percentileText(87.25), percentileText(90), percentileText(null), percentileText("90")], ["87.3", "90.0", null, null]);
  const b = bundleAsShown({ identity: { name: "x" }, competition_summary: { latest_percentile: 71.04 }, recent_raw_results: [{ rank: 3, percentile: 55.55 }] });
  assertEquals(b.competition_summary, { latest_percentile: 71.04, latest_percentile_text: "71.0" } as unknown as typeof b.competition_summary);
  assertEquals(b.recent_raw_results, [{ rank: 3, percentile: 55.55, percentile_text: percentileText(55.55) }] as unknown as typeof b.recent_raw_results);
  assertEquals(b.identity, { name: "x" });
});

Deno.test("the admin page's grids are the same rule as the member's summary", () => {
  const source = trainingGridSource([
    { workout_date: "2026-12-01", block_label: "A", time_domain: "short", percentile: 80, movements: ["Thruster", "Pull-Up"] },
    { workout_date: "2026-12-02", block_label: null, time_domain: "short", percentile: 60, movements: ["Burpee"] },
  ]);
  assertEquals(source.map((r) => [r.hasBarbell, r.label]), [[true, "2026-12-01 · A"], [false, "2026-12-02"]]);
  const g = gridAnswer(source);
  assertEquals(g.grid_workouts, 2);
  assertEquals(gridAnswer([]).grid_workouts, 0);
  assertEquals(cohortGridSource([]), []);
  // No screen keeps a copy of the rule.
  assertEquals(repoFile("src/lib/performanceGrid.ts"), null);
});

Deno.test("no screen works these figures out for itself any more", () => {
  const gone: Array<[string, string]> = [
    ["src/lib/shareCard.ts", "above target`"],
    ["src/components/competitionHistory/ShareCard.tsx", ".toFixed("],
    ["src/components/competitionHistory/LogResultForm.tsx", "m * 60 + s"],
    ["src/pages/ProgramDetailPage.tsx", "weight_unit ?? 'lbs'"],
    ["src/pages/ProgramDetailPage.tsx", "noteReadBy("],
    ["src/pages/HomePage.tsx", "isSinceArchive("],
    ["src/pages/ProgramsListPage.tsx", "isSinceArchive("],
    ["src/components/MonthReview.tsx", ".filter((d) => d.on).length"],
  ];
  for (const [file, text] of gone) assertEquals([file, repoFile(file)!.includes(text)], [file, false]);
});
