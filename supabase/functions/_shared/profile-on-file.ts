/**
 * profile-on-file.ts — the athlete's saved profile, as one compact labelled
 * block for the coach's context.
 *
 * Why (2026-11-23): in general chat the coach could not see session length,
 * equipment, the avoid list, the signup answers or height; equipment and the
 * avoid list reached it only inside a program day's edit context, and nothing
 * at all reached the Engine day chat. Asked "what do you have on file for
 * me?" it could only guess. This block rides in EVERY chat (general, program
 * day, Engine day), built from the same columns the program generator reads.
 *
 * Compact on purpose: one line per setting, empty things left out, no raw
 * JSON. Pure — the caller selects the row.
 */

import { computeMergedAvoidance } from "./build-writer-payload.ts";
import { ALL_EQUIPMENT_KEYS } from "./tier-status.ts";
import { equipmentLabel } from "./equipment-labels.ts";
import { goalForPrompt } from "./goal-text.ts";

/** What the generator uses when the profile holds no session length. */
const DEFAULT_SESSION_LENGTH_MINUTES = 60;


/** The athlete_profiles columns this block reads. The chat's profile select
 *  must name every one (checked by profile-on-file_test.ts). */
export const PROFILE_ON_FILE_COLUMNS = [
  "days_per_week", "session_length_minutes", "units", "height", "bodyweight", "goal", "engine_goal",
  "engine_program_version", "injuries_constraints", "equipment", "coaching_intake", "coaching_intake_raw",
] as const;

export interface OnFileProfile {
  days_per_week?: number | null;
  session_length_minutes?: number | null;
  units?: string | null;
  height?: number | null;
  bodyweight?: number | null;
  goal?: string | null;
  engine_goal?: string | null;
  engine_program_version?: string | null;
  injuries_constraints?: string | null;
  equipment?: Record<string, unknown> | null;
  coaching_intake?: unknown;
  coaching_intake_raw?: unknown;
}

/** The profile page's wording for each signup question still stored. */
const INTAKE_QUESTION_LABELS: Record<string, string> = {
  anything_else: "Anything else we should know?",
};

const words = (key: string) => key.replace(/_/g, " ");
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** The extracted signup facts as "section, field: value" phrases — only the
 *  fields that hold something (no nulls, no empty lists, no version stamp). */
export function flattenIntake(intake: unknown): string[] {
  const out: string[] = [];
  if (!intake || typeof intake !== "object") return out;
  const say = (label: string, v: unknown) => {
    if (v == null) return;
    if (typeof v === "string") { if (v.trim()) out.push(`${label}: ${oneLine(v)}`); return; }
    if (typeof v === "boolean") { out.push(`${label}: ${v ? "yes" : "no"}`); return; }
    if (typeof v === "number") { out.push(`${label}: ${v}`); return; }
    if (Array.isArray(v)) {
      const items = v.filter((x) => typeof x === "string" && x.trim()).map((x) => oneLine(x as string));
      if (items.length > 0) out.push(`${label}: ${items.join(", ")}`);
    }
  };
  for (const [section, value] of Object.entries(intake as Record<string, unknown>)) {
    if (section === "coaching_intake_version") continue;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const [field, v] of Object.entries(value as Record<string, unknown>)) say(`${words(section)}, ${words(field)}`, v);
    } else {
      say(words(section), value);
    }
  }
  return out;
}

/** The athlete_profiles columns the single member-profile block reads. */
export const MEMBER_PROFILE_BLOCK_COLUMNS = [
  ...PROFILE_ON_FILE_COLUMNS, "age", "gender", "lifts", "skills", "conditioning",
] as const;

export interface MemberProfileRow extends OnFileProfile {
  age?: number | null;
  gender?: string | null;
  lifts?: Record<string, unknown> | null;
  skills?: Record<string, unknown> | null;
  conditioning?: Record<string, unknown> | null;
}

