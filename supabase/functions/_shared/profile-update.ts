/**
 * Chat → profile Apply: the coach proposes a profile diff, the athlete taps
 * Apply. Shared by the chat fn (tool definition + validation + the prompt
 * addendum) and apply-profile-update (the resolver).
 *
 * SCOPE: days_per_week, and from 2026-12-05 the goal and the injury note as
 * the member's own boxes: the coach writes NO text for either. It only asks
 * for the box to be shown (edit_goal / edit_injuries); the card shows what is
 * saved, the member edits it, and what they typed is what is saved. Until
 * then the coach appended a dated line to the goal and rewrote the whole
 * injury note (two rules for the same kind of thing; the appended lines piled
 * up and repeated, and a rewrite could drop what the member had written).
 * From 2026-11-23:
 *   - session_length_minutes (30 to 120 in steps of 15, the profile slider's
 *     values). Before, "I only have 45 minutes" became a sentence in the goal
 *     and the time budget the program is built to never moved;
 *   - equipment, as two lists of checklist keys (have / don't have). Only the
 *     named keys change. Before, the coach was told to use this card for
 *     equipment while the card had no equipment field.
 *
 * LAW: nothing is ever written without the athlete's tap. The proposal is
 * logged BEFORE the card renders; apply resolves the logged row exactly once.
 */

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { ALL_CONDITIONING_KEYS, ALL_EQUIPMENT_KEYS, ALL_LIFT_KEYS, ALL_SKILL_KEYS, hydrateEquipment } from "./tier-status.ts";
import { EQUIPMENT_LABELS, equipmentLabel } from "./equipment-labels.ts";
import { GOAL_MAX_CHARS } from "./goal-text.ts";
import { PROFILE_LIMITS } from "./profile-save.ts";
import { injuryBoxText } from "./profile-page-answer.ts";

/** The profile slider's values: 30 to 120 minutes in steps of 15. */
export const SESSION_LENGTH_OPTIONS = [30, 45, 60, 75, 90, 105, 120] as const;
/** What the generator uses when the profile holds no session length. */
export const DEFAULT_SESSION_LENGTH = 60;
const EQUIPMENT_KEY_SET: ReadonlySet<string> = new Set(ALL_EQUIPMENT_KEYS);

export interface ProfileCurrent {
  days_per_week: number | null;
  goal: string | null;
  injuries_constraints: string | null;
  /** Optional: cards logged before 2026-11-23 have neither. */
  session_length_minutes?: number | null;
  /** The stored equipment record as it is (may be empty or partial). */
  equipment?: Record<string, unknown> | null;
  /** The member's numbers as stored (2026-12-01), so the card shows old → new. */
  lifts?: Record<string, unknown> | null;
  skills?: Record<string, unknown> | null;
  conditioning?: Record<string, unknown> | null;
  bodyweight?: number | null;
  units?: string | null;
}

/** What the card shows that is worked out from what is saved (build 19): the
 *  text the injury box opens with, and one line per equipment item named, in
 *  the order marked-as-have then marked-as-don't-have. `was` is read as the
 *  profile page reads the stored record: only an explicit false is "don't have". */
export interface ProfileCardShown {
  injuries_box: string;
  equipment_lines: Array<{ key: string; label: string; was: "Have" | "Don't have"; now: "Have" | "Don't have" }>;
}
export function profileCardShown(current: ProfileCurrent, proposal: { equipment_have?: string[]; equipment_dont_have?: string[] }): ProfileCardShown {
  const was = (key: string) => (current.equipment?.[key] === false ? "Don't have" : "Have") as "Have" | "Don't have";
  return {
    injuries_box: injuryBoxText(current.injuries_constraints),
    equipment_lines: [
      ...(proposal.equipment_have ?? []).map((key) => ({ key, label: equipmentLabel(key), was: was(key), now: "Have" as const })),
      ...(proposal.equipment_dont_have ?? []).map((key) => ({ key, label: equipmentLabel(key), was: was(key), now: "Don't have" as const })),
    ],
  };
}

