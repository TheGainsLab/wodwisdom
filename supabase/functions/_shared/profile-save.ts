/**
 * profile-save.ts — the one place a member's profile is checked and saved.
 *
 * Owner, 2026-12-17 (stage 5, D50): the server is the only thing that saves a
 * profile. The browser sends what the member typed; this file checks it,
 * stores it and says what was stored. Until then the profile page wrote the
 * whole row straight into the database and nothing checked it: one profile
 * held 12 training days a week, others a height of 6 inches and a bodyweight
 * of 2 lb.
 *
 * What is refused (D51), and nothing is ever corrected for the member:
 *   days per week 2 to 6 (blank allowed) · session length 30 to 120 by 15 ·
 *   age 13 to 100 · height 48 to 90 in or 120 to 230 cm · bodyweight 60 to
 *   600 lb or 30 to 270 kg · a lift above 0 up to 1,500 lb / 700 kg ·
 *   gender male or female · units lbs or kg · a time as minutes:seconds.
 *
 * The defaults the member sees on their screen are their answer (D54, D57,
 * D62): an equipment box is ticked unless they untick it, a skill is "none"
 * unless they pick a level, the session slider rests on 60.
 *
 * Two goals, kept apart (D55): the profile's goal and the Engine's goal.
 * Nothing here copies one into the other.
 * An empty injury box is stored empty (D56). It used to be stored as "None".
 * Lift levels are no longer worked out or saved (D53).
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  ALL_CONDITIONING_KEYS, ALL_EQUIPMENT_KEYS, ALL_LIFT_KEYS, ALL_SKILL_KEYS, getTierStatus, hydrateEquipment, type TierStatus,
} from "./tier-status.ts";
import { GOAL_MAX_CHARS } from "./goal-text.ts";
import { describeEffect, type EffectFacts } from "./profile-effect-text.ts";
import { loadEffectFacts } from "./profile-effect.ts";
import { pullProfileRow } from "./member-record.ts";

/** One pound in kilos, exactly (owner, D23). */
export const KG_PER_LB = 0.45359237;
export const CM_PER_IN = 2.54;

export const PROFILE_LIMITS = {
  days: { min: 2, max: 6 },
  session: [30, 45, 60, 75, 90, 105, 120] as readonly number[],
  sessionDefault: 60,
  age: { min: 13, max: 100 },
  height: { lbs: { min: 48, max: 90, unit: "inches" }, kg: { min: 120, max: 230, unit: "cm" } },
  bodyweight: { lbs: { min: 60, max: 600, unit: "lb" }, kg: { min: 30, max: 270, unit: "kg" } },
  lift: { lbs: 1500, kg: 700 },
  injuryChars: 500,
  answerChars: 4000,
} as const;

export const SKILL_LEVEL_VALUES = ["none", "beginner", "intermediate", "advanced"] as const;
/** The benchmarks that are a count, not a time. */
const COUNT_BENCHMARKS: ReadonlySet<string> = new Set(["1min_bike_cals", "10min_bike_cals"]);
export const TIME_MESSAGE = "Use minutes:seconds, e.g. 7:10";
/** The benchmarks by the names on the member's screen. */
const BENCHMARK_LABELS: Record<string, string> = {
  "1_mile_run": "1 Mile Run", "5k_run": "5k Run", "1k_row": "1k Row", "2k_row": "2k Row", "5k_row": "5k Row",
  "1min_bike_cals": "1 Min Cals", "10min_bike_cals": "10 Min Cals",
};
const WHERE_BENCHMARKS = "Fix it under Conditioning Benchmarks and save again.";

export type Units = "lbs" | "kg";
/** What is wrong with one field, in words for the member. */
export interface FieldProblem { field: string; message: string }

/** What the page sends: the form as typed. A box may arrive as text or a number. */
export interface ProfileForm {
  units?: unknown; age?: unknown; height?: unknown; bodyweight?: unknown; gender?: unknown;
  lifts?: unknown; skills?: unknown; conditioning?: unknown; equipment?: unknown;
  days_per_week?: unknown; session_length_minutes?: unknown;
  injuries_constraints?: unknown; goal?: unknown; tdee_override?: unknown;
  /** true = this save also says "that is all my numbers" (completes step 2). */
  review?: unknown;
  /** The signup answers, only when the member saved that card. */
  intake_answers?: unknown;
  /** "schedule" = this is the schedule card's own Save: days per week must be filled in. */
  section?: unknown;
}

