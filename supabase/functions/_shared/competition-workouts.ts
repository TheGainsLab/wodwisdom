/**
 * The Workouts tab of a member's competition history, worked out here and
 * only shown by the page (stage 6d-2).
 *
 *   - every result they have: official ones as the competition service sends
 *     them, and ones they logged by hand, which take their year, level, name,
 *     movements and time length from the service's workout list every time
 *     (owner, D86)
 *   - one line per season: per level, how many workouts and their average
 *     WORLDWIDE percentile (owner, D72: worldwide only, no fallback)
 *   - how many of their workouts include each movement
 *   - the whole workout library: one row per workout, how many they have done,
 *     and the same season line with done / total
 *
 * Where a figure needs one result per workout, the official result is used
 * when they competed, otherwise their newest logged result. Every result is
 * still listed. Filters only hide rows on the page, which counts the rows it
 * is showing (owner, D87).
 */
import type { Tier4AllResultsEntry } from "./fetch-tier4-bundle.ts";
import type { WorkoutsAnswer, WorkoutsLibrary, WorkoutsMovement, WorkoutsSeason } from "./competition-workouts-answer.ts";
export type { WorkoutsAnswer, WorkoutsLibrary, WorkoutsMovement, WorkoutsSeason } from "./competition-workouts-answer.ts";

export interface WorkoutsLoggedRow {
  competition_workout_id: string;
  worldwide_percentile: number | null;
  worldwide_rank: number | null;
  field_size: number | null;
  avg_power_watts: number | null;
  avg_w_per_kg: number | null;
  performed_at: string | null;
  score_value?: number | null;
  score_type?: string | null;
  cohort_percentile?: number | null;
  cohort_size?: number | null;
  joules?: number | null;
}

export interface WorkoutsCatalogRow {
  competition_workout_id: string;
  season: number;
  stage: string;
  ordinal: number | null;
  workout_name: string;
  scaled_tier: string;
  movements: string[] | null;
  time_domain: { bucket: string; seconds: number | null } | null;
  scoring: {
    scoring_unit: string;
    scoring_direction: string;
    is_dual_scoring: boolean;
    time_cap_seconds: number | null;
  } | null;
  division?: number;
  [more: string]: unknown;
}

export type WorkoutsEntry = Omit<Tier4AllResultsEntry, "workout" | "result"> & {
  workout: Record<string, unknown> & { time_domain?: { bucket?: string | null } | null; movements: Array<{ name: string; family: string }> };
  result: Record<string, unknown> & { worldwide_percentile: number | null };
  source: "competed" | "logged";
  /** The one result for this workout that the figures use. */
  counted: boolean;
};

const STAGE_ORDER: Record<string, number> = { open: 1, quarterfinals: 2, semifinals: 3, regional: 3, games: 4 };
const STAGE_SHORT: Record<string, string> = { open: "Open", quarterfinals: "QF", semifinals: "Semis", regional: "Regionals", games: "Games" };
const stageRank = (s: string) => STAGE_ORDER[s] ?? 99;
const finite = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const mean = (v: number[]): number | null => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);
const averageWords = (v: number[]): string => {
  const m = mean(v);
  return m == null ? "" : ` · ${Math.round(m)}`;
};

function loggedEntry(row: WorkoutsLoggedRow, w: WorkoutsCatalogRow): WorkoutsEntry {
  return {
    competition_workout_id: row.competition_workout_id,
    year: w.season,
    stage: w.stage,
    ordinal: w.ordinal,
    workout_name: w.workout_name,
    division: w.division ?? 0,
    scaled_tier: w.scaled_tier,
    source: "logged",
    counted: false,
    workout: {
      classification: "",
      description: "",
      scoring_unit: w.scoring?.scoring_unit ?? row.score_type ?? null,
      scoring_direction: w.scoring?.scoring_direction ?? "higher_is_better",
      is_dual_scoring: w.scoring?.is_dual_scoring ?? false,
      time_cap_seconds: w.scoring?.time_cap_seconds ?? null,
      rep_target: null,
      time_domain: w.time_domain ?? { bucket: "", seconds: null },
      // The workout list carries movement names only.
      movements: (w.movements ?? []).map((name, i) => ({
        name, family: name, position: i, equipment: [], mgw_category: null,
        rounds: null, reps_total: null, reps_per_round: null, reps_scheme: null,
        calories: null, load_lbs: null, load_descriptor: null, load_progression: null,
        distance_unit: null, distance_value: null, variant_tags: null,
      })),
    },
    result: {
      valid: true,
      raw_score: row.score_value ?? null,
      raw_score_text: null,
      scoring_unit: row.score_type ?? null,
      workout_rank: row.worldwide_rank ?? 0,
      cohort_percentile: finite(row.cohort_percentile),
      worldwide_percentile: finite(row.worldwide_percentile),
      cohort_n: row.cohort_size ?? 0,
      worldwide_n: row.field_size ?? 0,
      // A logged result's power is already at the member's own body weight.
      joules: row.joules ?? null,
      avg_power_watts: row.avg_power_watts,
      avg_w_per_kg: row.avg_w_per_kg,
      body_mass_basis: "athlete",
    },
  } as WorkoutsEntry;
}