/** A skill rating, as the profile page offers it. */
export const SKILL_LEVELS = ["none", "beginner", "intermediate", "advanced"] as const;

export interface ProfileProposal {
  /** The member's own numbers (2026-12-01). Each goes where the profile page
   *  writes it. Until then the card had no field for a number: a member who
   *  said "my squat is 425 now" was told to edit their profile themselves, or
   *  the number was written into their goal text and reported as updated. */
  lifts?: Record<string, number>;
  skills?: Record<string, string>;
  conditioning?: Record<string, string | number>;
  bodyweight?: number;
  days_per_week?: number;
  /** Show the member their goal box / injury note to edit themselves. */
  edit_goal?: boolean;
  edit_injuries?: boolean;
  /** Cards drawn before 2026-12-05 only: text the coach wrote. A new card
   *  never carries either; an old one still applies as it was drawn. */
  goal_append?: string;
  injuries_replace?: string;
  session_length_minutes?: number;
  /** Checklist keys to mark as HAVE / DON'T HAVE. Other keys are untouched. */
  equipment_have?: string[];
  equipment_dont_have?: string[];
}

/** A proposal's equipment list, cleaned: strings only, trimmed, no repeats. */
export function cleanEquipmentKeys(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  return Array.from(new Set(list.filter((k): k is string => typeof k === "string").map((k) => k.trim()).filter(Boolean)));
}

export const PROFILE_UPDATE_PROMPT =
  "\n\nPROFILE UPDATE PROPOSALS (propose_profile_update): When the athlete states a DURABLE change to their " +
  "circumstances or goals — training days per week, how long they can train per session, equipment they have or " +
  "no longer have, outside training load (a sport season, Hyrox, a gym program), " +
  "a goal shift, an injury or constraint to work around — propose a profile update. The athlete sees a card with " +
  "the exact diff and Apply / Not now buttons; NOTHING changes unless they tap Apply.\n" +
  "- Durable only. 'My legs are smoked today' is day-scale — no proposal. 'Traveling next week', 'more pull-ups' " +
  "is week-scale — that is a propose_coach_note, not a profile update.\n" +
  "- THEIR GOAL AND THEIR INJURY NOTE ARE THEIR OWN WORDS, and you never write either. When they tell you a lasting " +
  "change to their goal, set edit_goal; for an injury or limitation that is new, changed or gone, set edit_injuries. " +
  "The card then shows them the box with what they have saved, and they edit it themselves. Tell them in a sentence that " +
  "the box is there for them to update. Do NOT suggest, draft or quote wording for it: what goes in the box is theirs to " +
  "write. days_per_week replaces the number.\n" +
  "- session_length_minutes replaces the minutes per session (30 to 120 in steps of 15). When the athlete states " +
  "how long they can train ('I only have 45 minutes', 'keep it under an hour'), propose THIS field: the program's " +
  "time budget is read from this number, not from the goal text.\n" +
  "- equipment_have / equipment_dont_have change the profile's equipment checklist (use the keys listed in the tool; " +
  "only the items you name change). Use it for a LASTING change ('I sold my rower', 'my gym got a ski erg'). " +
  "'No rower this week' is week-scale — a propose_coach_note. Never send the athlete to the profile page or a " +
  "human for it.\n" +
  "- THEIR NUMBERS: a 1-rep max, a skill rating, a conditioning benchmark or their bodyweight that the athlete states " +
  "goes in its own field (lifts, skills, conditioning, bodyweight), in their units and in the form their profile shows. " +
  "A number or a rating never belongs in the goal; never send the athlete to the profile page for it. " +
  "Weeks written after they apply it use the new number; weeks already written keep their loads, so say that in a " +
  "sentence, and if they want a written week brought up to date, change it with change_blocks when they ask.\n" +
  "- WHAT THEY SAY AND WHAT IS ON FILE: when the athlete states something about themselves that their profile " +
  "contradicts (they say five days and it says three), say what is on file and ask which is right before you propose anything.\n" +
  "- One proposal per message, after you understand the change — a clarifying question first is often right.\n" +
  "- WHEN IT TAKES EFFECT (say this, and only this): AI Programming is written a week at a time. A change to " +
  "days per week, goal or session length RE-PLANS the weeks of the current month that are not written yet, when the next week is " +
  "written; weeks already written do not change (to change a written day they open it and ask you there). If every " +
  "week of the month is already written, it applies from the next month. An injury change is checked against every " +
  "week written from then on, and so is an equipment change: new weeks are written without what they don't have. " +
  "NEVER say 'next month' when unwritten weeks remain, and NEVER send them to a human " +
  "for a rebuild — none is needed. The card itself states the exact effect once applied; do not contradict it.\n" +
  "- days_per_week is AI Programming's setting (2 to 6). The Engine's days per week come from the Engine program " +
  "(Switch Program) — never propose days_per_week to change an Engine week; say where to change it instead.\n" +

  "- Never claim the profile changed unless the card was applied.";

