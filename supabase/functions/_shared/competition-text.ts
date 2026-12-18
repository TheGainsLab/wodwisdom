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

// ── Only figures with a clear name are sent (owner, 2026-12-18) ─────────────
// The competition service sends three kinds of percentile: one named
// worldwide, one named cohort whose group our code has no definition of, and
// many with no name at all (avg_percentile, latest_percentile, percentile).
// Only the worldwide one is sent to an AI. Everything worked out from the
// others (trends, gaps, consistency, gap signals) is left out with them. When
// the service sends a new figure with a clear definition, it is added here by
// name.

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** The named fields of an object that are there; nothing else. */
function pick(v: unknown, names: readonly string[]): Obj {
  const from = obj(v);
  const out: Obj = {};
  for (const n of names) if (from[n] !== undefined) out[n] = from[n];
  return out;
}
/** Each entry of a keyed object, cut down to its named fields. */
function pickEach(v: unknown, names: readonly string[]): Obj {
  return Object.fromEntries(Object.entries(obj(v)).map(([k, cell]) => [k, pick(cell, names)]));
}
/** A keyed object of {exposures, …} entries as key → how many times. */
function exposuresOf(v: unknown): Obj {
  return Object.fromEntries(Object.entries(obj(v)).map(([k, cell]) => [k, obj(cell).exposures ?? null]));
}

const POWER_CELL = ["n_results", "avg_power_watts", "avg_w_per_kg"] as const;
const SIGNATURE_CELL = ["n_workouts", "worldwide_percentile"] as const;

/** Pure: the linked history cut down to the figures with a clear name. */
export function namedCompetitionFigures(bundle: Tier4Bundle): Obj {
  const signature = obj(bundle.fitness_signature);
  const power = obj(bundle.power_profile);
  return {
    competition_summary: pick(bundle.competition_summary, ["overall_competitive_tier", "seasons_competed"]),
    // How many times each movement group and movement has come up.
    movement_exposures: list(bundle.movement_affinity).slice(0, COMPETITION_TEXT_LIMIT).map((g) => ({
      category: obj(g).category ?? null,
      exposures: obj(g).exposures ?? null,
      by_stage: exposuresOf(obj(g).by_stage),
      by_movement: exposuresOf(obj(g).by_movement),
    })),
    workout_type_exposures: list(bundle.character_affinity).map((c) => pick(c, ["tag", "exposures"])),
    worldwide_percentile_by_workout_type: bundle.fitness_signature
      ? Object.fromEntries(Object.entries(obj(signature.stimulus_breakdown)).map(([dimension, cells]) => [dimension, pickEach(cells, SIGNATURE_CELL)]))
      : null,
    stage_reached_by_season: list(signature.stage_progression).map((s) => pick(s, ["season", "highest_stage_reached"])),
    power_profile: bundle.power_profile
      ? {
        body_mass_basis: power.body_mass_basis ?? null,
        overall: pick(power.overall, POWER_CELL),
        by_modality: pickEach(power.by_modality, POWER_CELL),
        by_time_domain: pickEach(power.by_time_domain, POWER_CELL),
        peak_power_result: pick(power.peak_power_result, ["workout_name", "season", "stage", "avg_power_watts", "avg_w_per_kg"]),
        watts_trend: pick(power.watts_trend, ["from_year", "to_year", "direction", "slope_watts_per_year", "confidence", "n_results_basis"]),
      }
      : null,
    recent_results: list(bundle.recent_raw_results).slice(0, COMPETITION_TEXT_LIMIT).map((r) =>
      pick(r, ["workout_label", "stage", "movements", "time_domain", "raw_score", "scoring_unit", "worldwide_percentile", "worldwide_n"])),
  };
}

/**
 * Pure: the member's REAL competition data (Open / Quarterfinals / Games
 * results, how often each movement has come up, worldwide percentiles by
 * workout type, power profile) as trimmed JSON. JSON (not prose) keeps it
 * accurate: the model cites only what is here.
 */
export function competitionHistoryText(bundle: Tier4Bundle): string {
  const affinity = bundle.movement_affinity ?? [];
  const recent = bundle.recent_raw_results ?? [];
  const shown = (n: number) => `the first ${Math.min(n, COMPETITION_TEXT_LIMIT)} of ${n}`;
  return (
    "LINKED COMPETITION HISTORY — the athlete's REAL CrossFit competition data " +
    "(Open / Quarterfinals / Games results, how often each movement has come up, worldwide percentiles by workout type, " +
    "and power profile). Every percentile here is worldwide: against the whole worldwide field (worldwide_n athletes for a result). " +
    "No other percentile is on file here. An exposure is one competition workout that contained the movement. " +
    "Power figures use a population body-mass estimate unless the athlete's bodyweight is known. " +
    `Shown here: ${shown(recent.length)} recent results, newest first, and ${shown(affinity.length)} movement groups. ` +
    "What is not shown is not known here.\n" +
    JSON.stringify(namedCompetitionFigures(bundle))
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
  "programming question with SPECIFIC evidence — cite real results, worldwide percentiles, " +
  "and movements. A percentile from their linked results is worldwide: always call it worldwide. A workout they logged themselves may also carry an age-group percentile: call that one age-group. " +
  "The power figures are worked out at a default body mass: never give one as an exact " +
  "prescription. Never invent results beyond what is provided there. " +
  "A workout they logged themselves was done outside competition: say so when you cite one, and never present it as an official result. " +
  "When it says their linked results could not be read just now, tell the athlete that if they ask about them, and state no linked result.";
