/**
 * The Movements tab of a member's competition history, worked out here and
 * only shown by the page (stage 6d-3).
 *
 * For each level (Open, Quarterfinals, …) and each movement that came up in the
 * member's workouts at that level: how many workouts included it, and the
 * average WORLDWIDE percentile of those workouts. Worldwide is the member's
 * gender field for that workout, so the figure means the same for every member
 * (owner, 2026-12-18, D72). Levels are never pooled: the fields are not the
 * same size.
 *
 * A workout with no worldwide percentile is left out of the average and does
 * not count toward the workouts needed for a read.
 */
import type { Tier4AllResultsEntry } from "./fetch-tier4-bundle.ts";

/** A read needs this many workouts, each with a worldwide percentile (D75). */
export const MIN_WORKOUTS_FOR_READ = 2;
/** Under this average the dot is red (D75). */
export const BAND_RED_BELOW = 50;
/** From this average up the dot is green; between the two it is yellow (D75). */
export const BAND_GREEN_FROM = 80;

export type Band = "red" | "yellow" | "green";

export function bandOf(percentile: number): Band {
  if (percentile < BAND_RED_BELOW) return "red";
  if (percentile < BAND_GREEN_FROM) return "yellow";
  return "green";
}

const LEVEL_ORDER = ["open", "quarterfinals", "semifinals", "regional", "games"];

/** One hand-logged result, as stored. */
export interface LoggedRow {
  competition_workout_id: string;
  worldwide_percentile: number | null;
  performed_at: string | null;
}

/** One catalog workout, as the competition service lists it. */
export interface CatalogWorkout {
  competition_workout_id: string;
  stage: string;
  movements: string[] | null;
}

export interface MovementRow {
  /** The service's name for the movement. */
  name: string;
  /** Workouts at this level that include it. */
  workouts: number;
  /** Average worldwide percentile, whole number; null when there are fewer
   *  than MIN_WORKOUTS_FOR_READ workouts with a worldwide percentile. */
  worldwide_percentile: number | null;
  band: Band | null;
  /** Every workout behind this row was logged by hand, none competed. */
  logged: boolean;
}

export interface MovementLevel {
  stage: string;
  weakest_first: MovementRow[];
  by_frequency: MovementRow[];
}

export interface MovementsAnswer {
  /** Distinct movements across every level. */
  movement_count: number;
  min_workouts_for_read: number;
  levels: MovementLevel[];
}

interface Workout {
  stage: string;
  movements: string[];
  worldwide: number | null;
  logged: boolean;
}

const finite = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * One entry per workout. A workout the member competed in uses the official
 * result; a workout they only logged uses their most recent logged result.
 * A logged result whose workout is not in the catalog has no level or
 * movements and cannot be placed.
 */
function workoutsOf(
  competed: Tier4AllResultsEntry[],
  logged: LoggedRow[],
  catalog: CatalogWorkout[],
): Workout[] {
  const byId = new Map<string, Workout>();
  for (const e of competed) {
    if (byId.has(e.competition_workout_id)) continue;
    byId.set(e.competition_workout_id, {
      stage: e.stage,
      movements: [...new Set((e.workout?.movements ?? []).map((m) => m.name))],
      worldwide: finite(e.result?.worldwide_percentile),
      logged: false,
    });
  }
  const catalogById = new Map(catalog.map((w) => [w.competition_workout_id, w]));
  const newestFirst = [...logged].sort((a, b) => (b.performed_at ?? "").localeCompare(a.performed_at ?? ""));
  for (const row of newestFirst) {
    if (byId.has(row.competition_workout_id)) continue;
    const w = catalogById.get(row.competition_workout_id);
    if (!w) continue;
    byId.set(row.competition_workout_id, {
      stage: w.stage,
      movements: [...new Set(w.movements ?? [])],
      worldwide: finite(row.worldwide_percentile),
      logged: true,
    });
  }
  return [...byId.values()];
}

export function movementsAnswer(
  competed: Tier4AllResultsEntry[],
  logged: LoggedRow[],
  catalog: CatalogWorkout[],
): MovementsAnswer {
  const byStage = new Map<string, Map<string, Workout[]>>();
  const names = new Set<string>();
  for (const w of workoutsOf(competed, logged, catalog)) {
    for (const name of w.movements) {
      names.add(name);
      const stage = byStage.get(w.stage) ?? new Map<string, Workout[]>();
      byStage.set(w.stage, stage);
      stage.set(name, [...(stage.get(name) ?? []), w]);
    }
  }
  const stages = [
    ...LEVEL_ORDER.filter((s) => byStage.has(s)),
    ...[...byStage.keys()].filter((s) => !LEVEL_ORDER.includes(s)),
  ];
  const levels = stages.map((stage): MovementLevel => {
    const rows = [...byStage.get(stage)!.entries()].map(([name, ws]) => {
      const placed = ws.map((w) => w.worldwide).filter((p): p is number => p != null);
      const average = placed.length >= MIN_WORKOUTS_FOR_READ
        ? placed.reduce((a, b) => a + b, 0) / placed.length
        : null;
      const row: MovementRow = {
        name,
        workouts: ws.length,
        worldwide_percentile: average == null ? null : Math.round(average),
        band: average == null ? null : bandOf(average),
        logged: ws.every((w) => w.logged),
      };
      return { row, average };
    });
    const byName = (a: { row: MovementRow }, b: { row: MovementRow }) => a.row.name.localeCompare(b.row.name);
    const weakest = [...rows].sort((a, b) =>
      (a.average ?? Number.POSITIVE_INFINITY) - (b.average ?? Number.POSITIVE_INFINITY) ||
      b.row.workouts - a.row.workouts || byName(a, b));
    const frequent = [...rows].sort((a, b) => b.row.workouts - a.row.workouts || byName(a, b));
    return { stage, weakest_first: weakest.map((r) => r.row), by_frequency: frequent.map((r) => r.row) };
  });
  return { movement_count: names.size, min_workouts_for_read: MIN_WORKOUTS_FOR_READ, levels };
}