/**
 * THE member's profile, as words: the one text every AI that is told about a
 * member's profile reads (founder, 2026-12-06: "I just want one single source
 * of information"). Laid out as the intake is: Tier 1 Basics, Tier 2 Your
 * Numbers, Tier 3 Goals & Schedule (2026-12-04). Each fact is said once.
 * Everything in it is an intake answer or worked out from one (the movements
 * that need equipment they don't have).
 *
 * FACTS ONLY. It holds no instruction to any reader: what a reader is to do
 * with it is said in that reader's own instructions (the chat's
 * MEMBER_PROFILE_RULES below, the writers' reading lines in writer-rules.ts).
 * It is the same text whoever reads it. "" when there is no profile row.
 *
 * `tiers` leaves whole tiers out for a reader that is not given them (the
 * evaluation reads the first two only). The tiers it keeps are word for word
 * the same.
 */
/**
 * The member's two goals, as every reader is given them (owner, 2026-12-17):
 * the profile's goal and the Engine's own goal are separate goals, neither is
 * copied into the other, and the coach, the program writer and the Engine's
 * sequencer are all given both, in these words. Until then the profile page
 * copied one over the other, the sequencer read only the Engine goal and the
 * writer only the profile's.
 */
export function goalLines(p: { goal?: string | null; engine_goal?: string | null }): string[] {
  const goal = goalForPrompt(p.goal);
  const engineGoal = goalForPrompt(p.engine_goal);
  return [
    `Goal (whole, their words): ${goal ? JSON.stringify(goal) : "none saved"}`,
    `Engine goal (whole, their words): ${engineGoal ? JSON.stringify(engineGoal) : "none saved"}`,
  ];
}

