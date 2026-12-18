/**
 * competition-text — what is on file about a member's competition workouts,
 * as text, for every AI that is told about a member (member-record-text.ts).
 * Facts only: what a reader does with it is in that reader's instructions.
 *
 * One text for every reader (stage 6c): the Coach and the program writers are
 * given the same words. Two parts, each present only when there is something
 * to say:
 *   - their linked history, from the competition service;
 *   - the competition workouts they logged themselves.
 * Who the athlete is (name, profile link, competitor id) is not sent to any
 * AI (owner, 2026-12-18, D66).
 */
import type { Tier4Bundle } from "./fetch-tier4-bundle.ts";

/** How many of a list are shown, and of how many. */
export const COMPETITION_TEXT_LIMIT = 12;

/** Said in place of the linked history when the competition service did not
 *  answer for a member who is linked (D64). One wording, here. */
export const LINKED_HISTORY_UNREAD =
  "LINKED COMPETITION HISTORY: this athlete is linked to their official competition results, but they could not be read just now. " +
  "Nothing about those results is known here.";

/**
 * Pure: the member's REAL competition data (Open / Quarterfinals / Games
 * results, movement affinities, fitness signature, power profile) as trimmed
 * JSON. JSON (not prose) keeps it accurate: the model cites only what is here.
 */
export function competitionHistoryText(bundle: Tier4Bundle): string {
  const affinity = bundle.movement_affinity ?? [];
  const recent = bundle.recent_raw_results ?? [];
  const compact = {
    competition_summary: bundle.competition_summary,
    movement_affinity: affinity.slice(0, COMPETITION_TEXT_LIMIT),
    character_affinity: bundle.character_affinity ?? [],
    fitness_signature: bundle.fitness_signature ?? null,
    movement_competency: bundle.movement_competency ?? null,
    power_profile: bundle.power_profile ?? null,
    recent_results: recent.slice(0, COMPETITION_TEXT_LIMIT),
  };
  const shown = (n: number) => `the first ${Math.min(n, COMPETITION_TEXT_LIMIT)} of ${n}`;
  return (
    "LINKED COMPETITION HISTORY — the athlete's REAL CrossFit competition data " +
    "(Open / Quarterfinals / Games results, movement affinities, fitness signature, " +
    "and power profile). Power figures use a population body-mass estimate unless the " +
    "athlete's bodyweight is known. " +
    `Shown here: ${shown(recent.length)} recent results, newest first, and ${shown(affinity.length)} movement-affinity groups. ` +
    "What is not shown is not known here.\n" +
    JSON.stringify(compact)
  );
}

const SCORE_UNIT: Record<string, (v: number) => string> = {
  time: (v) => `${Math.floor(v / 60)}:${String(Math.round(v % 60)).padStart(2, "0")}`,
  reps: (v) => `${v} reps`,
  load_lbs: (v) => `${v} lb`,
  distance: (v) => `${v} m`,
};

const figure = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * Pure: the competition workouts the member logged themselves, one line
 * each, newest first, as stored. A figure that is not stored is said to be
 * not stored; none is worked out here.
 */
export function loggedCompetitionText(rows: ReadonlyArray<Record<string, unknown>>): string {
  if (rows.length === 0) return "";
  const lines = rows.map((r) => {
    const name = typeof r.workout_name === "string" && r.workout_name.trim() ? r.workout_name.trim() : "workout name not stored";
    const movements = Array.isArray(r.movements) && r.movements.length > 0 ? ` (${(r.movements as unknown[]).map(String).join(", ")})` : "";
    const value = figure(r.score_value);
    const write = SCORE_UNIT[String(r.score_type ?? "")];
    const score = value != null && write ? write(value) : "score not stored";
    const capped = r.finished === false ? ", did not finish under the time cap" : "";
    const world = figure(r.worldwide_percentile);
    const cohort = figure(r.cohort_percentile);
    const watts = figure(r.avg_power_watts);
    const parts = [
      `${score}${capped}`,
      world != null ? `worldwide percentile ${world}` : "worldwide percentile not stored",
      ...(cohort != null ? [`age-group percentile ${cohort}`] : []),
      ...(watts != null ? [`average power ${Math.round(watts)} W`] : []),
    ];
    return `- ${String(r.performed_at ?? "date not stored")}: ${name}${movements}: ${parts.join("; ")}`;
  });
  return (
    `COMPETITION WORKOUTS THEY LOGGED THEMSELVES (${rows.length}, newest first). Each is a past competition workout ` +
    "they did on their own, outside competition, and typed in. A percentile is where that score would have placed " +
    "in that competition's field.\n" +
    lines.join("\n")
  );
}

/** What the Coach does with THEIR COMPETITION HISTORY. */
export const COMPETITION_RULES =
  "\n\nUSING THEIR COMPETITION HISTORY: Use it to ground any performance, competition, weakness, or " +
  "programming question with SPECIFIC evidence — cite real placements, percentiles, " +
  "and movements. Treat the power figures as cohort-relative rather than exact " +
  "prescriptions. Never invent results beyond what is provided there. " +
  "A workout they logged themselves was done outside competition: say so when you cite one, and never present it as an official result. " +
  "When it says their linked results could not be read just now, tell the athlete that if they ask about them, and state no linked result.";
