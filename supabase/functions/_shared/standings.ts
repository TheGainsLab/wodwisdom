/**
 * standings.ts — WHERE THEIR NUMBERS STAND: one section of the member's text.
 *
 * Each line sets one of the member's own numbers against a fixed reference
 * standard: one lift against another, a lift against bodyweight, a pace held
 * over distance, the 10-minute bike test against bodyweight. Arithmetic only.
 * What a gap means, and whether it matters, is for the AI that reads it
 * (founder: "I never want code to do judgment. The AI does judgment.").
 *
 * ONE place (founder, 2026-12-09: every reader gets the same lines). Until
 * then the lines were written three times, outside the member's text: in the
 * evaluation's own list, in the planner's "ATHLETE'S LIFTS" block, and in the
 * week writer's. The planner and the week writer were sent the lifting lines
 * only, and no other reader was sent any.
 *
 * Worked out from the profile alone: the first two steps of the intake. A
 * line is written when the member has entered both numbers it needs, and not
 * otherwise. The reference numbers themselves are in athlete-model.ts.
 *
 * FACTS ONLY, and no examples of an athlete (founder, 2026-11-26). Pure.
 */
import { unitsOnFile } from "./units-on-file.ts";
import { buildAthleteModel, normalizeGender, parseTimeSeconds, profileStaticFromRow, type RawProfileRow } from "./athlete-model.ts";

/** The section's heading, wherever it is read. */
export const STANDINGS_TITLE = "WHERE THEIR NUMBERS STAND (each figure against its reference standard; the standards are advanced)";

const LBS_PER_KG = 2.20462;

/** What the bike line is and how coaches read it (founder's scale). It is on
 *  the line itself, so every reader of the member's text has it (2026-12-10).
 *  Until then only the evaluation's instructions said it. */
export const BIKE_LINE_READING =
  "(Their 10-minute air bike calories divided by their bodyweight in pounds. How coaches read it: around 0.9 is good; 1.0 is excellent; above 1.1 is an elite competitor's score; under 0.9 they are working towards it.)";
const words = (key: string) => key.replace(/_to_/g, " ÷ ").replace(/_/g, " ");

interface Standing { value?: number | null; threshold?: number | null; target_estimate?: number | null }

/** One reference comparison as a plain fact. "" when it cannot be stated. */
export function standingLine(key: string, s: Standing | null | undefined, unit: string): string {
  const value = s?.value, standard = s?.threshold;
  if (typeof value !== "number" || typeof standard !== "number" || !(standard > 0)) return "";
  const pct = Math.round((value / standard - 1) * 100);
  // The plain percentage, always (founder, 2026-12-09). Until then anything
  // within 5% read "at the bar": code deciding a small gap did not count.
  // "Standard", not "bar": in a barbell sport "under the bar" reads as the barbell.
  const where = pct === 0 ? "level with the standard" : pct < 0 ? `${-pct}% under the standard` : `${pct}% over the standard`;
  // The value that would meet the standard is given only when they are under
  // it (founder, 2026-12-09). On a line that was over, an AI read the figure
  // as a target for the other lift on the line.
  const target = pct < 0 && typeof s?.target_estimate === "number" ? ` (reached at about ${s.target_estimate} ${unit})` : "";
  return `- ${words(key)}: ${value.toFixed(2)} against a standard of ${standard.toFixed(2)}${target} — ${where}`;
}

/**
 * Pure: the section's lines for one member, from their profile row. "" when
 * no comparison can be made (no profile, or too little entered).
 */
export function standingsText(row: RawProfileRow | null | undefined): string {
  if (!row) return "";
  const profile = profileStaticFromRow(row);
  // From the profile alone: no competition and no training is passed in, so
  // none of their figures are computed.
  const model = buildAthleteModel(profile, null, {});
  // The unit as saved. With none saved, a weight is written without a unit
  // and the bike line, which needs their bodyweight in pounds, is not worked out (D109).
  const saved = unitsOnFile(profile.units);
  const unit = saved ?? "(unit not set)";
  const lines = Object.entries(model.normative as Record<string, Standing>)
    .map(([key, s]) => standingLine(key, s, unit))
    .filter(Boolean);
  // The 10-minute air bike test against bodyweight in pounds (founder,
  // 2026-12-09): 1.00 is the standard, for men and women alike.
  const bikeCalories = profile.conditioning?.["10min_bike_cals"];
  const pounds = saved && typeof profile.bodyweight === "number" && profile.bodyweight > 0
    ? (saved === "kg" ? profile.bodyweight * LBS_PER_KG : profile.bodyweight)
    : null;
  if (typeof bikeCalories === "number" && bikeCalories > 0 && pounds) {
    lines.push(`${standingLine("10_min_bike_calories_to_bodyweight", { value: bikeCalories / pounds, threshold: 1 }, unit)}. ${BIKE_LINE_READING}`);
  }
  // What is left out is said (D94). A saved number the comparisons do not
  // take is named with the reason; so is the group that needs a gender.
  const notes: string[] = [];
  const cap = row.units === "kg" ? 700 : 1500;
  if (!saved && lines.length > 0) notes.push("(No weight unit is saved on the profile, so the figures above carry no unit and the air bike comparison is not stated.)");
  for (const [k, v] of Object.entries((row.lifts ?? {}) as Record<string, unknown>)) {
    if (typeof v === "number" && v > cap) notes.push(`(Their saved ${k.replace(/_/g, " ")} of ${v} ${unit} is above ${cap} ${unit}, the most a comparison takes, and is used in none of them.)`);
  }
  for (const k of ["2k_row", "5k_row", "1_mile_run", "5k_run"]) {
    const v = (row.conditioning as Record<string, unknown> | null | undefined)?.[k];
    if (v != null && String(v).trim() !== "" && parseTimeSeconds(v as string | number) == null) notes.push(`(Their saved ${k.replace(/_/g, " ")} "${String(v).trim()}" could not be read as a time and is used in no comparison.)`);
  }
  if (lines.length > 0 && normalizeGender((row.gender as string | null) ?? null) == null) notes.push("(The comparisons against bodyweight need the gender on the profile set to male or female; they are not stated.)");
  if (lines.length > 0) notes.push("(A comparison is written only when every number it needs is saved on the profile. One that is not written above cannot be stated.)");
  return [...lines, ...notes].join("\n");
}

/** What the chat coach and the briefing are to do with the section. It goes
 *  in their instructions; the section itself holds only the lines. */
export const STANDINGS_RULES_COACH =
  "\n\nUSING WHERE THEIR NUMBERS STAND: the lines are written for you, not for the athlete. The standards are advanced, and being under one is common. " +
  "Say what a line shows in plain words, never as \"a ÷ b\".";
