/**
 * account-status.ts — THE ACCOUNT STATUS. One place that says what plan a
 * member is on, whether they have the Coach, how many of each limited thing
 * they have used and have left, when their day ends, and what each plan costs
 * and contains.
 *
 * Every reader takes it from here: the chat, the workout review, the research
 * discussion, the message to a human coach, and the `account-status` function
 * the pages call. No page counts, holds a limit or names a plan itself.
 *
 * Pure: the rows come from the member record (pullAccount, pullAllowanceRows).
 *
 * The rules (founder, 2026-12-15):
 *  - The Coach comes with any Engine or Programming plan, on every screen.
 *    A Coach-only or AI Research plan (the `ai_chat` feature) has it too.
 *  - Without the Coach: 3 questions, for life. With it: 20 a day.
 *  - A standalone workout review (a workout the member typed or pasted)
 *    follows the same rule and counts as a question. The briefing for a day
 *    of their own program is part of the program and is not counted.
 *  - Research keeps its two pools (library, papers): 3 for life each without
 *    the research plan, 20 a day each with it.
 *  - Messages to a human coach: 2 a day.
 *  - Every day ends at the member's own midnight (UTC when no zone is on file).
 *  - No limit ever applies to an admin.
 *  - All Access is Engine and Programming together.
 */

export const COACH_FREE_LIMIT = 3;
export const COACH_DAILY_LIMIT = 20;
export const RESEARCH_FREE_LIMIT = 3;
export const RESEARCH_DAILY_LIMIT = 20;
export const HUMAN_COACH_DAILY_LIMIT = 2;
/** How many earlier messages of the conversation the Coach is given (five
 *  exchanges: a question and its answer are two messages). */
export const HISTORY_MESSAGES = 10;
/** How far back the conversation goes. Members ask in bursts and then leave
 *  (65% of questions follow the one before within 2 hours; measured
 *  2026-12-15), so an exchange older than this is a finished conversation and
 *  is not given to the Coach: without the window, a chat from weeks earlier
 *  steered the answer to a fresh question. */
export const HISTORY_WINDOW_MINUTES = 120;
/** The research library's own thread in knowledge_conversations. */
export const RESEARCH_LIBRARY_SLUG = "_library";

// ── Plans and prices: the one list ───────────────────────────────────────────
// The amounts charged are set in Stripe. This list is what the app SAYS they
// are; when a price changes in Stripe it is changed here too (founder,
// 2026-12-15: a fixed list, because prices rarely change).

export interface PlanListing {
  plan: "programming" | "engine" | "all_access" | "ai_research" | "coach";
  name: string;
  monthly: string;
  quarterly: string;
  /** What the plan contains, as the features it grants. */
  includes: string[];
  blurb: string;
}

export const PLAN_LIST: readonly PlanListing[] = [
  { plan: "programming", name: "AI Programming", monthly: "$29.99", quarterly: "$74.99", includes: ["AI Programming", "AI Coach"], blurb: "Individualized training built around your evaluation, goals, and progress." },
  { plan: "all_access", name: "All Access", monthly: "$49.99", quarterly: "$119.99", includes: ["AI Programming", "AI Year of the Engine", "AI Research", "AI Coach"], blurb: "AI Programming + AI Year of the Engine + AI Research." },
  { plan: "engine", name: "AI Year of the Engine", monthly: "$29.99", quarterly: "$74.99", includes: ["AI Year of the Engine", "AI Coach"], blurb: "Our conditioning system, personalized to your fitness and goals." },
  { plan: "ai_research", name: "AI Research", monthly: "$9.99", quarterly: "$24.99", includes: ["AI Research", "AI Coach"], blurb: "Talk to the research library and every paper in it." },
  { plan: "coach", name: "AI Coach", monthly: "$7.99", quarterly: "$17.99", includes: ["AI Coach"], blurb: "The coach on its own." },
];

/** The limits, for a page that has no member yet (signed out, or loading). */
export const LIMITS = {
  coach_free: COACH_FREE_LIMIT,
  coach_daily: COACH_DAILY_LIMIT,
  research_free: RESEARCH_FREE_LIMIT,
  research_daily: RESEARCH_DAILY_LIMIT,
  human_coach_daily: HUMAN_COACH_DAILY_LIMIT,
} as const;

// ── The member's day ─────────────────────────────────────────────────────────

export interface MemberDay {
  /** The zone the day was worked out in. */
  timezone: string;
  /** False when the member has no usable zone on file and UTC stood in. */
  timezone_on_file: boolean;
  /** Their local date, YYYY-MM-DD. */
  date: string;
  /** The instant their day began and the instant it ends (ISO, UTC). */
  starts_at: string;
  ends_at: string;
}

/** The zone when it is a real IANA zone; null when it is missing or not one. */
export function validZone(tz: unknown): string | null {
  if (typeof tz !== "string" || tz.trim() === "") return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return null;
  }
}