const blank = (v: unknown) => v === null || v === undefined || (typeof v === "string" && v.trim() === "");
/** A box as a number: null = blank, NaN = not a number. */
function num(v: unknown): number | null {
  if (blank(v)) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  if (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim())) return Number(v.trim());
  return NaN;
}
const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null;
const words = (k: string) => k.replace(/_/g, " ");

// m:ss / mm:ss / mmm:ss — the profile page's own reading of a time.
const TIME_RE = /^(\d{1,3}):([0-5]?\d)$/;
/** "710" is 7:10 and "1230" is 12:30; anything else is left for the check. */
export function tidyTime(v: string): string {
  const t = v.trim();
  const m = /^(\d{1,2})([0-5]\d)$/.exec(t);
  return m ? `${parseInt(m[1], 10)}:${m[2]}` : t;
}
/** A readable time as m:ss, or null. */
export function readTime(v: string): string | null {
  const m = TIME_RE.exec(tidyTime(v));
  return m ? `${parseInt(m[1], 10)}:${m[2].padStart(2, "0")}` : null;
}

/** The columns a checked form becomes. Only these are written. */
export interface CheckedProfile {
  units: Units;
  age: number | null; height: number | null; bodyweight: number | null; gender: "male" | "female" | null;
  lifts: Record<string, number>;
  skills: Record<string, string>;
  conditioning: Record<string, string | number>;
  equipment: Record<string, boolean>;
  days_per_week: number | null;
  session_length_minutes: number;
  injuries_constraints: string | null;
  goal: string | null;
  tdee_override: number | null;
}

/**
 * PURE. The form as typed, checked. `problems` empty = it can be saved, and
 * `row` is what is stored. Nothing is corrected: a value outside its limits
 * is a problem the member reads, never a different number.
 */
