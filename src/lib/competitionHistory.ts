/**
 * Competition History — types + normalizer for the Tier 4 `all_results` array
 * (programming-profile bundle 1.3.0, fetched via ?include=all_results).
 *
 * The normalizer is a pure transform: it groups the flat `all_results` list
 * into season → stage → workouts, indexes by competition_workout_id, and
 * tags each entry with a couple of derived convenience flags. It does NOT
 * reshape the entry objects themselves — the grid / workout-detail / lens
 * components read `entry.workout.*` and `entry.result.*` directly off the
 * raw shape the API returns.
 */

export type ScoringUnit = 'time' | 'reps' | 'load_lbs' | 'distance';
export type CompetitionStage =
  | 'open'
  | 'quarterfinals'
  | 'semifinals'
  | 'regional'
  | 'games'
  | string;

export interface CompetitionWorkoutMovement {
  name: string;
  family: string;
  position: number;
  equipment: string[];
  mgw_category: string | null;        // "M" | "G" | "W" | "O"
  rounds: number | null;
  reps_total: number | null;
  reps_per_round: number | null;
  reps_scheme: string | null;
  calories: number | null;
  load_lbs: number | null;
  load_descriptor: string | null;
  load_progression: string | null;
  distance_unit: string | null;
  distance_value: number | null;
  variant_tags: string[] | null;
}

export interface CompetitionWorkoutSpec {
  classification: string;
  description: string;
  scoring_unit: ScoringUnit;
  scoring_direction: 'lower_is_better' | 'higher_is_better';
  is_dual_scoring: boolean;
  time_cap_seconds: number | null;
  rep_target: number | null;
  time_domain: { bucket: 'short' | 'medium' | 'long' | string; seconds: number | null };
  movements: CompetitionWorkoutMovement[];
}

export interface CompetitionResult {
  valid: boolean;
  raw_score: number;
  raw_score_text: string | null;
  scoring_unit: ScoringUnit;          // may differ from workout.scoring_unit on dual-scoring: 'time' => finished, 'reps' => capped
  workout_rank: number;
  cohort_percentile: number;
  worldwide_percentile: number;
  cohort_n: number;
  worldwide_n: number;
  // Top-1% (p99) score within the athlete's own gender/division cohort + its
  // unit (may differ from scoring_unit on dual-scoring workouts). Used to
  // estimate the top-1% W/kg per workout (see p99WPerKg). Bundle 1.6.0+.
  cohort_p99_threshold?: number | null;
  cohort_p99_threshold_unit?: ScoringUnit | null;
  // Per-result work/power (bundle 1.7.0). For COMPETED results these are at a
  // population-default mass (body_mass_basis "default_84m_64w"); rescale to the
  // athlete via `joules_bodyweight_component` (see personalizedPower). For
  // LOGGED throwbacks these are already at the athlete's real mass. All nullable.
  joules?: number | null;
  joules_bodyweight_component?: number | null;
  avg_power_watts?: number | null;
  avg_w_per_kg?: number | null;
  body_mass_basis?: string;
}

export interface AllResultsEntry {
  competition_workout_id: string;
  year: number;
  stage: CompetitionStage;
  ordinal: number | null;
  workout_name: string;
  division: number;
  scaled_tier: string;                // "rx" | "scaled" | "foundations" | ...
  workout: CompetitionWorkoutSpec;
  result: CompetitionResult;
  /** 'competed' = official result from the bundle (default); 'logged' = a Try-It
   *  throwback the athlete logged. Bundle entries omit it → treated as competed. */
  source?: 'competed' | 'logged';
  /** Set by the server: false on a result that is listed but is not the one
   *  the figures use for its workout (an official result, or a newer logged
   *  one, is). Left out = counted. */
  counted?: boolean;
}

/** A normalized entry = the raw AllResultsEntry plus a few derived flags. */
export interface CompetitionWorkoutEntry extends AllResultsEntry {
  /** Dual-scoring workout where the athlete finished under the cap (vs capped out). */
  finished_under_cap: boolean;
  /** The score that "ranks" for sorting: finishers above capped on dual-scoring; otherwise just the raw score with its direction. */
  is_finisher_score: boolean;
  /** 'competed' | 'logged' — always set (defaults to 'competed'). */
  source: 'competed' | 'logged';
}

export interface StageGroup {
  stage: CompetitionStage;
  entries: CompetitionWorkoutEntry[]; // ordinal asc; null-ordinal (named, e.g. Games "Mary") last, by name
}

