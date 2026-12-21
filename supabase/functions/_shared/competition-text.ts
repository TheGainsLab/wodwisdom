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

// ── Every figure is sent under a name that says what it is ──────────────────
// The competition service's own definitions are in
// docs/competition_service_field_definitions.md (owner, 2026-12-18). Three of
// its fields have a name that does not say which percentile they are; they
// are renamed here before any AI reads them, and the definitions go at the
// top of the text, in one wording for every reader.

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** One field under a clearer name; the rest as sent. */
function renamed(v: unknown, from: string, to: string): Obj {
  const out: Obj = {};
  for (const [k, val] of Object.entries(obj(v))) out[k === from ? to : k] = val;
  return out;
}
const eachRenamed = (v: unknown, from: string, to: string): Obj =>
  Object.fromEntries(Object.entries(obj(v)).map(([k, cell]) => [k, renamed(cell, from, to)]));
const AVG = ["avg_percentile", "avg_cohort_percentile"] as const;

/** What each figure in the linked history is. The service's definitions. */
export const COMPETITION_DEFINITIONS = [
  "WHAT THE FIGURES ARE (the competition service's own definitions):",
  "- Only Rx results are counted. Percentiles run 0 to 100; higher is better.",
  "- worldwide percentile: against everyone of the athlete's gender on that workout. worldwide_n is the size of that field.",
  "- cohort percentile: against the athlete's own gender and age division on that workout. cohort_n is the size of that field. A cohort percentile is never a worldwide one.",
  "- avg_cohort_percentile: the average cohort percentile over the workouts counted beside it.",
  "- exposures / n_workouts: how many of the athlete's competition workouts are counted.",
  "- rank_in_division: the official rank on that workout within the division (men or women).",
  "- overall_competitive_tier: the highest stage ever reached (open_only, qualifier, regionals, games_athlete).",
  "- latest_season_cohort_percentile: the cohort percentile in the most recent season.",
  "- trend.direction: improving (+5 percentile points a year or more), declining (-5 or less), plateau, or new (fewer than 2 seasons).",
  "- consistency: the spread (standard deviation) of percentiles across the latest season's workouts. Lower is steadier.",
  "- time domain: short is under 8 minutes, medium 8 to 15, long 15 or more.",
  "- character tags: short_sprint, medium_duration, long_duration by workout length; heavy_load is a heaviest barbell of at least 185 lb (men) or 130 lb (women).",
  "- stimulus_breakdown: lifetime average percentile by workout type (time_domain, modality, load_class, skill_gated, overall). Modality M is monostructural, G gymnastics, W weightlifting.",
  "- closable_gaps: workout types where the athlete scores below their own overall level, biggest first. gap_vs_overall_pp is the overall percentile minus that type's, in points.",
  "- stage_progression: the farthest stage reached each season, and that season's overall cohort percentile.",
  "- movement_competency gap_signal (likely_has, likely_lacking, inconclusive, thin_evidence, no_data): read from how the athlete PLACED on workouts with that movement, not from reps anyone saw them do.",
  "- power: watts and watts per kg for the athlete's results, the same figures their Power screen shows. basis says what each figure is worked out at: 'at your bodyweight' is the service's work rescaled to the bodyweight on the athlete's profile; 'at standard body mass' is the service's figure at 84 kg (men) or 64 kg (women), used when no bodyweight is on file or a result cannot be rescaled; 'as logged' is a workout the athlete logged themselves, at the bodyweight on file that day. service_ranks are the competition service's: a power cohort_percentile is the average cohort percentile across the same results.",
].join("\n");

/** Pure: the linked history as sent, without who the athlete is, with the
 *  three vague field names made clear and the two long lists cut. */
export function namedCompetitionFigures(bundle: Tier4Bundle): Obj {
  return {
    competition_summary: renamed(bundle.competition_summary, "latest_percentile", "latest_season_cohort_percentile"),
    movement_affinity: list(bundle.movement_affinity).slice(0, COMPETITION_TEXT_LIMIT).map((g) => ({
      ...renamed(g, ...AVG),
      by_stage: eachRenamed(obj(g).by_stage, ...AVG),
      by_movement: eachRenamed(obj(g).by_movement, ...AVG),
    })),
    character_affinity: list(bundle.character_affinity).map((c) => renamed(c, ...AVG)),
    fitness_signature: bundle.fitness_signature ?? null,
    movement_competency: bundle.movement_competency ?? null,
    // The figures the member's screens show (member-record.ts works them
    // out once); the service's wattages at its standard mass are not sent.
    power: bundle.power_shown ?? null,
    recent_results: list(bundle.recent_raw_results).slice(0, COMPETITION_TEXT_LIMIT).map((r) =>
      renamed(renamed(r, "percentile", "cohort_percentile"), "rank", "rank_in_division")),
  };
}

/**
 * Pure: the member's REAL competition data (Open / Quarterfinals / Games
 * results, movement affinities, fitness signature, power profile) as trimmed
 * JSON under the service's definitions. JSON (not prose) keeps it accurate:
 * the model cites only what is here.
 */
export function competitionHistoryText(bundle: Tier4Bundle): string {
  const affinity = bundle.movement_affinity ?? [];
  const recent = bundle.recent_raw_results ?? [];
  const shown = (n: number) => `the first ${Math.min(n, COMPETITION_TEXT_LIMIT)} of ${n}`;
  return (
    "LINKED COMPETITION HISTORY — the athlete's REAL CrossFit competition data " +
    "(Open / Quarterfinals / Games results, movement affinities, fitness signature, " +
    "and power profile). " +
    `Shown here: ${shown(recent.length)} results of the latest season, newest first, and ${shown(affinity.length)} movement categories. ` +
    "What is not shown is not known here.\n" +
    COMPETITION_DEFINITIONS + "\n" +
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
  "programming question with SPECIFIC evidence — cite real results, percentiles and movements. " +
  "Whenever you state a percentile, say which it is: 'worldwide' for a worldwide percentile, 'in your age division' for a cohort percentile. Never call a cohort percentile worldwide, and never state one without saying which. " +
  "A gap_signal is a read from placements: say the results suggest it, never that the athlete has or lacks the movement. " +
  "Each power figure states its basis: say the basis when you cite one, and never give one as an exact " +
  "prescription. Never invent results beyond what is provided there. " +
  "A workout they logged themselves was done outside competition: say so when you cite one, and never present it as an official result. Its second percentile is their age group's. " +
  "When it says their linked results could not be read just now, tell the athlete that if they ask about them, and state no linked result.";
