/**
 * profile-page-answer.ts — everything the profile page shows about a member
 * that is worked out rather than typed: their evaluation credits, whether an
 * evaluation can be run, which evaluations count, whether one is running, the
 * numbers still blank, the Step 3 hold, the Generate gate and the notes that
 * go with each (build 19, 2026-12-20).
 *
 * The page used to work each of these out itself. It now shows this answer.
 * Given out by `account-status` ({ want: "profile_page" }) and with the
 * reply to a profile save. Pure: the reads are the member record's.
 */
import { getTierStatus, type TierStatus } from "./tier-status.ts";
import { isSinceArchive } from "./since-archive.ts";

/** How long an unfinished evaluation is believed to be still running. A real
 *  run takes about a minute; one older than this died without saying so. */
export const EVALUATION_RUNNING_WINDOW_MS = 10 * 60 * 1000;

export const FRESH_EVALUATION_NOTE =
  "Your Programming plan includes one fresh evaluation. Review and update your profile first, then tap Run New. Your program is built from your profile.";
export const GENERATE_REMINDER_WITH_FRESH_EVALUATION =
  "Before you generate: review and update your profile, then run your fresh evaluation above. Your program is built from your profile.";
export const GENERATE_REMINDER =
  "Before you generate: review your profile and update anything that has changed. Your program is built from your profile.";
export const NO_CREDIT_NOTE = "Subscribers receive ongoing monthly analysis automatically.";
export const EVALUATION_USED = { label: "Free AI Evaluation · Used", title: "You've used your free evaluation" } as const;
// 2026-12-27: Step 2 saves as it is typed until it is finished, and the
// floating "Save work in progress" pill is gone for those members.
export const SAVE_BUTTONS_HELP =
  "Saved as you go. Leave and come back any time. Blanks are fine.";
export const STEP3_PITCH = {
  title: "The fun part comes with AI Programming.",
  body: "Tell us what you're training for — a competition, a PR, just feeling fitter — and your schedule: how many days, how much time. We combine it with everything your evaluation found and build a program that actually fits who you are and what you're after.",
} as const;
export const STEP3_HELD = { waiting: "Run your evaluation first — Step 3 opens after it.", running: "Opens when your evaluation is ready." } as const;

/** The lifts and benchmarks the evaluation reads, in the order they sit on
 *  the page, each as the member would say it. */
export const EVALUATION_NUMBERS: ReadonlyArray<{ key: string; kind: "lift" | "cond"; phrase: string }> = [
  { key: "back_squat", kind: "lift", phrase: "back squat 1RM" },
  { key: "front_squat", kind: "lift", phrase: "front squat 1RM" },
  { key: "overhead_squat", kind: "lift", phrase: "overhead squat 1RM" },
  { key: "deadlift", kind: "lift", phrase: "deadlift 1RM" },
  { key: "clean", kind: "lift", phrase: "clean (only) 1RM" },
  { key: "power_clean", kind: "lift", phrase: "power clean 1RM" },
  { key: "clean_and_jerk", kind: "lift", phrase: "clean & jerk 1RM" },
  { key: "jerk", kind: "lift", phrase: "jerk (only) 1RM" },
  { key: "snatch", kind: "lift", phrase: "snatch 1RM" },
  { key: "power_snatch", kind: "lift", phrase: "power snatch 1RM" },
  { key: "push_jerk", kind: "lift", phrase: "push jerk 1RM" },
  { key: "press", kind: "lift", phrase: "strict press 1RM" },
  { key: "push_press", kind: "lift", phrase: "push press 1RM" },
  { key: "bench_press", kind: "lift", phrase: "bench press 1RM" },
  { key: "1_mile_run", kind: "cond", phrase: "1-mile run" },
  { key: "5k_run", kind: "cond", phrase: "5k run" },
  { key: "1k_row", kind: "cond", phrase: "1k row" },
  { key: "2k_row", kind: "cond", phrase: "2k row" },
  { key: "5k_row", kind: "cond", phrase: "5k row" },
  { key: "1min_bike_cals", kind: "cond", phrase: "1-min bike cals" },
  { key: "10min_bike_cals", kind: "cond", phrase: "10-min bike cals" },
];

/** "back squat 1RM, 2k row, 1-mile run and 6 more": names the first three
 *  blanks and counts the rest. At least one phrase. */
export function describeGaps(phrases: readonly string[]): string {
  const named = phrases.slice(0, 3);
  const rest = phrases.length - named.length;
  if (rest > 0) return `${named.join(", ")} and ${rest} more`;
  return named.length > 1 ? `${named.slice(0, -1).join(", ")} and ${named[named.length - 1]}` : named[0];
}