/** key = the member-facing name, so the coach picks the right key. */
const EQUIPMENT_KEY_GUIDE = "Keys: " +
  ALL_EQUIPMENT_KEYS.map((k) => `${k} = ${EQUIPMENT_LABELS[k]}`).join("; ") + ".";

/** The card's tool. It no longer repeats the member's current values: they
 *  are in the THEIR PROFILE section, said once (2026-12-04; this description
 *  used to carry a second copy of the profile, with equipment written as
 *  "unticked, everything else counts as owned"). */
export function buildProposeProfileUpdateTool() {
  return {
    name: "propose_profile_update",
    description:
      "Propose a durable update to the athlete's profile (a 1-rep max, a skill rating, a conditioning benchmark, bodyweight, training days per week, minutes per session, " +
      "equipment they have or don't have), or show them their goal box or injury note to edit themselves. Renders as an Apply / Not now card — nothing changes unless the athlete taps Apply. " +
      "What their profile holds now is in THEIR PROFILE, whole: read every current value there (the goal, the injury note, the equipment checklist, their numbers) before you propose a change to it.",
    input_schema: {
      type: "object",
      properties: {
        rationale: {
          type: "string",
          description: "One sentence, athlete-facing: why this update, in plain words.",
        },
        lifts: {
          type: "object", additionalProperties: false,
          properties: Object.fromEntries(ALL_LIFT_KEYS.map((k) => [k, { type: "number", exclusiveMinimum: 0 }])),
          description: "1-rep maxes the athlete stated, in their units. Only the lifts they named.",
        },
        skills: {
          type: "object", additionalProperties: false,
          properties: Object.fromEntries(ALL_SKILL_KEYS.map((k) => [k, { type: "string", enum: [...SKILL_LEVELS] }])),
          description: "Skill ratings the athlete stated. Only the skills they named.",
        },
        conditioning: {
          type: "object", additionalProperties: false,
          properties: Object.fromEntries(ALL_CONDITIONING_KEYS.map((k) => [k, { type: ["string", "number"] }])),
          description: "Conditioning benchmarks the athlete stated, written the way their profile shows the others (a time as m:ss, calories as a number). Only the ones they named.",
        },
        bodyweight: {
          type: "number", exclusiveMinimum: 0,
          description: "Their bodyweight, in their units, only if they stated a new one.",
        },
        days_per_week: {
          type: "integer", minimum: 2, maximum: 6,
          description: "New AI Programming training days per week (2 to 6), only if it changed. Not for the Engine.",
        },
        edit_goal: {
          type: "boolean",
          description: "true = show the athlete their goal box, holding what they have saved, to edit themselves. You write no goal text.",
        },
        edit_injuries: {
          type: "boolean",
          description: "true = show the athlete their injury note, holding what they have saved, to edit themselves. You write no injury text.",
        },
        session_length_minutes: {
          type: "integer", enum: [...SESSION_LENGTH_OPTIONS],
          description: "New target minutes per AI Programming session, only if it changed. Not for the Engine.",
        },
        equipment_have: {
          type: "array", items: { type: "string", enum: [...ALL_EQUIPMENT_KEYS] },
          description: "Checklist keys to mark as HAVE. " + EQUIPMENT_KEY_GUIDE,
        },
        equipment_dont_have: {
          type: "array", items: { type: "string", enum: [...ALL_EQUIPMENT_KEYS] },
          description: "Checklist keys to mark as DON'T HAVE. " + EQUIPMENT_KEY_GUIDE,
        },
      },
      required: ["rationale"],
    },
  };
}

