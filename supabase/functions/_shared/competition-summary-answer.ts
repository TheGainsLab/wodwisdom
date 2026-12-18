/**
 * The shape of the Summary tab's answer (competition-summary), with no
 * imports, so the page can use the same definition as the server.
 */
export interface SummaryCell { percentile: number | null; workouts: number }
export interface SummaryGridRow { key: "all" | "barbell" | "no_barbell"; label: string; cells: SummaryCell[] }
export interface SummarySkill {
  skill: string;
  percentile: number;
  workouts: number;
  /** Against the member's overall: whole points, negative when the skill costs them. */
  difference: number;
  cost: "costly" | "mild" | null;
  results: Array<{ label: string; percentile: number }>;
}
export interface SummaryBest {
  competition_workout_id: string;
  label: string;
  score: string;
  /** "12th of 40,000" when the field size is known, otherwise "88th percentile". */
  finish: string;
  logged: boolean;
}
export interface SummaryAnswer {
  total_workouts: number;
  /** Workouts in the grid: a worldwide percentile and a time length. */
  grid_workouts: number;
  /** short, medium, long, all. */
  columns: string[];
  grid: SummaryGridRow[];
  /** Which of short / medium / long (0, 1, 2) is marked as the weakest, or null. */
  weakest_column: number | null;
  skills: SummarySkill[];
  best: SummaryBest[];
}