/** What a saved "no constraints" answer shows as in an edit box: empty. */
export function injuryBoxText(saved: unknown): string {
  return typeof saved === "string" && saved.trim() !== "None" ? saved : "";
}

export interface ProfilePageRows {
  /** Their profile row, or null when they have none. */
  profile: Record<string, unknown> | null;
  role: string | null;
  /** The features in force for them (not counting the admin's all-access). */
  features: readonly string[];
  /** Their profile evaluations, any status. */
  evaluations: ReadonlyArray<{ id: string; created_at: string | null; status: string | null; visible: boolean | null }>;
  /** Their saved month reviews and nutrition evaluations (for the history's "earlier" label). */
  otherEvaluations: ReadonlyArray<{ id: string; created_at: string | null }>;
  /** A generated program that is not archived exists. */
  hasProgram: boolean;
  /** Their newest finished, shown evaluation and what it said, when it was read. */
  newestEvaluation?: { id: string; structured_evaluation: unknown } | null;
}

export interface ProfilePageAnswer {
  /** Their saved unit, or null when none is saved. */
  units: "lbs" | "kg" | null;
  /** Gender, bodyweight or age is not on file. */
  needs_basics: boolean;
  /** Their programs were archived once: only an evaluation since then counts. */
  is_returner: boolean;
  /** Any lift above zero, any skill rated above none, or any benchmark saved. */
  has_profile_data: boolean;
  /** A finished evaluation run since their most recent archive exists (shown or not). */
  has_evaluation: boolean;
  /** Holds the Engine and not Programming (and is not an admin): Home tells the Engine story. */
  engine_only: boolean;
  evaluation: {
    /** Credits as saved; null when none is saved. */
    credits: number | null;
    has_credit: boolean;
    can_run: boolean;
    /** Finished evaluations that count now, newest first. */
    counted_ids: string[];
    /** Every evaluation (of any kind) from before their most recent archive. */
    earlier_ids: string[];
    /** The evaluation being written now, if one is. */
    running_id: string | null;
    /** The newest evaluation that counts: when it was written and what it said, in its own words. */
    newest: { id: string; created_at: string | null; headline: string | null; top_priority: string | null } | null;
    /** Saved lifts and benchmarks still blank, in page order. */
    blank: { count: number; first: { key: string; kind: "lift" | "cond" } | null; sentence: string | null };
    /** Before the evaluation unlocks: how many steps are left, and whether it is the free one. */
    banner: { steps_left: 1 | 2; free: boolean } | null;
    fresh_note: string | null;
    no_credit_note: string | null;
    used: { label: string; title: string; note: string } | null;
    save_buttons_help: string | null;
  };
  step3: { locked: boolean; pitch: { title: string; body: string } | null; held: { waiting: string; running: string } | null };
  generate: {
    offered: boolean;
    blocked_by: "evaluation" | "step3" | null;
    /** Why Generate cannot be pressed, in words; null when it can. */
    title: string | null;
    reminder: string | null;
  };
}

const filled = (v: unknown): boolean =>
  v != null && (typeof v === "number" ? v > 0 : String(v).trim() !== "");

/** The newest counted evaluation's headline and first priority, as it wrote them. */
function newestEvaluation(rows: ProfilePageRows, id: string | null): ProfilePageAnswer["evaluation"]["newest"] {
  if (id == null) return null;
  const said = rows.newestEvaluation && rows.newestEvaluation.id === id && rows.newestEvaluation.structured_evaluation && typeof rows.newestEvaluation.structured_evaluation === "object"
    ? rows.newestEvaluation.structured_evaluation as { headline_takeaway?: unknown; weaknesses_and_priorities?: unknown }
    : null;
  const words = (v: unknown) => typeof v === "string" && v.trim() !== "" ? v.trim() : null;
  return {
    id,
    created_at: rows.evaluations.find((e) => e.id === id)?.created_at ?? null,
    headline: words(said?.headline_takeaway),
    top_priority: words(Array.isArray(said?.weaknesses_and_priorities) ? said.weaknesses_and_priorities[0] : null),
  };
}