export interface SeasonGroup {
  year: number;
  stages: StageGroup[];               // competition order: open → quarterfinals → semifinals/regional → games
}

export interface NormalizedCompetitionHistory {
  seasons: SeasonGroup[];             // year desc
  byId: Record<string, CompetitionWorkoutEntry>;
  total: number;                      // number of workouts the athlete has a result for
  yearsCompeted: number[];            // desc
  stagesSeen: CompetitionStage[];     // in competition order, only stages the athlete has entries in
}

const STAGE_ORDER: Record<string, number> = {
  open: 1,
  quarterfinals: 2,
  semifinals: 3,
  regional: 3, // pre-2019 name for the same tier
  games: 4,
};

function stageRank(stage: string): number {
  return STAGE_ORDER[stage] ?? 99;
}

/** Competition stages in order — used to pick the "deepest field" (= earliest)
 *  stage when summarising per-stage stats. */
export const STAGE_ORDER_LIST: CompetitionStage[] = ['open', 'quarterfinals', 'semifinals', 'regional', 'games'];

/** Short stage labels for tight summary lines (`Open · QF · Semis · …`). */
export const STAGE_ABBR: Record<string, string> = {
  open: 'Open',
  quarterfinals: 'QF',
  semifinals: 'Semis',
  regional: 'Regionals',
  games: 'Games',
};

function decorate(entry: AllResultsEntry): CompetitionWorkoutEntry {
  const finished_under_cap = entry.workout.is_dual_scoring && entry.result.scoring_unit === 'time';
  return {
    ...entry,
    finished_under_cap,
    is_finisher_score: !entry.workout.is_dual_scoring || finished_under_cap,
    source: entry.source ?? 'competed',
  };
}

/** Order workouts within a stage: numbered (by ordinal asc) first, then named (by name asc). */
function compareWithinStage(a: CompetitionWorkoutEntry, b: CompetitionWorkoutEntry): number {
  const ao = a.ordinal;
  const bo = b.ordinal;
  if (ao != null && bo != null) return ao - bo;
  if (ao != null) return -1;
  if (bo != null) return 1;
  return a.workout_name.localeCompare(b.workout_name);
}

export function normalizeCompetitionHistory(
  allResults: AllResultsEntry[] | undefined | null,
): NormalizedCompetitionHistory {
  const entries = (allResults ?? []).map(decorate);

  // One entry per workout: the one the server counts.
  const byId: Record<string, CompetitionWorkoutEntry> = {};
  for (const e of entries) {
    if (e.counted === false && byId[e.competition_workout_id]) continue;
    byId[e.competition_workout_id] = e;
  }

  // year -> stage -> entries
  const byYear = new Map<number, Map<string, CompetitionWorkoutEntry[]>>();
  for (const e of entries) {
    let stages = byYear.get(e.year);
    if (!stages) { stages = new Map(); byYear.set(e.year, stages); }
    let list = stages.get(e.stage);
    if (!list) { list = []; stages.set(e.stage, list); }
    list.push(e);
  }

  const seasons: SeasonGroup[] = Array.from(byYear.entries())
    .sort(([a], [b]) => b - a) // year desc
    .map(([year, stages]) => ({
      year,
      stages: Array.from(stages.entries())
        .sort(([a], [b]) => stageRank(a) - stageRank(b))
        .map(([stage, list]) => ({
          stage,
          entries: list.slice().sort(compareWithinStage),
        })),
    }));

  const stageSet = new Set<string>();
  for (const e of entries) stageSet.add(e.stage);
  const stagesSeen = Array.from(stageSet).sort((a, b) => stageRank(a) - stageRank(b));

  return {
    seasons,
    byId,
    // Count UNIQUE workouts (byId is keyed by competition_workout_id), not raw
    // entries — so a workout done twice (re-test / official + throwback) counts
    // once. Keeps the headline count consistent with the "X of 339 done" math.
    total: Object.keys(byId).length,
    yearsCompeted: seasons.map((s) => s.year),
    stagesSeen,
  };
}

// ============================================================
// Placement (POST /workouts/{id}/placement) — "where you'd have landed"
// ============================================================

export interface PlacementResult {
  field_size: number;
  worldwide_percentile: number;
  worldwide_rank: number;
  cohort?: {
    age_band: string;
    cohort_size: number;
    cohort_percentile?: number;
    cohort_rank?: number;
    note?: string;
  };
}

// ============================================================
// Catalog (every competition workout) — for the "All"-scope grid
// ============================================================

