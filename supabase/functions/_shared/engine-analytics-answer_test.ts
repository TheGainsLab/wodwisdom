// deno test supabase/functions/_shared/engine-analytics-answer_test.ts --no-check
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { analyticsAnswer, type AnswerSession, type AnswerTrial, compact, toneOf } from "./engine-analytics-answer.ts";
import { repoFile } from "./lock-files.ts";

const S = (p: Partial<AnswerSession>): AnswerSession => ({
  id: "s", date: "2026-10-01", day_type: "endurance", modality: "echo_bike", units: "cal", actual_pace: null, target_pace: null, total_output: null,
  performance_ratio: null, perceived_exertion: null, average_heart_rate: null, peak_heart_rate: null, workout_data: null, sequence_position: null, ...p,
});
const trials: AnswerTrial[] = [
  { id: "t2", modality: "echo_bike", units: "cal", date: "2026-10-01", calculated_rpm: 15, total_output: 150, is_current: true },
  { id: "t1", modality: "echo_bike", units: "cal", date: "2026-09-01", calculated_rpm: 14, total_output: 140, is_current: false },
  { id: "t3", modality: "ski_erg", units: "meters", date: "2026-09-15", calculated_rpm: 200, total_output: 2000, is_current: true },
];
const sessions: AnswerSession[] = [
  S({ id: "d", date: "2026-10-08", day_type: "endurance", actual_pace: 10.8, target_pace: 10.5, total_output: 324, performance_ratio: 1.03, sequence_position: 9, workout_data: { total_work_time: 1800 } }),
  S({ id: "c", date: "2026-10-06", day_type: "max_aerobic_power", actual_pace: 15, target_pace: 15, total_output: 240, performance_ratio: 1, perceived_exertion: 7, average_heart_rate: 168, peak_heart_rate: 180, workout_data: { total_work_time: 960, avg_work_rest_ratio: 1.0 } }),
  S({ id: "b", date: "2026-10-04", day_type: "max_aerobic_power", actual_pace: 18, target_pace: 15, total_output: 288, performance_ratio: 1.2, perceived_exertion: 8, average_heart_rate: 170, peak_heart_rate: 182, workout_data: { total_work_time: 960, avg_work_rest_ratio: 1.0 } }),
  S({ id: "a", date: "2026-10-02", day_type: "anaerobic", actual_pace: 21, total_output: 63 }),
  S({ id: "tt", date: "2026-10-01", day_type: "time_trial", actual_pace: 15, total_output: 150 }),
];

Deno.test("figures are worded once, here", () => {
  assertEquals([compact(0.1424), compact(1.424), compact(18.46), compact(285), compact(null)], ["0.142", "1.42", "18.5", "285.0", "—"]);
  assertEquals([toneOf(1.05), toneOf(1.0), toneOf(0.9), toneOf(0.8)], ["above", "on", "below", "well_below"]);
});

Deno.test("tiles and counts: time trials are not workouts; bars are a share of workouts", () => {
  const a = analyticsAnswer(sessions, trials);
  // (1.03 + 1 + 1.2) / 3 = 1.0767 → 108%, above target. Effort (7 + 8) / 2 = 7.5.
  assertEquals(a.tiles, { sessions: 5, workouts: 4, time_trials: 3, avg_performance: "108%", avg_performance_tone: "above", avg_rpe: "7.5" });
  assertEquals(a.by_day_type, [{ key: "anaerobic", count: 1, bar: 25 }, { key: "endurance", count: 1, bar: 25 }, { key: "max_aerobic_power", count: 2, bar: 50 }]);
  assertEquals(a.by_modality, [{ key: "echo_bike", count: 4, bar: 100 }]);
  assertEquals(a.modalities, ["echo_bike"]);
  assertEquals(a.trial_modalities, ["echo_bike", "ski_erg"]);
  assertEquals(a.heart_rate_modalities, ["echo_bike"]);
  assertEquals(a.work_rest_modalities, ["echo_bike"]);
});

Deno.test("a member with nothing: dashes, no machines", () => {
  const a = analyticsAnswer([], []);
  assertEquals(a.tiles, { sessions: 0, workouts: 0, time_trials: 0, avg_performance: "—", avg_performance_tone: null, avg_rpe: "—" });
  assertEquals(a.machines, {});
});