export function checkProfileForm(form: ProfileForm): { problems: FieldProblem[]; row: CheckedProfile | null } {
  const problems: FieldProblem[] = [];
  const bad = (field: string, message: string) => { problems.push({ field, message }); };

  const units: Units | null = form.units === "kg" ? "kg" : form.units === "lbs" ? "lbs" : null;
  if (!units) bad("units", "Units: choose lbs or kg.");
  const u: Units = units ?? "lbs";

  const age = num(form.age);
  if (age !== null && (!Number.isInteger(age) || age < PROFILE_LIMITS.age.min || age > PROFILE_LIMITS.age.max)) {
    bad("age", `Age: enter a whole number from ${PROFILE_LIMITS.age.min} to ${PROFILE_LIMITS.age.max}.`);
  }
  const height = num(form.height);
  const hl = PROFILE_LIMITS.height[u];
  if (height !== null && !(height >= hl.min && height <= hl.max)) bad("height", `Height: enter ${hl.min} to ${hl.max} ${hl.unit}.`);
  const bodyweight = num(form.bodyweight);
  const bl = PROFILE_LIMITS.bodyweight[u];
  if (bodyweight !== null && !(bodyweight >= bl.min && bodyweight <= bl.max)) bad("bodyweight", `Bodyweight: enter ${bl.min} to ${bl.max} ${bl.unit}.`);

  let gender: "male" | "female" | null = null;
  if (!blank(form.gender)) {
    if (form.gender === "male" || form.gender === "female") gender = form.gender;
    else bad("gender", "Gender: choose male or female.");
  }

  // Lifts: a blank or zero box is no lift. A lift on file is above 0 and under the cap.
  const lifts: Record<string, number> = {};
  const cap = PROFILE_LIMITS.lift[u];
  for (const [k, v] of Object.entries(obj(form.lifts) ?? {})) {
    if (!(ALL_LIFT_KEYS as readonly string[]).includes(k)) { bad("lifts", `"${k}" is not a lift on the profile.`); continue; }
    const n = num(v);
    if (n === null || n === 0) continue;
    if (!(n > 0 && n <= cap)) bad("lifts", `${words(k)}: enter a weight up to ${cap} ${u}.`);
    else lifts[k] = n;
  }

  // Skills: "none" unless the member picked a level (D57). All 20 are stored.
  const skills: Record<string, string> = {};
  const skillsIn = obj(form.skills) ?? {};
  for (const [k, v] of Object.entries(skillsIn)) {
    if (!(ALL_SKILL_KEYS as readonly string[]).includes(k)) { bad("skills", `"${k}" is not a skill on the profile.`); continue; }
    if (blank(v)) continue;
    if (typeof v !== "string" || !(SKILL_LEVEL_VALUES as readonly string[]).includes(v)) bad("skills", `${words(k)}: choose none, beginner, intermediate or advanced.`);
    else skills[k] = v;
  }
  for (const k of ALL_SKILL_KEYS) if (!skills[k]) skills[k] = "none";

  // Conditioning: a time as m:ss, a count as a whole number above 0. Blank is not stored.
  const conditioning: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(obj(form.conditioning) ?? {})) {
    if (!(ALL_CONDITIONING_KEYS as readonly string[]).includes(k)) { bad("conditioning", `"${k}" is not a benchmark on the profile.`); continue; }
    if (blank(v)) continue;
    if (COUNT_BENCHMARKS.has(k)) {
      const n = num(v);
      if (n === 0) continue;
      if (n === null || !Number.isInteger(n) || n < 0) bad("conditioning", `${BENCHMARK_LABELS[k] ?? words(k)}: enter a whole number. ${WHERE_BENCHMARKS}`);
      else conditioning[k] = n;
    } else {
      const t = readTime(String(v));
      if (!t) bad("conditioning", `${BENCHMARK_LABELS[k] ?? words(k)}: ${TIME_MESSAGE}. ${WHERE_BENCHMARKS}`);
      else conditioning[k] = t;
    }
  }

  // Equipment: an untouched checklist stays empty (the review is still to do).
  // Once any answer is sent, every item is stored: ticked unless unticked (D54).
  const equipIn = obj(form.equipment) ?? {};
  for (const [k, v] of Object.entries(equipIn)) {
    if (!(ALL_EQUIPMENT_KEYS as readonly string[]).includes(k)) bad("equipment", `"${k}" is not on the equipment checklist.`);
    else if (typeof v !== "boolean") bad("equipment", `${words(k)}: tick or untick it.`);
  }
  const equipment = Object.keys(equipIn).length > 0 ? hydrateEquipment(equipIn) : {};

  const days = num(form.days_per_week);
  // The schedule card cannot be saved with days per week blank (owner,
  // 2026-12-19, D108). Other cards save without it: a new member fills in
  // their numbers first.
  if (days === null && form.section === "schedule") {
    bad("days_per_week", `Training days per week: enter a whole number from ${PROFILE_LIMITS.days.min} to ${PROFILE_LIMITS.days.max} before saving your schedule.`);
  }
  if (days !== null && (!Number.isInteger(days) || days < PROFILE_LIMITS.days.min || days > PROFILE_LIMITS.days.max)) {
    bad("days_per_week", `Training days per week: Enter a whole number from ${PROFILE_LIMITS.days.min} to ${PROFILE_LIMITS.days.max}. Fix it under Step 3 and save again.`);
  }
  // The slider rests on 60: left there, 60 is the answer (D62).
  const session = num(form.session_length_minutes) ?? PROFILE_LIMITS.sessionDefault;
  if (!PROFILE_LIMITS.session.includes(session)) bad("session_length_minutes", "Session length: choose 30 to 120 minutes in steps of 15.");

  if (!blank(form.injuries_constraints) && typeof form.injuries_constraints !== "string") bad("injuries_constraints", "Injury note: it must be text.");
  const injuriesText = typeof form.injuries_constraints === "string" ? form.injuries_constraints.trim() : "";
  if (injuriesText.length > PROFILE_LIMITS.injuryChars) bad("injuries_constraints", `Injury note: ${PROFILE_LIMITS.injuryChars} characters at most.`);
  if (!blank(form.goal) && typeof form.goal !== "string") bad("goal", "Goal: it must be text.");
  const goalText = typeof form.goal === "string" ? form.goal.trim() : "";
  if (goalText.length > GOAL_MAX_CHARS) bad("goal", `Goal: ${GOAL_MAX_CHARS} characters at most.`);

  const tdee = num(form.tdee_override);
  if (tdee !== null && !(tdee > 0)) bad("tdee_override", "Daily calories: enter a number above 0, or leave it blank.");

  if (problems.length > 0 || !units) return { problems, row: null };
  return {
    problems,
    row: {
      units, age, height, bodyweight, gender, lifts, skills, conditioning, equipment,
      days_per_week: days, session_length_minutes: session,
      injuries_constraints: injuriesText === "" ? null : injuriesText,
      goal: goalText === "" ? null : goalText,
      tdee_override: tdee,
    },
  };
}