export function profilePageAnswer(rows: ProfilePageRows, now: Date = new Date()): ProfilePageAnswer & { steps: TierStatus } {
  const p = rows.profile ?? {};
  const steps = getTierStatus(rows.profile);
  const isAdmin = rows.role === "admin";
  const programming = rows.features.includes("programming");
  const archivedAt = typeof p.programs_archived_at === "string" && p.programs_archived_at !== "" ? p.programs_archived_at : null;
  const newestFirst = rows.evaluations.slice().sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
  const shown = newestFirst.filter((e) => e.visible === true);
  const counted_ids = shown.filter((e) => e.status === "complete" && isSinceArchive(e.created_at, archivedAt)).map((e) => e.id);
  const earlier_ids = [...rows.evaluations, ...rows.otherEvaluations].filter((e) => !isSinceArchive(e.created_at, archivedAt)).map((e) => e.id);
  const unfinished = shown.find((e) => e.status === "pending" || e.status === "processing") ?? null;
  const started = unfinished?.created_at ? Date.parse(unfinished.created_at) : NaN;
  const age = now.getTime() - started;
  const running_id = unfinished && Number.isFinite(started) && age >= 0 && age < EVALUATION_RUNNING_WINDOW_MS ? unfinished.id : null;

  const credits = typeof p.eval_credits_remaining === "number" && Number.isFinite(p.eval_credits_remaining) ? p.eval_credits_remaining : null;
  const has_credit = isAdmin || (credits != null && credits > 0);
  const hasEvaluation = counted_ids.length > 0;

  const lifts = (p.lifts && typeof p.lifts === "object" ? p.lifts : {}) as Record<string, unknown>;
  const cond = (p.conditioning && typeof p.conditioning === "object" ? p.conditioning : {}) as Record<string, unknown>;
  const blanks = EVALUATION_NUMBERS.filter((n) => n.kind === "lift" ? !(Number(lifts[n.key]) > 0) : !filled(cond[n.key]));
  const sentence = blanks.length === 0 ? null
    : `${blanks.length === 1 ? "1 number is still blank: " : `${blanks.length} numbers are still blank: `}${describeGaps(blanks.map((b) => b.phrase))}.`;

  const fresh = programming && !rows.hasProgram && hasEvaluation && credits != null && credits > 0;
  const evalMissing = !hasEvaluation && (!isAdmin || archivedAt != null);
  const tierBlocked = !steps.canRunPrograms;
  const blocked_by = evalMissing ? "evaluation" : tierBlocked ? "step3" : null;
  const locked = !isAdmin && !programming;

  return {
    steps,
    units: p.units === "kg" ? "kg" : p.units === "lbs" ? "lbs" : null,
    needs_basics: !(typeof p.gender === "string" && p.gender !== "") || p.bodyweight == null || p.bodyweight === "" || p.age == null || !Number.isFinite(Number(p.age)),
    is_returner: archivedAt != null,
    has_profile_data:
      Object.values(lifts).some((v) => typeof v === "number" && v > 0) ||
      Object.values((p.skills && typeof p.skills === "object" ? p.skills : {}) as Record<string, unknown>).some((v) => !!v && v !== "none") ||
      Object.values(cond).some((v) => !!v),
    has_evaluation: rows.evaluations.some((e) => e.status === "complete" && isSinceArchive(e.created_at, archivedAt)),
    engine_only: !isAdmin && rows.features.includes("engine") && !programming,
    evaluation: {
      credits, has_credit,
      can_run: steps.canRunEval && has_credit,
      counted_ids, earlier_ids, running_id,
      newest: newestEvaluation(rows, counted_ids[0] ?? null),
      blank: { count: blanks.length, first: blanks[0] ? { key: blanks[0].key, kind: blanks[0].kind } : null, sentence },
      banner: steps.canRunEval ? null : { steps_left: steps.tier1.complete && !steps.tier2.complete ? 1 : 2, free: !(isAdmin || programming) },
      fresh_note: fresh ? FRESH_EVALUATION_NOTE : null,
      no_credit_note: has_credit ? null : NO_CREDIT_NOTE,
      used: steps.canRunEval && !has_credit && !hasEvaluation ? { ...EVALUATION_USED, note: NO_CREDIT_NOTE } : null,
      save_buttons_help: steps.tier2.complete ? null : SAVE_BUTTONS_HELP,
    },
    step3: {
      locked,
      pitch: locked ? { ...STEP3_PITCH } : null,
      held: !isAdmin && programming && !hasEvaluation && !steps.tier3.complete ? { ...STEP3_HELD } : null,
    },
    generate: {
      offered: !rows.hasProgram && (isAdmin || programming),
      blocked_by,
      title: blocked_by === "evaluation" ? (archivedAt != null ? "Run a new evaluation first." : "Run your evaluation first.")
        : blocked_by === "step3" ? "Complete Step 3 to Generate." : null,
      reminder: blocked_by != null || !programming || rows.hasProgram ? null : fresh ? GENERATE_REMINDER_WITH_FRESH_EVALUATION : GENERATE_REMINDER,
    },
  };
}