/** One row per workout: the member's field when the list says which field a
 *  row is for, then the row they have a result for, then rx, then the first. */
export function libraryRows(catalog: WorkoutsCatalogRow[], haveIds: Set<string>, division: number | null): WorkoutsCatalogRow[] {
  let rows = catalog;
  if (division != null && rows.some((w) => w.division != null)) {
    rows = rows.filter((w) => w.division == null || w.division === division);
  }
  const groups = new Map<string, WorkoutsCatalogRow[]>();
  for (const w of rows) {
    const key = `${w.season}|${w.stage}|${w.ordinal != null ? `o${w.ordinal}` : `n${w.workout_name}`}`;
    const g = groups.get(key);
    if (g) g.push(w); else groups.set(key, [w]);
  }
  return [...groups.values()].map((g) =>
    g.find((w) => haveIds.has(w.competition_workout_id)) ?? g.find((w) => w.scaled_tier === "rx") ?? g[0]
  );
}

export function workoutsAnswer(
  competed: Tier4AllResultsEntry[],
  logged: WorkoutsLoggedRow[],
  /** null: the workout list could not be read. */
  catalog: WorkoutsCatalogRow[] | null,
  division: number | null,
): WorkoutsAnswer<WorkoutsEntry, WorkoutsCatalogRow> {
  const counted = new Map<string, WorkoutsEntry>();
  const entries: WorkoutsEntry[] = [];
  for (const e of competed) {
    const entry = {
      ...e,
      result: { ...e.result, worldwide_percentile: finite(e.result?.worldwide_percentile), cohort_percentile: finite(e.result?.cohort_percentile) },
      source: "competed",
      counted: !counted.has(e.competition_workout_id),
    } as unknown as WorkoutsEntry;
    if (entry.counted) counted.set(e.competition_workout_id, entry);
    entries.push(entry);
  }
  const catalogById = new Map((catalog ?? []).map((w) => [w.competition_workout_id, w]));
  const newestFirst = [...logged].sort((a, b) => (b.performed_at ?? "").localeCompare(a.performed_at ?? ""));
  let loggedShown = 0;
  for (const row of newestFirst) {
    const w = catalogById.get(row.competition_workout_id);
    if (!w) continue;
    const entry = loggedEntry(row, w);
    if (!counted.has(entry.competition_workout_id)) { entry.counted = true; counted.set(entry.competition_workout_id, entry); }
    entries.push(entry);
    loggedShown++;
  }

  const one = [...counted.values()];
  const worldwideOf = (list: WorkoutsEntry[]) => list.map((e) => e.result.worldwide_percentile).filter((p): p is number => p != null);

  const years = [...new Set(one.map((e) => e.year))].sort((a, b) => b - a);
  const seasons: WorkoutsSeason[] = years.map((year) => {
    const inYear = one.filter((e) => e.year === year);
    const stages = [...new Set(inYear.map((e) => e.stage))].sort((a, b) => stageRank(a) - stageRank(b));
    return {
      year,
      summary: stages.map((stage) => {
        const inStage = inYear.filter((e) => e.stage === stage);
        return `${STAGE_SHORT[stage] ?? stage} ${inStage.length}${averageWords(worldwideOf(inStage))}`;
      }).join(" · "),
    };
  });

  const byMovement = new Map<string, WorkoutsMovement>();
  for (const e of one) {
    for (const name of new Set(e.workout.movements.map((m) => m.name))) {
      const family = e.workout.movements.find((m) => m.name === name)!.family;
      const rec = byMovement.get(name);
      if (rec) rec.workouts++; else byMovement.set(name, { name, family, workouts: 1 });
    }
  }
  const movements = [...byMovement.values()].sort((a, b) => b.workouts - a.workouts || a.name.localeCompare(b.name));

  let library: WorkoutsLibrary<WorkoutsCatalogRow> | null = null;
  if (catalog) {
    const rows = libraryRows(catalog, new Set(counted.keys()), division);
    const done = rows.filter((w) => counted.has(w.competition_workout_id));
    const libraryYears = [...new Set(rows.map((w) => w.season))].sort((a, b) => b - a);
    library = {
      workouts: rows,
      total: rows.length,
      done: done.length,
      done_line: done.length > 0 && rows.length > 0
        ? `${done.length} of ${rows.length} workouts done · ${Math.round((done.length / rows.length) * 100)}%`
        : null,
      seasons: libraryYears.map((year) => {
        const inYear = rows.filter((w) => w.season === year);
        const stages = [...new Set(inYear.map((w) => w.stage))].sort((a, b) => stageRank(a) - stageRank(b));
        const parts: string[] = [];
        for (const stage of stages) {
          const inStage = inYear.filter((w) => w.stage === stage);
          const have = inStage.map((w) => counted.get(w.competition_workout_id)).filter((e): e is WorkoutsEntry => !!e);
          if (have.length === 0) continue;
          parts.push(`${STAGE_SHORT[stage] ?? stage} ${have.length}/${inStage.length}${averageWords(worldwideOf(have))}`);
        }
        return { year, summary: parts.length > 0 ? parts.join(" · ") : `0/${inYear.length}` };
      }),
    };
  }

  return { entries, total: one.length, logged: loggedShown, seasons, movements, library };
}
