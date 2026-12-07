/**
 * competition-text — a member's official competition history as text, for
 * every AI that is told about a member (member-record-text.ts). Facts only:
 * what a reader does with it is in that reader's instructions.
 */
import type { Tier4Bundle } from "./fetch-tier4-bundle.ts";

/**
 * Pure: the member's REAL competition data (Open / Quarterfinals / Games
 * results, movement affinities, fitness signature, power profile) as trimmed
 * JSON. JSON (not prose) keeps it accurate: the model cites only what is here.
 */
export function competitionHistoryText(bundle: Tier4Bundle): string {
  const compact = {
    identity: bundle.identity,
    competition_summary: bundle.competition_summary,
    movement_affinity: (bundle.movement_affinity ?? []).slice(0, 12),
    character_affinity: bundle.character_affinity ?? [],
    fitness_signature: bundle.fitness_signature ?? null,
    movement_competency: bundle.movement_competency ?? null,
    power_profile: bundle.power_profile ?? null,
    recent_results: (bundle.recent_raw_results ?? []).slice(0, 12),
  };
  return (
    "LINKED COMPETITION HISTORY — the athlete's REAL CrossFit competition data " +
    "(Open / Quarterfinals / Games results, movement affinities, fitness signature, " +
    "and power profile). Power figures use a population body-mass estimate unless the " +
    "athlete's bodyweight is known.\n" +
    JSON.stringify(compact)
  );
}

/** What the Coach does with LINKED COMPETITION HISTORY. */
export const COMPETITION_RULES =
  "\n\nUSING THE LINKED COMPETITION HISTORY: Use it to ground any performance, competition, weakness, or " +
  "programming question with SPECIFIC evidence — cite real placements, percentiles, " +
  "and movements. Treat the power figures as cohort-relative rather than exact " +
  "prescriptions. Never invent results beyond what is provided there.";
