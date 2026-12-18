/**
 * What the competition-workouts function sends the Workouts tab. No imports,
 * so the page can read the types too. The page fills in its own entry and
 * workout-list row types.
 */
export interface WorkoutsSeason {
  year: number;
  /** One line for the collapsed season, e.g. "Open 5 · 99 · QF 3 · 88". */
  summary: string;
}

export interface WorkoutsMovement {
  name: string;
  family: string;
  /** How many of the member's workouts include it. */
  workouts: number;
}

export interface WorkoutsLibrary<CatalogRow> {
  /** Every competition workout the member can see: one row per workout. */
  workouts: CatalogRow[];
  total: number;
  done: number;
  /** "12 of 339 workouts done · 4%"; null when none are done. */
  done_line: string | null;
  seasons: WorkoutsSeason[];
}

export interface WorkoutsAnswer<Entry, CatalogRow> {
  /** Every result the member has: official ones and ones they logged. */
  entries: Entry[];
  /** Workouts they have a result for (a workout done twice counts once). */
  total: number;
  /** Results they logged by hand. */
  logged: number;
  seasons: WorkoutsSeason[];
  movements: WorkoutsMovement[];
  /** null when the workout list could not be read just now. */
  library: WorkoutsLibrary<CatalogRow> | null;
}