/** Returns problems ([] = valid). */
export function validateProfileProposal(input: ProfileProposal & { rationale?: string }): string[] {
  const problems: string[] = [];
  const have = cleanEquipmentKeys(input.equipment_have);
  const dontHave = cleanEquipmentKeys(input.equipment_dont_have);
  const numbers = numbersOf(input);
  const hasAny = numbers.any || input.days_per_week !== undefined ||
    input.session_length_minutes !== undefined ||
    have.length > 0 || dontHave.length > 0 ||
    input.edit_goal === true || input.edit_injuries === true;
  // The coach writes no goal or injury text (2026-12-05): the member edits their own box.
  if (typeof input.goal_append === "string" && input.goal_append.trim()) {
    problems.push("You do not write the goal: set edit_goal to true and the athlete edits their own goal box.");
  }
  if (typeof input.injuries_replace === "string" && input.injuries_replace.trim()) {
    problems.push("You do not write the injury note: set edit_injuries to true and the athlete edits their own note.");
  }
  if (!hasAny) {
    problems.push("Propose at least one change (lifts, skills, conditioning, bodyweight, days_per_week, session_length_minutes, edit_goal, edit_injuries, equipment_have or equipment_dont_have).");
  }
  // The athlete's numbers: each must be a field the profile has, in a form it can hold.
  problems.push(...numbers.problems);
  if (input.session_length_minutes !== undefined &&
      !(SESSION_LENGTH_OPTIONS as readonly number[]).includes(input.session_length_minutes)) {
    problems.push("session_length_minutes must be one of 30, 45, 60, 75, 90, 105, 120 (the profile's slider).");
  }
  for (const [name, raw] of [["equipment_have", input.equipment_have], ["equipment_dont_have", input.equipment_dont_have]] as const) {
    if (raw !== undefined && (!Array.isArray(raw) || raw.some((k) => typeof k !== "string"))) {
      problems.push(`${name} must be a list of equipment keys.`);
    }
  }
  const unknown = [...have, ...dontHave].filter((k) => !EQUIPMENT_KEY_SET.has(k));
  if (unknown.length > 0) {
    problems.push(`Unknown equipment key(s): ${unknown.join(", ")}. Use only: ${ALL_EQUIPMENT_KEYS.join(", ")}.`);
  }
  const both = have.filter((k) => dontHave.includes(k));
  if (both.length > 0) problems.push(`${both.join(", ")} cannot be in both equipment_have and equipment_dont_have.`);
  if (input.days_per_week !== undefined &&
      (!Number.isInteger(input.days_per_week) || input.days_per_week < 2 || input.days_per_week > 6)) {
    // The generator builds 2 to 6 days; 1 or 7 used to save and then be
    // silently built as 2 or 6 while the profile showed the other number.
    problems.push("days_per_week must be an integer 2-6 (that is what a program can be built for).");
  }
  return problems;
}