Deno.test("one machine: energy, history, targets, records, trials, heart rate, work:rest", () => {
  const m = analyticsAnswer(sessions, trials).machines.echo_bike;
  assertEquals(m.day_types, ["anaerobic", "endurance", "max_aerobic_power"]);
  // Anaerobic 21 ÷ trial 15 = 1.40; max aerobic (15 + 18) / 2 = 16.5 ÷ 15 = 1.10; 21 ÷ 16.5 = 1.27.
  // Bars against the tallest (1.40): the trial's own bar is 1 ÷ 1.4.
  assertEquals(m.energy.glycolytic, { text: "1.40", bar: 100 });
  assertEquals(m.energy.aerobic?.text, "1.10");
  assertEquals(Math.round(m.energy.baseline_bar), 71);
  assertEquals([m.energy.systems, m.energy.peak, m.energy.units], ["1.27", "21.0", "cal"]);
  // History: newest first, output and pace.
  const h = m.history.max_aerobic_power;
  assertEquals(h.count_text, "2 sessions");
  assertEquals(h.output, [{ date: "2026-10-06", value: 240, text: "240.0" }, { date: "2026-10-04", value: 288, text: "288.0" }]);
  assertEquals(h.pace.map((r) => r.text), ["15.0", "18.0"]);
  assertEquals([h.output_unit, h.pace_unit], [" cal", " cal/min"]);
  assertEquals(m.history.anaerobic.count_text, "1 session");
  // Targets: only sessions with a target and a pace; the longer bar is 100.
  assertEquals(m.targets.anaerobic, []);
  assertEquals(m.targets.max_aerobic_power[1], { id: "b", date: "2026-10-04", day: null, line: "Pace in cal/min · 120% of target", target: "15.0", actual: "18.0", target_bar: (15 / 18) * 100, actual_bar: 100 });
  assertEquals(m.targets.endurance[0].day, 9);
  // Records: best pace per day type, best first.
  assertEquals(m.records.rows.map((r) => `${r.day_type} ${r.text} ${r.date}`), ["anaerobic 21.0 2026-10-02", "max_aerobic_power 18.0 2026-10-04", "endurance 10.8 2026-10-08"]);
  assertEquals(m.records.unit, " cal/min");
  // Time trials: every trial on the machine, newest first; the current one is the baseline card.
  assertEquals(m.trials.title, "Output Over Time (2 trials)");
  assertEquals(m.trials.rows.map((r) => `${r.date} ${r.text}`), ["2026-10-01 150.0", "2026-09-01 140.0"]);
  assertEquals(m.trials.baselines, [{ id: "t2", output: 150, unit_line: "cal in 10 min", pace: "15.0 cal/min" }]);
  // Comparisons: every day type; the page picks which to draw.
  assertEquals(m.comparisons.map((c) => `${c.day_type} ${c.count} ${c.avg_output.text} ${c.avg_pace.text}`), ["anaerobic 1 63.0 21.0", "endurance 1 324.0 10.8", "max_aerobic_power 2 264.0 16.5"]);
  // Heart rate: only day types with one; a metric with nothing is empty.
  assertEquals(m.heart_rate.avg_hr, [{ day_type: "max_aerobic_power", value: 169, text: "169.0" }]);
  assertEquals(m.heart_rate.sessions, [{ day_type: "max_aerobic_power", value: 2, text: "2.00" }]);
  // Work:rest.
  assertEquals(m.work_rest.ratios, ["1:1"]);
  assertEquals(m.work_rest.stats, [{ ratio: "1:1", count: 2, avg_pace: { value: 16.5, text: "16.5" }, units: "cal" }]);
});

Deno.test("a machine with a time trial and no workouts still has its time-trial view", () => {
  const m = analyticsAnswer(sessions, trials).machines.ski_erg;
  assertEquals(m.day_types, []);
  assertEquals(m.trials.rows.map((r) => r.text), ["2000.0"]);
  assertEquals(m.trials.baselines[0].unit_line, "meters in 10 min");
});

Deno.test("the analytics page reads no table and works out no figure", () => {
  const page = repoFile("src/pages/EngineAnalyticsPage.tsx");
  assertEquals(page.includes("supabase.functions.invoke('engine-analytics'"), true);
  for (const banned of [".from(", "engineService", "engine-analytics.ts'", ".toFixed(", "Math.round(", ".reduce("]) {
    assertEquals(page.includes(banned), false, `the analytics page must not use ${banned}`);
  }
});
