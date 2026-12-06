/**
 * The copy of the member's profile saved beside an evaluation
 * (profile_evaluations.profile_snapshot): what the profile said when the
 * evaluation was asked for. Made from the member record's profile row.
 */
import type { ProfileRow } from "./member-record.ts";

export function profileSnapshotOf(profile: ProfileRow | null): Record<string, unknown> {
  const p = profile ?? {};
  return {
    lifts: p.lifts || {},
    skills: p.skills || {},
    conditioning: p.conditioning || {},
    equipment: p.equipment || {},
    bodyweight: p.bodyweight ?? null,
    units: p.units || "lbs",
    age: p.age ?? null,
    height: p.height ?? null,
    gender: p.gender ?? null,
    goal: p.goal ?? null,
    self_perception_level: p.self_perception_level ?? null,
    days_per_week: p.days_per_week ?? null,
    session_length_minutes: p.session_length_minutes ?? null,
    injuries_constraints: p.injuries_constraints ?? null,
    competition_athlete_id: p.competition_athlete_id ?? null,
  };
}