/** Pure: the athlete's numbers in a proposal, cleaned, with what is wrong
 *  with them. A field the profile does not have, or a value it cannot hold,
 *  is a problem; nothing judges whether the number is a good one. */
export function numbersOf(input: ProfileProposal): {
  any: boolean;
  problems: string[];
  lifts: Record<string, number>;
  skills: Record<string, string>;
  conditioning: Record<string, string | number>;
  bodyweight: number | null;
} {
  const problems: string[] = [];
  const entries = (v: unknown, name: string): Array<[string, unknown]> => {
    if (v === undefined || v === null) return [];
    if (typeof v !== "object" || Array.isArray(v)) { problems.push(`${name} must be an object of profile fields.`); return []; }
    return Object.entries(v as Record<string, unknown>);
  };
  const lifts: Record<string, number> = {};
  for (const [k, v] of entries(input.lifts, "lifts")) {
    if (!(ALL_LIFT_KEYS as readonly string[]).includes(k)) problems.push(`"${k}" is not a lift on the profile. Use only: ${ALL_LIFT_KEYS.join(", ")}.`);
    else if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) problems.push(`${k} must be a weight above 0.`);
    else lifts[k] = v;
  }
  const skills: Record<string, string> = {};
  for (const [k, v] of entries(input.skills, "skills")) {
    if (!(ALL_SKILL_KEYS as readonly string[]).includes(k)) problems.push(`"${k}" is not a skill on the profile. Use only: ${ALL_SKILL_KEYS.join(", ")}.`);
    else if (typeof v !== "string" || !(SKILL_LEVELS as readonly string[]).includes(v)) problems.push(`${k} must be one of: ${SKILL_LEVELS.join(", ")}.`);
    else skills[k] = v;
  }
  const conditioning: Record<string, string | number> = {};
  for (const [k, v] of entries(input.conditioning, "conditioning")) {
    if (!(ALL_CONDITIONING_KEYS as readonly string[]).includes(k)) problems.push(`"${k}" is not a benchmark on the profile. Use only: ${ALL_CONDITIONING_KEYS.join(", ")}.`);
    else if (typeof v === "number" ? !(Number.isFinite(v) && v > 0) : !(typeof v === "string" && v.trim() !== "" && v.length <= 20)) problems.push(`${k} must be a time or a number.`);
    else conditioning[k] = typeof v === "string" ? v.trim() : v as number;
  }
  let bodyweight: number | null = null;
  if (input.bodyweight !== undefined && input.bodyweight !== null) {
    if (typeof input.bodyweight !== "number" || !Number.isFinite(input.bodyweight) || input.bodyweight <= 0) problems.push("bodyweight must be a weight above 0.");
    else bodyweight = input.bodyweight;
  }
  const any = Object.keys(lifts).length > 0 || Object.keys(skills).length > 0 || Object.keys(conditioning).length > 0 || bodyweight != null;
  return { any, problems, lifts, skills, conditioning, bodyweight };
}

/** PURE. The card's numbers held to the profile's limits (profile-save.ts):
 *  a lift up to the cap, a bodyweight inside its range, a time as m:ss. */
export function numbersOutsideLimits(n: ReturnType<typeof numbersOf>, units: "lbs" | "kg"): string[] {
  const out: string[] = [];
  const cap = PROFILE_LIMITS.lift[units];
  for (const [k, v] of Object.entries(n.lifts)) if (v > cap) out.push(`${k.replace(/_/g, " ")}: a lift on the profile is at most ${cap} ${units}.`);
  const bw = PROFILE_LIMITS.bodyweight[units];
  if (n.bodyweight != null && !(n.bodyweight >= bw.min && n.bodyweight <= bw.max)) out.push(`Bodyweight: enter ${bw.min} to ${bw.max} ${bw.unit}.`);
  return out;
}