/** A row from GET /workouts (the catalog list endpoint). Lighter than an
 *  AllResultsEntry — movement names only, no `result`. NOTE: the list endpoint
 *  does not currently expose a division — it returns separate M/W rows per
 *  workout (distinct competition_workout_id, same season/stage/ordinal/name).
 *  `division`/`division_name` are declared optional for when that lands. */
export interface CatalogWorkoutSummary {
  competition_workout_id: string;
  season: number;
  stage: CompetitionStage;
  ordinal: number | null;
  workout_name: string;
  scaled_tier: string;
  movements: string[];
  time_domain: { bucket: string; seconds: number | null } | null;
  scoring: {
    scoring_unit: ScoringUnit;
    scoring_direction: 'lower_is_better' | 'higher_is_better';
    is_dual_scoring: boolean;
    time_cap_seconds: number | null;
  } | null;
  field_size: number | null;
  /**
   * Prose prescription (e.g. "AMRAP 20: ..."). UPSTREAM ASK (Option 1): add
   * `description` to GET /workouts so not-done workouts show instructions, same
   * as done workouts (which get it from the results bundle). Optional/renders
   * only when present, so this is safe before the catalog exposes it.
   */
  description?: string | null;
  /** Not yet returned by GET /workouts; here for when the catalog exposes it. */
  division?: number;          // 1 = Men, 2 = Women (crossfit.competitions.division code)
  division_name?: string;     // "Men" | "Women"
}

export interface CatalogStageGroup {
  stage: CompetitionStage;
  workouts: CatalogWorkoutSummary[]; // ordinal asc; named (null ordinal) last
}
export interface CatalogSeasonGroup {
  season: number;
  stages: CatalogStageGroup[];       // competition order
}
export interface NormalizedCatalog {
  seasons: CatalogSeasonGroup[];     // season desc
  byId: Record<string, CatalogWorkoutSummary>;
  total: number;
}

/**
 * Arrange the server's workout list by season and level for display. The
 * server has already picked one row per workout for this member, and the
 * time-length labels are shown as the competition service sends them.
 */
export function normalizeCatalog(
  workouts: CatalogWorkoutSummary[] | undefined | null,
): NormalizedCatalog {
  const all = workouts ?? [];

  const byId: Record<string, CatalogWorkoutSummary> = {};
  for (const w of all) byId[w.competition_workout_id] = w;

  const byYear = new Map<number, Map<string, CatalogWorkoutSummary[]>>();
  for (const w of all) {
    let stages = byYear.get(w.season);
    if (!stages) { stages = new Map(); byYear.set(w.season, stages); }
    let list = stages.get(w.stage);
    if (!list) { list = []; stages.set(w.stage, list); }
    list.push(w);
  }

  const cmp = (a: CatalogWorkoutSummary, b: CatalogWorkoutSummary): number => {
    if (a.ordinal != null && b.ordinal != null) return a.ordinal - b.ordinal;
    if (a.ordinal != null) return -1;
    if (b.ordinal != null) return 1;
    return a.workout_name.localeCompare(b.workout_name);
  };

  const seasons: CatalogSeasonGroup[] = Array.from(byYear.entries())
    .sort(([a], [b]) => b - a)
    .map(([season, stages]) => ({
      season,
      stages: Array.from(stages.entries())
        .sort(([a], [b]) => stageRank(a) - stageRank(b))
        .map(([stage, list]) => ({ stage, workouts: list.slice().sort(cmp) })),
    }));

  return { seasons, byId, total: all.length };
}

/** Which season years to render collapsed by default — all of them. The user
 *  expands the years they care about (and "Expand all" un-collapses everything).
 *  `seasonsNewestFirst` is the season list in display order (year desc). */
export function initialCollapsedSeasons(seasonsNewestFirst: number[]): Set<number> {
  return new Set(seasonsNewestFirst);
}

export interface WkgBucketStat {
  bucket: 'short' | 'medium' | 'long';
  /** Items in this bucket. */
  n: number;
  /** Items in this bucket that had a usable W/kg. */
  nWithPower: number;
  /** Mean W/kg across the items that had power; null if none did. */
  avgWkg: number | null;
}

/**
 * Catalog movement slug → display name. Handles hyphen- and underscore-
 * separated slugs ("lateral-burpee-over-dumbbell" → "Lateral Burpee Over
 * Dumbbell"). Title-casing matches the canonical `movements` table convention
 * (e.g. "Ghd Sit Up", "Clean And Jerk"), so it reads consistently across the app.
 */
export function prettyMovementName(slug: string): string {
  return slug.replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}