/**
 * PURE. The numbers on screen in the other unit (lifts and bodyweight between
 * lb and kg, height between inches and cm), with the profile page's rounding:
 * to kg the nearest 0.5, to lb the nearest 1, to cm the nearest 1, to inches
 * the nearest 0.5. Saves nothing. A box that holds no number is returned as
 * it was sent.
 */
export function convertUnits(
  values: { lifts?: unknown; bodyweight?: unknown; height?: unknown },
  from: Units,
  to: Units,
): { units: Units; lifts: Record<string, unknown>; bodyweight: unknown; height: unknown } {
  const liftsIn = obj(values.lifts) ?? {};
  if (from === to) return { units: to, lifts: liftsIn, bodyweight: values.bodyweight ?? null, height: values.height ?? null };
  const toKg = to === "kg";
  const weight = (v: number) => (toKg ? Math.round(v * KG_PER_LB * 2) / 2 : Math.round(v / KG_PER_LB));
  const length = (v: number) => (toKg ? Math.round(v * CM_PER_IN) : Math.round((v / CM_PER_IN) * 2) / 2);
  const each = (v: unknown, f: (n: number) => number): unknown => {
    const n = num(v);
    return n !== null && Number.isFinite(n) && n > 0 ? f(n) : v ?? null;
  };
  return {
    units: to,
    lifts: Object.fromEntries(Object.entries(liftsIn).map(([k, v]) => [k, each(v, weight)])),
    bodyweight: each(values.bodyweight, weight),
    height: each(values.height, length),
  };
}

/** The signup answers as stored: non-empty answers only, trimmed, capped. */
export function cleanAnswers(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj(raw) ?? {})) {
    if (typeof v === "string" && v.trim() !== "") out[k] = v.trim().slice(0, PROFILE_LIMITS.answerChars);
  }
  return out;
}

/** The notes the profile page shows under each Step 3 card after a save. */
export interface SaveEffect { schedule: string[]; equipment: string[]; coach: string[] }
const NO_EFFECT: SaveEffect = { schedule: [], equipment: [], coach: [] };

const lacking = (e: unknown) =>
  Object.entries(obj(e) ?? {}).filter(([, v]) => v === false).map(([k]) => k).sort().join(",");
const text = (v: unknown) => (typeof v === "string" ? v : "").trim();
/** A stored "None" is an empty injury box (how it was saved before 2026-12-17). */
const injuryText = (v: unknown) => (text(v) === "None" ? "" : text(v));

/** PURE. Which plan settings a save changed (stored before → stored after). */
export function changedBySave(before: Record<string, unknown> | null, after: CheckedProfile) {
  const b = before ?? {};
  return {
    days: (b.days_per_week ?? null) !== after.days_per_week,
    session: (b.session_length_minutes ?? null) !== after.session_length_minutes,
    goal: text(b.goal) !== text(after.goal),
    injuries: injuryText(b.injuries_constraints) !== injuryText(after.injuries_constraints),
    equipment: lacking(b.equipment) !== lacking(after.equipment),
  };
}

/** PURE. What the save changes for a member whose program is running, and
 *  when. No program: no notes (before the first build nothing is waiting on it). */
export function saveEffect(change: ReturnType<typeof changedBySave>, facts: EffectFacts): SaveEffect {
  if (!facts.program) return NO_EFFECT;
  const f: EffectFacts = { hasProgramming: true, hasEngine: false, program: facts.program, engineProgramChosen: false, engineSequencing: false };
  const say = (c: Parameters<typeof describeEffect>[0]) => (Object.values(c).some(Boolean) ? describeEffect(c, f, "page") : []);
  return {
    schedule: say({ days: change.days, session: change.session }),
    equipment: say({ equipment: change.equipment }),
    coach: say({ goal: change.goal, injuries: change.injuries }),
  };
}

/** What the page is sent back: the profile's own fields, as stored. */
const SENT_BACK = [
  "lifts", "skills", "conditioning", "equipment", "bodyweight", "units", "age", "height", "gender", "tdee_override",
  "days_per_week", "session_length_minutes", "injuries_constraints", "goal", "engine_goal", "athletic_reviewed_at",
  "coaching_intake_raw",
] as const;

export interface SaveResult {
  status: number;
  body: { ok: true; profile: Record<string, unknown>; effect: SaveEffect; steps: TierStatus } | { ok: false; error: string; problems?: FieldProblem[] };
}

/**
 * Check the form and save it. Returns what is now stored and what the save
 * changes. Refused when a field is outside its limits: nothing is written.
 */