/** The injury box's typing limit, as on the profile page. */
export const INJURY_NOTE_MAX_CHARS = 500;
/** A box's text for comparing: a missing value is an empty box. */
const boxText = (v: unknown) => (typeof v === "string" ? v : "").trim();
/** The profile page stores an empty injury box as "None" and shows it empty. */
export const noneIsEmpty = (v: unknown) => (boxText(v) === "None" ? "" : boxText(v));
const CHANGED_SINCE = (what: string) => `Your ${what} was changed after this card was shown, so nothing was saved. Ask again to see it as it is now.`;

/** What an apply did. `changed` names the fields actually written. */
export interface ApplyResult {
  error: string | null;
  changed: { days?: boolean; goal?: boolean; injuries?: boolean; session?: boolean; equipment?: boolean; numbers?: boolean };
}

/**
 * The equipment record after a card's change (2026-11-23). The FULL record is
 * materialised first, with the profile page's own reading: a key never
 * unticked counts as owned (hydrateEquipment). Then only the named keys are
 * set, so no key is ever left missing and nothing the card did not name moves.
 */
export function applyEquipmentChange(
  stored: Record<string, unknown> | null | undefined,
  have: string[],
  dontHave: string[],
): Record<string, boolean> {
  const full = hydrateEquipment(stored);
  for (const k of have) if (EQUIPMENT_KEY_SET.has(k)) full[k] = true;
  for (const k of dontHave) if (EQUIPMENT_KEY_SET.has(k)) full[k] = false;
  return full;
}

/**
 * The one place a proposal becomes profile state (called by apply-profile-update).
 *
 * Everything that depends on a field is written WITH it (2026-11-23):
 *   - the goal the member typed in the card's box is saved as typed, and
 *     written to engine_goal too — there is one goal, and the Engine reads
 *     its own copy. The box was filled from the profile when the card was
 *     drawn: if the goal (or the injury note) on file has changed since, the
 *     save is refused, so an edit made on the profile page in between is
 *     never erased;
 *   - the write is confirmed: if the athlete has no profile row yet one is
 *     created, so "Applied" is never shown for a change that saved nothing.
 * The avoid list is refreshed by the caller after an injury change.
 * Session length and equipment (2026-11-23): the minutes are written as given
 * (validated 30 to 120 by 15 before the card was logged, and again here);
 * equipment is changed on the record AS IT IS NOW, see applyEquipmentChange.
 */