export function memberProfileText(profile: MemberProfileRow | null | undefined, tiers: readonly number[] = [1, 2, 3]): string {
  if (!profile) return "";
  const p = profile;
  const u = p.units === "kg" ? "kg" : "lbs";
  const t1: string[] = [];
  const t2: string[] = [];
  const t3: string[] = [];

  // Tier 1 — Basics
  t1.push(`Age: ${p.age != null && p.age > 0 ? p.age : "not set"} · Gender: ${p.gender ? p.gender : "not set"}`);
  t1.push(
    `Height: ${p.height != null && p.height > 0 ? `${p.height} ${u === "kg" ? "cm" : "in"}` : "not set"}` +
    ` · Bodyweight: ${p.bodyweight != null && p.bodyweight > 0 ? `${p.bodyweight} ${u}` : "not set"}` +
    ` · Units: ${u}`,
  );

  // Tier 2 — Your Numbers
  const lifts = Object.entries(p.lifts ?? {})
    .filter(([, v]) => typeof v === "number" && v > 0)
    .map(([k, v]) => `${words(k)} ${v} ${u}`);
  t2.push(`1RM lifts: ${lifts.length > 0 ? lifts.join(", ") : "none saved"}`);
  const skills = Object.entries(p.skills ?? {}).filter(([, v]) => typeof v === "string" && v.trim() !== "") as [string, string][];
  if (skills.length === 0) {
    t2.push("Skills: none saved");
  } else {
    // One line per rating, each with its count, so no reader has to count a long list.
    t2.push(`Skills rated: ${skills.length}`);
    const ratings = ["advanced", "intermediate", "beginner"];
    for (const [, v] of skills) if (v !== "none" && !ratings.includes(v)) ratings.push(v);
    for (const rating of ratings) {
      const at = skills.filter(([, v]) => v === rating).map(([k]) => words(k));
      if (at.length > 0) t2.push(`Skills at ${rating} (${at.length}): ${at.join(", ")}`);
    }
    const none = skills.filter(([, v]) => v === "none").map(([k]) => words(k));
    if (none.length > 0) {
      t2.push(`Skills marked "none" (${none.length === skills.length ? `all ${none.length}` : none.length}): ${none.join(", ")}`);
    }
  }
  const cond = Object.entries(p.conditioning ?? {})
    .filter(([, v]) => v !== "" && v != null)
    .map(([k, v]) => `${words(k)}: ${v}`);
  t2.push(`Conditioning benchmarks: ${cond.length > 0 ? cond.join(", ") : "none saved"}`);

  // Tier 3 — Goals & Schedule
  t3.push(
    `Days per week (AI Programming): ${p.days_per_week != null ? p.days_per_week : "not set"} · ` +
    (p.session_length_minutes != null
      ? `Session length: ${p.session_length_minutes} minutes`
      : `Session length: ${DEFAULT_SESSION_LENGTH_MINUTES} minutes (none saved; ${DEFAULT_SESSION_LENGTH_MINUTES} is what the program is built to)`),
  );
  t3.push(...goalLines(p));
  const injuryNote = (p.injuries_constraints ?? "").trim();
  t3.push(`Injury note (whole, their words): ${injuryNote ? JSON.stringify(injuryNote) : "none saved"}`);

  const reviewed = Object.keys(p.equipment ?? {}).length > 0;
  const merged = computeMergedAvoidance(p);
  if (!reviewed) {
    t3.push("Equipment: checklist not reviewed yet — treated as having everything on it.");
  } else {
    // The checklist as it is stored: one item per line with its own answer
    // (founder, 2026-12-04). As two comma lists, the coach told a member who
    // has a jump rope that they had none, 8 times in 8.
    t3.push(
      "Equipment checklist, every item on it (YES = they have it, NO = they don't):\n" +
      ALL_EQUIPMENT_KEYS.map((k) => `    ${equipmentLabel(k)}: ${merged.equipment[k] !== false ? "YES" : "NO"}`).join("\n"),
    );
  }
  // Whole list, not a shortened one: this is the only place it is said, and
  // a change to a day has to respect every movement on it.
  const fromEquipment = merged.injuries_structured.do_not_program;
  t3.push(`Movements not to program (they need equipment the member doesn't have): ${fromEquipment.length > 0 ? fromEquipment.join(", ") : "none"}`);

  const raw = p.coaching_intake_raw && typeof p.coaching_intake_raw === "object"
    ? Object.entries(p.coaching_intake_raw as Record<string, unknown>)
      .filter(([, v]) => typeof v === "string" && v.trim() !== "")
      .map(([k, v]) => `${INTAKE_QUESTION_LABELS[k] ?? words(k)} ${JSON.stringify(oneLine(v as string))}`)
    : [];
  const facts = flattenIntake(p.coaching_intake);
  if (raw.length === 0 && facts.length === 0) {
    t3.push("Free-text answers: none saved");
  } else {
    if (raw.length > 0) t3.push(`Free-text answers (their words): ${raw.join(" · ")}`);
    if (facts.length > 0) t3.push(`Noted from those answers: ${facts.join("; ")}`);
  }

  const tier = (title: string, lines: string[]) => `${title}\n${lines.map((l) => `- ${l}`).join("\n")}`;
  return [
    tier("TIER 1 — BASICS", t1),
    tier("TIER 2 — YOUR NUMBERS", t2),
    tier("TIER 3 — GOALS & SCHEDULE", t3),
  ].filter((_, i) => tiers.includes(i + 1)).join("\n");
}

/** What the chat coach is to do with the profile. This used to be written
 *  into the profile text itself, so readers with no chat were given it too. */
export const MEMBER_PROFILE_RULES =
  "\n\nUSING THEIR PROFILE: answer \"what do you have on file\" from THEIR PROFILE; what they tell you in this chat is newer than any line in it. " +
  "Personalize advice when relevant: suggest appropriate weights, scaling options, and progressions based on their current abilities.";

/** The same for the workout briefing, which has no conversation. */
export const MEMBER_PROFILE_RULES_BRIEFING =
  "\nPersonalize advice when relevant: suggest appropriate weights, scaling options, and progressions based on their current abilities.";
