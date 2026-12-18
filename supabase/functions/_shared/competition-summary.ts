/**
 * The Summary tab of a member's competition history, worked out here and
 * only shown by the page (stage 6d-1).
 *
 *   - how many competition workouts they have a result for
 *   - the grid: average WORLDWIDE percentile by time length (short, medium,
 *     long, all) and by barbell or no barbell, with the workout count in
 *     every cell
 *   - skill cost: the average on workouts that include each skill, against
 *     their own overall
 *   - their three best results
 *
 * Worldwide is the member's gender field for that workout, so a figure means
 * the same for every member (owner, D72); averages use worldwide only, with
 * no fallback. A workout with no worldwide percentile is counted in the
 * total and left out of everything else.
 *
 * One entry per workout: the official result when they competed, otherwise
 * their newest logged result. A logged result takes its year, level, name,
 * movements and time length from the service's workout list every time; the
 * label stored with the result is not used (owner, D86).
 */
import type { Tier4AllResultsEntry } from "./fetch-tier4-bundle.ts";
import {
  computeGrid, computeSkillCost, type GridSourceRow, type GridTimeDomain,
  hasBarbellEquipment, hasBarbellMovementNames, skillsInMovementNames,
} from "./performance-grid.ts";

/** The grid marks the weakest time length when it is this far under the member's overall. */
export const WEAK_COLUMN_GAP = 10;
/** A skill this far under their overall is costly; this far, mildly so. */
export const COSTLY_GAP = 10;
export const MILD_GAP = 5;
export const BEST_RESULTS = 3;

const LEVEL_WORDS: Record<string, string> = {
  open: "Open", quarterfinals: "Quarterfinals", semifinals: "Semifinals", regional: "Regionals", games: "Games",
};

export interface SummaryLoggedRow {
  competition_workout_id: string;
  worldwide_percentile: number | null;
  worldwide_rank: number | null;
  field_size: number | null;
  performed_at: string | null;
  score_value?: number | null;
  score_type?: string | null;
}

export interface SummaryCatalogWorkout {
  competition_workout_id: string;
  season: number;
  stage: string;
  workout_name: string;
  movements: string[] | null;
  time_domain?: { bucket?: string | null } | null;
  scoring?: { scoring_unit?: string | null } | null;
}

import type { SummaryAnswer, SummaryBest, SummarySkill } from "./competition-summary-answer.ts";
export type { SummaryAnswer, SummaryBest, SummaryCell, SummaryGridRow, SummarySkill } from "./competition-summary-answer.ts";

interface Workout {
  id: string;
  year: number;
  stage: string;
  name: string;
  timeLength: GridTimeDomain | null;
  hasBarbell: boolean;
  skills: string[];
  worldwide: number | null;
  rank: number | null;
  field: number | null;
  score: string;
  logged: boolean;
}

const finite = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const timeLengthOf = (b: unknown): GridTimeDomain | null => (b === "short" || b === "medium" || b === "long" ? b : null);

export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  const last = n % 10;
  return `${n}${last === 1 ? "st" : last === 2 ? "nd" : last === 3 ? "rd" : "th"}`;
}