export async function applyProposalToProfile(
  supa: SupabaseClient,
  userId: string,
  current: ProfileCurrent,
  proposal: ProfileProposal,
  /** What the member typed in the card's boxes (edit_goal / edit_injuries). */
  typed: { goal?: string; injuries?: string } = {},
): Promise<ApplyResult> {
  const changed: ApplyResult["changed"] = {};
  const { data: live, error: readErr } = await supa
    .from("athlete_profiles").select("goal, injuries_constraints, equipment, lifts, skills, conditioning, units").eq("user_id", userId).maybeSingle();
  if (readErr) return { error: readErr.message, changed };

  const update: Record<string, unknown> = {};
  // The athlete's numbers: only the named fields change, on the record AS IT
  // IS NOW, each where the profile page writes it.
  const numbers = numbersOf(proposal);
  if (numbers.problems.length > 0) return { error: numbers.problems.join(" "), changed: {} };
  // The same limits the profile page's save is held to (profile-save.ts), so
  // the card and the page cannot disagree about what a profile may hold.
  const outside = numbersOutsideLimits(numbers, live?.units === "kg" ? "kg" : "lbs");
  if (outside.length > 0) return { error: outside.join(" "), changed: {} };
  const merged = (stored: unknown, add: Record<string, unknown>) => ({ ...((stored && typeof stored === "object") ? stored as Record<string, unknown> : {}), ...add });
  if (Object.keys(numbers.lifts).length > 0) { update.lifts = merged(live?.lifts, numbers.lifts); changed.numbers = true; }
  if (Object.keys(numbers.skills).length > 0) { update.skills = merged(live?.skills, numbers.skills); changed.numbers = true; }
  if (Object.keys(numbers.conditioning).length > 0) { update.conditioning = merged(live?.conditioning, numbers.conditioning); changed.numbers = true; }
  if (numbers.bodyweight != null) { update.bodyweight = numbers.bodyweight; changed.numbers = true; }
  if (proposal.days_per_week !== undefined) { update.days_per_week = proposal.days_per_week; changed.days = true; }
  if (proposal.goal_append?.trim()) {
    const base = ((live?.goal as string | null) ?? "").trim();
    const next = base ? `${base}\n\n${proposal.goal_append.trim()}` : proposal.goal_append.trim();
    update.goal = next;
    changed.goal = true;
  }
  if (proposal.injuries_replace?.trim()) { update.injuries_constraints = proposal.injuries_replace.trim(); changed.injuries = true; }
  // The member's own boxes (2026-12-05). Saved as typed, the way the profile
  // page saves them: an empty goal is no goal, an empty injury note is empty.
  // A box left exactly as it was shown changes nothing.
  const same = (a: unknown, b: unknown) => boxText(a) === boxText(b);
  if (proposal.edit_goal && typeof typed.goal === "string" && !same(typed.goal, current.goal)) {
    if (typed.goal.length > GOAL_MAX_CHARS) return { error: `Your goal is too long (${GOAL_MAX_CHARS} characters at most).`, changed: {} };
    if (!same(live?.goal, current.goal)) return { error: CHANGED_SINCE("goal"), changed: {} };
    // The profile's goal only (2026-12-17): the Engine has its own goal and
    // this is no longer copied into it.
    update.goal = typed.goal.trim() || null;
    changed.goal = true;
  }
  if (proposal.edit_injuries && typeof typed.injuries === "string" && !same(noneIsEmpty(typed.injuries), noneIsEmpty(current.injuries_constraints))) {
    if (typed.injuries.length > INJURY_NOTE_MAX_CHARS) return { error: `Your injury note is too long (${INJURY_NOTE_MAX_CHARS} characters at most).`, changed: {} };
    if (!same(noneIsEmpty(live?.injuries_constraints), noneIsEmpty(current.injuries_constraints))) return { error: CHANGED_SINCE("injury note"), changed: {} };
    // An empty note is stored empty (2026-12-17); it used to be the word "None".
    update.injuries_constraints = typed.injuries.trim() || null;
    changed.injuries = true;
  }
  if (proposal.session_length_minutes !== undefined) {
    if (!(SESSION_LENGTH_OPTIONS as readonly number[]).includes(proposal.session_length_minutes)) {
      return { error: "Session length must be 30 to 120 minutes in steps of 15.", changed: {} };
    }
    update.session_length_minutes = proposal.session_length_minutes;
    changed.session = true;
  }
  const have = cleanEquipmentKeys(proposal.equipment_have);
  const dontHave = cleanEquipmentKeys(proposal.equipment_dont_have);
  if (have.length > 0 || dontHave.length > 0) {
    update.equipment = applyEquipmentChange(live?.equipment as Record<string, unknown> | null | undefined, have, dontHave);
    changed.equipment = true;
  }
  if (Object.keys(update).length === 0) return { error: "Nothing to apply.", changed };
  update.updated_at = new Date().toISOString();

  const { data: rows, error } = await supa
    .from("athlete_profiles").update(update).eq("user_id", userId).select("user_id");
  if (error) return { error: error.message, changed: {} };
  if ((rows ?? []).length === 0) {
    const { data: made, error: insErr } = await supa
      .from("athlete_profiles").upsert({ user_id: userId, ...update }, { onConflict: "user_id" }).select("user_id");
    if (insErr) return { error: insErr.message, changed: {} };
    if ((made ?? []).length === 0) return { error: "Your profile could not be saved.", changed: {} };
  }
  return { error: null, changed };
}