export async function saveProfileForm(supa: SupabaseClient, userId: string, form: ProfileForm, now = new Date()): Promise<SaveResult> {
  const { problems, row } = checkProfileForm(form);
  if (!row) return { status: 422, body: { ok: false, error: problems.map((p) => p.message).join(" "), problems } };

  // What is stored now, read the one way every reader reads it (the member record).
  let stored: Record<string, unknown> | null;
  try {
    stored = await pullProfileRow(supa, userId);
  } catch (e) {
    console.error("[profile-save] read failed:", e);
    return { status: 500, body: { ok: false, error: "Your profile could not be read. Nothing was saved." } };
  }

  const write: Record<string, unknown> = { ...row, updated_at: now.toISOString() };
  // Step 2 is complete once the member has said "that is all my numbers".
  // The stamp is the server's clock, and one already there is never moved.
  if (!stored?.athletic_reviewed_at && form.review === true) write.athletic_reviewed_at = now.toISOString();

  // The signup answers, when that card was saved: their words, as typed.
  // The notes an AI used to write from them are no longer made (D59); when
  // the words change, the old notes go with them so none outlives its words.
  if (form.intake_answers !== undefined) {
    const answers = cleanAnswers(form.intake_answers);
    const had = cleanAnswers(stored?.coaching_intake_raw);
    if (JSON.stringify(answers) !== JSON.stringify(had)) {
      write.coaching_intake_raw = Object.keys(answers).length > 0 ? answers : null;
      write.coaching_intake = null;
      write.coaching_intake_version = null;
    }
  }

  const { error } = await supa.from("athlete_profiles").upsert({ user_id: userId, ...write }, { onConflict: "user_id" });
  if (error) {
    console.error("[profile-save] write failed:", error.message);
    return { status: 500, body: { ok: false, error: "Your profile could not be saved. Try again." } };
  }
  // Read back what is stored, so the page shows the record and not its own copy.
  let after: Record<string, unknown> | null = null;
  try { after = await pullProfileRow(supa, userId); } catch (e) { console.error("[profile-save] read-back failed:", e); }
  if (!after) return { status: 500, body: { ok: false, error: "Your profile was saved but could not be read back. Reload the page." } };
  const saved = Object.fromEntries(SENT_BACK.map((k) => [k, after![k] ?? null]));

  let effect = NO_EFFECT;
  try {
    const change = changedBySave(stored, row);
    if (Object.values(change).some(Boolean)) effect = saveEffect(change, await loadEffectFacts(supa, userId));
  } catch (e) {
    // The save has succeeded; a failed lookup shows no note rather than an error.
    console.error("[profile-save] effect lookup failed:", e);
  }
  // Which steps are done now, by the one rule, from what is stored (5b).
  return { status: 200, body: { ok: true, profile: saved, effect, steps: getTierStatus(after) } };
}

/**
 * The Engine's own goal, saved from an Engine screen (D55: it is not the
 * profile's goal and is not copied into it). Blank does nothing unless the
 * screen asked to clear it: a box that was pre-filled and left alone, or
 * failed to load, must never erase a goal.
 */
export async function saveEngineGoal(
  supa: SupabaseClient, userId: string, goal: unknown, allowClear: boolean, now = new Date(),
): Promise<{ status: number; body: { ok: boolean; saved?: "goal" | "cleared" | "nothing"; error?: string } }> {
  if (!blank(goal) && typeof goal !== "string") return { status: 422, body: { ok: false, error: "Goal: it must be text." } };
  const t = typeof goal === "string" ? goal.trim() : "";
  if (t.length > GOAL_MAX_CHARS) return { status: 422, body: { ok: false, error: `Goal: ${GOAL_MAX_CHARS} characters at most.` } };
  if (t === "" && !allowClear) return { status: 200, body: { ok: true, saved: "nothing" } };
  const stamp = { updated_at: now.toISOString() };
  // A clear only touches a row that exists: there is nothing to clear without one.
  const { error } = t === ""
    ? await supa.from("athlete_profiles").update({ engine_goal: null, ...stamp }).eq("user_id", userId)
    : await supa.from("athlete_profiles").upsert({ user_id: userId, engine_goal: t, ...stamp }, { onConflict: "user_id" });
  if (error) return { status: 500, body: { ok: false, error: "Your goal could not be saved. Try again." } };
  return { status: 200, body: { ok: true, saved: t === "" ? "cleared" : "goal" } };
}