/** The wall-clock parts of an instant in a zone. */
function wallClock(zone: string, at: Date): { y: number; m: number; d: number; h: number; mi: number; s: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone, hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(at);
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? "0");
  return { y: n("year"), m: n("month"), d: n("day"), h: n("hour"), mi: n("minute"), s: n("second") };
}

/** The instant a local midnight happens: the wall-clock date at 00:00 in the zone. */
function midnightInstant(zone: string, y: number, m: number, d: number): Date {
  const wanted = Date.UTC(y, m - 1, d, 0, 0, 0);
  let instant = wanted;
  // Two passes settle it on either side of a clock change.
  for (let i = 0; i < 3; i++) {
    const w = wallClock(zone, new Date(instant));
    const shown = Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi, w.s);
    const off = shown - instant;
    const next = wanted - off;
    if (next === instant) break;
    instant = next;
  }
  return new Date(instant);
}

/** Thrown when a member's date is asked for and no time zone is saved for them. */
export class MemberZoneError extends Error {
  constructor() {
    super("Your time zone is not saved yet, so today's date where you are could not be worked out. Close the app, open it again, and try once more.");
    this.name = "MemberZoneError";
  }
}

/** The member's own day at `now`: its date, when it began and when it ends. */
export function memberDay(timezone: unknown, now: Date = new Date()): MemberDay {
  // Account status must still answer for an account with no zone saved (a new
  // account, before its first sync): its day is then counted in UTC and the
  // answer says so (timezone_on_file false; the text says "no time zone on
  // file"). Every other reader of a member's date goes through
  // member-record.ts pullMemberTimezone, which refuses a missing zone (D96).
  const onFile = validZone(timezone);
  if (!onFile) console.error("[account-status] the member's time zone is not saved or is not a real zone:", JSON.stringify(timezone ?? null));
  const zone = onFile ?? "UTC";
  const w = wallClock(zone, now);
  const start = midnightInstant(zone, w.y, w.m, w.d);
  const next = new Date(Date.UTC(w.y, w.m - 1, w.d + 1));
  const end = midnightInstant(zone, next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate());
  const pad = (v: number) => String(v).padStart(2, "0");
  return {
    timezone: zone,
    timezone_on_file: onFile != null,
    date: `${w.y}-${pad(w.m)}-${pad(w.d)}`,
    starts_at: start.toISOString(),
    ends_at: end.toISOString(),
  };
}

// ── The status ───────────────────────────────────────────────────────────────

export type PlanTier = "free_trial" | "coach_standalone" | "engine" | "ai_programming" | "all_access";

export interface Allowance {
  /** free: a lifetime count. paid: a daily count. unlimited: an admin. */
  tier: "free" | "paid" | "unlimited";
  used: number;
  /** null when unlimited. */
  limit: number | null;
  /** null when unlimited. Never below 0. */
  left: number | null;
  period: "lifetime" | "day" | "none";
  /** When a daily count starts again (the member's next midnight). */
  resets_at: string | null;
}

export interface AccountStatus {
  plan: {
    name: string;
    tier: PlanTier;
    /** The features in force, A to Z. */
    features: string[];
    is_admin: boolean;
    /** The AI Coach: any Engine or Programming plan, or the Coach feature. */
    coach_access: boolean;
    /** The research plan: its own feature, or Engine and Programming together. */
    research_access: boolean;
  };
  day: MemberDay;
  /** Coach questions, on every screen, and standalone workout reviews. */
  coach: Allowance;
  research_library: Allowance;
  research_papers: Allowance;
  human_coach: Allowance;
}

/** The rows the status is worked out from. All counts are read by the member record. */
export interface AccountStatusRows {
  role: string | null;
  timezone: string | null;
  features: Iterable<string>;
  /** Questions and standalone reviews counted today (the database's count for their own date). */
  questionsToday: number;
  /** Chat questions asked, ever. */
  questionsTotal: number;
  /** Standalone workout reviews started, ever. */
  standaloneReviewsTotal: number;
  /** Present only when the research and human-coach counts were read. */
  allowances?: {
    researchLibraryTotal: number;
    researchPapersTotal: number;
    researchLibraryToday: number;
    researchPapersToday: number;
    humanCoachToday: number;
  } | null;
}

function allowance(kind: "free" | "paid" | "unlimited", used: number, limit: number, resetsAt: string): Allowance {
  if (kind === "unlimited") return { tier: "unlimited", used, limit: null, left: null, period: "none", resets_at: null };
  const left = Math.max(0, limit - used);
  return kind === "free"
    ? { tier: "free", used, limit, left, period: "lifetime", resets_at: null }
    : { tier: "paid", used, limit, left, period: "day", resets_at: resetsAt };
}