/** A result as the member reads it: a time as m:ss, anything else as entered. */
export function scoreWords(value: number | null, unit: string | null | undefined, text?: string | null): string {
  if (text) return text;
  if (value == null) return "";
  if (unit !== "time") return String(value);
  const whole = Math.round(value);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

function workoutsOf(
  competed: Tier4AllResultsEntry[],
  logged: SummaryLoggedRow[],
  catalog: SummaryCatalogWorkout[],
): Workout[] {
  const byId = new Map<string, Workout>();
  for (const e of competed) {
    if (byId.has(e.competition_workout_id)) continue;
    const movements = e.workout?.movements ?? [];
    const names = movements.map((m) => m.name);
    const r = e.result;
    byId.set(e.competition_workout_id, {
      id: e.competition_workout_id,
      year: e.year,
      stage: e.stage,
      name: e.workout_name,
      timeLength: timeLengthOf(e.workout?.time_domain?.bucket),
      hasBarbell: hasBarbellEquipment(movements.map((m) => (m as { equipment?: string[] | null }).equipment ?? [])) || hasBarbellMovementNames(names),
      skills: skillsInMovementNames(names),
      worldwide: finite(r?.worldwide_percentile),
      rank: finite(r?.workout_rank),
      field: finite(r?.worldwide_n),
      score: scoreWords(finite(r?.raw_score), r?.scoring_unit, r?.raw_score_text),
      logged: false,
    });
  }
  const catalogById = new Map(catalog.map((w) => [w.competition_workout_id, w]));
  const newestFirst = [...logged].sort((a, b) => (b.performed_at ?? "").localeCompare(a.performed_at ?? ""));
  for (const row of newestFirst) {
    if (byId.has(row.competition_workout_id)) continue;
    const w = catalogById.get(row.competition_workout_id);
    if (!w) continue;
    const names = w.movements ?? [];
    byId.set(row.competition_workout_id, {
      id: row.competition_workout_id,
      year: w.season,
      stage: w.stage,
      name: w.workout_name,
      timeLength: timeLengthOf(w.time_domain?.bucket),
      // The workout list carries movement names only, no equipment list.
      hasBarbell: hasBarbellMovementNames(names),
      skills: skillsInMovementNames(names),
      worldwide: finite(row.worldwide_percentile),
      rank: finite(row.worldwide_rank),
      field: finite(row.field_size),
      score: scoreWords(finite(row.score_value), w.scoring?.scoring_unit ?? row.score_type),
      logged: true,
    });
  }
  return [...byId.values()];
}

const labelOf = (w: Workout) => `${w.year} ${LEVEL_WORDS[w.stage] ?? w.stage} ${w.name}${w.logged ? " (logged)" : ""}`;

export function summaryAnswer(
  competed: Tier4AllResultsEntry[],
  logged: SummaryLoggedRow[],
  catalog: SummaryCatalogWorkout[],
): SummaryAnswer {
  const workouts = workoutsOf(competed, logged, catalog);
  const placed = workouts.filter((w): w is Workout & { worldwide: number } => w.worldwide != null);

  const source: GridSourceRow[] = placed.map((w) => ({
    timeDomain: w.timeLength, percentile: w.worldwide, hasBarbell: w.hasBarbell, skills: w.skills, label: labelOf(w),
  }));
  const rows = computeGrid(source);
  const all = rows.find((r) => r.key === "all")!.cells;
  const overall = all[3].pct;
  let weakest: number | null = null;
  for (let i = 0; i < 3; i++) {
    const p = all[i].pct;
    if (p == null) continue;
    if (weakest === null || p < (all[weakest].pct as number)) weakest = i;
  }
  if (weakest !== null && !(overall != null && (all[weakest].pct as number) <= overall - WEAK_COLUMN_GAP)) weakest = null;

  const inGrid = source.filter((r) => r.timeDomain !== null);
  const skills = computeSkillCost(source).map((s): SummarySkill => ({
    skill: s.skill,
    percentile: Math.round(s.pct),
    workouts: s.n,
    difference: Math.round(s.delta),
    cost: s.delta <= -COSTLY_GAP ? "costly" : s.delta < -MILD_GAP ? "mild" : null,
    results: inGrid.filter((r) => r.skills.includes(s.skill)).map((r) => ({ label: r.label, percentile: Math.round(r.percentile) })),
  }));

  const best = [...placed]
    .sort((a, b) => b.worldwide - a.worldwide || b.year - a.year || a.id.localeCompare(b.id))
    .slice(0, BEST_RESULTS)
    .map((w): SummaryBest => ({
      competition_workout_id: w.id,
      label: labelOf(w),
      score: w.score,
      finish: w.rank != null && w.rank > 0 && w.field != null && w.field > 0
        ? `${ordinal(w.rank)} of ${w.field.toLocaleString("en-US")}`
        : `${ordinal(Math.round(w.worldwide))} percentile`,
      logged: w.logged,
    }));

  return {
    total_workouts: workouts.length,
    grid_workouts: inGrid.length,
    columns: ["Short", "Medium", "Long", "All"],
    grid: rows.map((r) => ({
      key: r.key,
      label: r.label,
      cells: r.cells.map((c) => ({ percentile: c.pct == null ? null : Math.round(c.pct), workouts: c.n })),
    })),
    weakest_column: weakest,
    skills,
    best,
  };
}