/** The plan's name, from the features in force. One rule. */
export function planNameOf(features: Set<string>, isAdmin: boolean): string {
  if (isAdmin) return "All Access (Admin)";
  if (features.has("engine") && features.has("programming")) return "All Access";
  if (features.has("programming")) return "AI Programming";
  if (features.has("engine")) return "Year of the Engine";
  if (features.has("research_chat")) return "AI Research";
  if (features.has("ai_chat") && features.has("nutrition")) return "AI Coach + AI Nutrition";
  if (features.has("ai_chat")) return "AI Coach";
  if (features.has("nutrition")) return "AI Nutrition";
  return "Free";
}

/** The tier the Coach's instructions are chosen by. */
export function planTierOf(features: Set<string>, isAdmin: boolean): PlanTier {
  if (isAdmin) return "all_access";
  if (features.has("engine") && features.has("programming")) return "all_access";
  if (features.has("engine")) return "engine";
  if (features.has("programming")) return "ai_programming";
  if (features.has("ai_chat")) return "coach_standalone";
  return "free_trial";
}

const count = (v: unknown): number => (typeof v === "number" && isFinite(v) && v > 0 ? Math.floor(v) : 0);

export function accountStatus(rows: AccountStatusRows, now: Date = new Date()): AccountStatus {
  const features = new Set(rows.features);
  const isAdmin = rows.role === "admin";
  const coachAccess = isAdmin || features.has("ai_chat") || features.has("engine") || features.has("programming");
  const researchAccess = isAdmin || features.has("research_chat") || (features.has("programming") && features.has("engine"));
  const day = memberDay(rows.timezone, now);
  const a = rows.allowances ?? null;
  const paid = (has: boolean) => (isAdmin ? "unlimited" : has ? "paid" : "free") as "free" | "paid" | "unlimited";

  const coachKind = paid(coachAccess);
  const coachUsed = coachKind === "free"
    ? count(rows.questionsTotal) + count(rows.standaloneReviewsTotal)
    : count(rows.questionsToday);
  const researchKind = paid(researchAccess);

  return {
    plan: {
      name: planNameOf(features, isAdmin),
      tier: planTierOf(features, isAdmin),
      features: [...features].sort(),
      is_admin: isAdmin,
      coach_access: coachAccess,
      research_access: researchAccess,
    },
    day,
    coach: allowance(coachKind, coachUsed, coachKind === "free" ? COACH_FREE_LIMIT : COACH_DAILY_LIMIT, day.ends_at),
    research_library: allowance(
      researchKind,
      researchKind === "free" ? count(a?.researchLibraryTotal) : count(a?.researchLibraryToday),
      researchKind === "free" ? RESEARCH_FREE_LIMIT : RESEARCH_DAILY_LIMIT, day.ends_at),
    research_papers: allowance(
      researchKind,
      researchKind === "free" ? count(a?.researchPapersTotal) : count(a?.researchPapersToday),
      researchKind === "free" ? RESEARCH_FREE_LIMIT : RESEARCH_DAILY_LIMIT, day.ends_at),
    human_coach: allowance(isAdmin ? "unlimited" : "paid", count(a?.humanCoachToday), HUMAN_COACH_DAILY_LIMIT, day.ends_at),
  };
}

/** True when this allowance is used up. Never for an admin. */
export function usedUp(a: Allowance): boolean {
  return a.limit != null && a.used >= a.limit;
}

/** The usage block the chat, the review and the research discussion send
 *  back with an answer, in the shape the pages already read. `plus` adds the
 *  question being answered. */
export function usagePayload(a: Allowance, plus = 0): Record<string, unknown> {
  const used = a.used + plus;
  const left = a.limit == null ? null : Math.max(0, a.limit - used);
  if (a.tier === "free") return { tier: "free", total_questions: used, free_limit: a.limit, left };
  return { tier: "paid", daily_questions: used, daily_limit: a.limit ?? COACH_DAILY_LIMIT, left, unlimited: a.tier === "unlimited", resets_at: a.resets_at };
}

/** What the Coach is told about the member's plan and questions. Facts only. */
export function coachAccountLines(s: AccountStatus): string {
  const c = s.coach;
  const plan = `PLAN ON FILE: ${s.plan.name}.`;
  if (c.tier === "unlimited") return `${plan}\nQUESTIONS: no limit applies to this account.`;
  // ONE number, already counting the question being answered: given two
  // ("used before" and "left after"), the Coach subtracted a second time
  // (preview run, 2026-12-15).
  const leftAfter = Math.max(0, (c.limit ?? 0) - c.used - 1);
  if (c.tier === "free") {
    return `${plan}\nQUESTIONS: free account, ${c.limit} questions in total, not per day. This is question ${c.used + 1} of ${c.limit}. After this answer they have ${leftAfter} left. That number already counts this question: give it as it is.`;
  }
  return `${plan}\nQUESTIONS: ${c.limit} a day across every chat, counted from their own midnight (${s.day.timezone}${s.day.timezone_on_file ? "" : ", no time zone on file"}). After this answer they have ${leftAfter} left today. That number already counts this question: when asked how many they have left, give it as it is.`;
}
