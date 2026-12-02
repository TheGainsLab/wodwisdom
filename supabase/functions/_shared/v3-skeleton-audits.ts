/**
 * v3-skeleton-audits.ts
 *
 * Deterministic audits for the v3 skeleton-writer output. These run
 * before the per-week fill calls — catch structural problems at the
 * skeleton layer so we don't waste fill-call tokens on a bad scaffold.
 *
 * Audit set:
 *   - structural_integrity — top-level weeks + month_plan present
 *   - day_count             — exactly 4 weeks × days_per_week days, unique nums
 *   - block_type_enum       — every block_type in the canonical 8-enum
 *   - cycle_coverage        — every day has strength + accessory + metcon
 *   - strength_fields       — strength days populate primary_lift + strength_scheme
 *   - back_to_back_primary_lift — same primary lift can't repeat on consecutive days
 *
 * Pure functions. No IO. Defensive against missing arrays (Anthropic
 * tool_use schema enforcement is imperfect — see audits.ts notes).
 */

import { metconTimeDomainOfDay } from "./metcon-composer.ts";
import { BLOCK_TYPES } from "./v2-output-schema.ts";
import { FOCUS_BEARING_BLOCK_TYPES } from "./v3-output-schema.ts";
import type {
  DaySkeleton,
  SkeletonOutput,
  WeekSkeleton,
} from "./v3-output-schema.ts";
import type { TrainingDesignInput } from "./training-design-input.ts";
import { checkAllocationInvariants } from "./training-design-invariants.ts";

export interface SkeletonAuditResult {
  rule: string;
  passed: boolean;
  violations: string[];
}

export interface SkeletonAuditContext {
  skeleton: SkeletonOutput;
  daysPerWeek: number;
  /** GROUP CLASSES: the owner's settings, which the class plan is checked
   *  against (auditSkeletonAllocation). Individual plans do not read it. */
  trainingDesignInput?: TrainingDesignInput;
}

/**
 * Metcon time-domain mix (athlete-match package, 2026-08-31) — the
 * deterministic mirror of the skeleton prompt's METCON TIME-DOMAIN MIX rule,
 * which was the clause that failed hardest in the 2026-08-31 review (an
 * "engine" goal produced four long slots + one medium per week, zero short).
 *
 * DELIBERATELY NOT part of runSkeletonAudits: that loop hard-fails the job on
 * exhaustion, and this is a quality rule, not a contract. The caller
 * (stageSkeleton) runs it separately — one retry, then accept-and-log — the
 * same tier as the composer's variety fence.
 *
 * Reads the planner's typed metcon_time_domain (a month planned before the
 * field existed is read from its text line). Runs on a first build AND on a
 * re-plan (fromWeek = the first re-planned week; founder, 2026-11-27).
 *
 * Checks per week (weeks with 3+ metcon days):
 *   - every domain present (≥1 short, ≥1 medium, ≥1 long) — deload included
 *   - no domain over ceil(n/3)+1 slots (a priority moves at most ~one slot)
 *   - the time domains do not fall on the same days as the week before
 */
export function auditSkeletonMetconMix(skeleton: SkeletonOutput, fromWeek = 1): SkeletonAuditResult {
  const violations: string[] = [];
  for (const wk of skeleton.weeks ?? []) {
    // A re-plan keeps the weeks already written: only the re-planned ones count.
    if (wk.week_num < fromWeek) continue;
    const metconDays = (wk.days ?? []).filter((d) => (d.block_types ?? []).includes("metcon"));
    // The planner's one metcon decision: a day without it is a miss.
    for (const d of metconDays) {
      if (metconTimeDomainOfDay(d) == null) {
        violations.push(`Week ${wk.week_num} Day ${d.day_num}: the metcon has no time domain — set metcon_time_domain (short, medium or long).`);
      }
    }
    const domains = metconDays.map((d) => metconTimeDomainOfDay(d)).filter((d): d is "short" | "medium" | "long" => d != null);
    const n = domains.length;
    if (n < 3) continue;
    const count = { short: 0, medium: 0, long: 0 };
    for (const d of domains) count[d]++;
    for (const dom of ["short", "medium", "long"] as const) {
      if (count[dom] === 0) {
        violations.push(
          `Week ${wk.week_num}: no ${dom} metcon across ${n} conditioning days — every week spans all three time domains (a priority biases dose within a domain, never eliminates one).`,
        );
      }
    }
    const cap = Math.ceil(n / 3) + 1;
    for (const dom of ["short", "medium", "long"] as const) {
      if (count[dom] > cap) {
        violations.push(
          `Week ${wk.week_num}: ${count[dom]}/${n} metcons are ${dom} (cap ${cap}) — a conditioning priority moves at most one slot toward its domain; express the rest as dose within the domain.`,
        );
      }
    }
  }
  // Rotation (founder, 2026-11-27): the day that carries each time domain
  // changes from week to week, so no day is always the long day. Two weeks
  // in a row with the same order is a miss. On a re-plan the first
  // re-planned week is compared with the written week before it.
  const orderOf = (wk: { days?: Array<Parameters<typeof metconTimeDomainOfDay>[0] & { block_types?: string[]; day_num: number }> }) =>
    (wk.days ?? [])
      .filter((d) => (d.block_types ?? []).includes("metcon"))
      .map((d) => `D${d.day_num} ${metconTimeDomainOfDay(d) ?? "none"}`);
  const byNum = new Map((skeleton.weeks ?? []).map((w) => [w.week_num, w]));
  for (const wk of skeleton.weeks ?? []) {
    if (wk.week_num < fromWeek) continue;
    const prev = byNum.get(wk.week_num - 1);
    if (!prev) continue;
    const now = orderOf(wk), before = orderOf(prev);
    if (now.length < 3 || now.join("|") !== before.join("|")) continue;
    violations.push(
      `Week ${wk.week_num}: the metcon time domains fall on the same days as week ${prev.week_num} (${now.join(" · ")}) — rotate them, so a day's time domain changes from week to week.`,
    );
  }
  return { rule: "metcon_time_domain_mix", passed: violations.length === 0, violations };
}

/** Allocation invariants — the skeleton's declared block_intents must match the
 *  TrainingDesignInput (every priority developed, no deprioritized develop, etc.).
 *  Warnings are logged via violations only when hard; soft warnings are dropped
 *  here (the runner surfaces them separately if needed). */
export function auditSkeletonAllocation(
  skeleton: SkeletonOutput,
  tdi: TrainingDesignInput,
): SkeletonAuditResult {
  const r = checkAllocationInvariants(tdi, skeleton);
  return { rule: "allocation_intent", passed: r.passed, violations: r.violations };
}

// ============================================================
// Defensive shape helpers
// ============================================================

function safeWeeks(s: SkeletonOutput): WeekSkeleton[] {
  return Array.isArray((s as { weeks?: unknown }).weeks) ? s.weeks : [];
}
function safeDays(w: WeekSkeleton): DaySkeleton[] {
  return Array.isArray((w as { days?: unknown }).days) ? w.days : [];
}
function safeBlockTypes(d: DaySkeleton): string[] {
  return Array.isArray((d as { block_types?: unknown }).block_types)
    ? (d.block_types as string[])
    : [];
}

// ============================================================
// Individual audits
// ============================================================

export function auditSkeletonStructural(skeleton: SkeletonOutput): SkeletonAuditResult {
  const violations: string[] = [];
  if (!Array.isArray((skeleton as { weeks?: unknown }).weeks)) {
    violations.push("Skeleton is missing the top-level `weeks` array.");
  }
  if (!skeleton.month_plan || typeof skeleton.month_plan !== "object") {
    violations.push("Skeleton is missing the top-level `month_plan` object.");
  }
  return { rule: "structural_integrity", passed: violations.length === 0, violations };
}

export function auditSkeletonDayCount(
  skeleton: SkeletonOutput,
  daysPerWeek: number,
): SkeletonAuditResult {
  const violations: string[] = [];
  const weeks = safeWeeks(skeleton);

  if (weeks.length !== 4) {
    violations.push(`Skeleton has ${weeks.length} weeks; expected exactly 4.`);
  }

  const seenWeekNums = new Set<number>();
  for (const week of weeks) {
    if (week.week_num < 1 || week.week_num > 4) {
      violations.push(`Week_num ${week.week_num} is out of range (expected 1..4).`);
    }
    if (seenWeekNums.has(week.week_num)) {
      violations.push(`Duplicate week_num: ${week.week_num}.`);
    }
    seenWeekNums.add(week.week_num);

    const days = safeDays(week);
    if (days.length !== daysPerWeek) {
      violations.push(
        `Week ${week.week_num} has ${days.length} days; expected exactly ${daysPerWeek}.`,
      );
    }

    const seenDayNums = new Set<number>();
    for (const day of days) {
      if (day.day_num < 1 || day.day_num > daysPerWeek) {
        violations.push(
          `Week ${week.week_num} day_num ${day.day_num} is out of range (expected 1..${daysPerWeek}).`,
        );
      }
      if (seenDayNums.has(day.day_num)) {
        violations.push(`Week ${week.week_num} duplicate day_num: ${day.day_num}.`);
      }
      seenDayNums.add(day.day_num);
    }
  }
  return { rule: "day_count", passed: violations.length === 0, violations };
}

export function auditSkeletonBlockTypeEnum(skeleton: SkeletonOutput): SkeletonAuditResult {
  const allowed = new Set<string>(BLOCK_TYPES);
  const violations: string[] = [];
  for (const week of safeWeeks(skeleton)) {
    for (const day of safeDays(week)) {
      for (const bt of safeBlockTypes(day)) {
        if (!allowed.has(bt)) {
          violations.push(
            `Week ${week.week_num} Day ${day.day_num}: block_type "${bt}" is not in the canonical 8-enum (${BLOCK_TYPES.join(", ")}).`,
          );
        }
      }
    }
  }
  return { rule: "block_type_enum", passed: violations.length === 0, violations };
}

export function auditSkeletonCoverage(skeleton: SkeletonOutput): SkeletonAuditResult {
  const violations: string[] = [];
  for (const week of safeWeeks(skeleton)) {
    for (const day of safeDays(week)) {
      const types = new Set(safeBlockTypes(day));
      // Active-recovery exception (2026-08-10): the prompt explicitly permits
      // dedicated recovery days "replacing strength + metcon" — the audit must
      // not contradict it. Accessory is still required (light touches remain).
      if (types.has("active-recovery")) {
        if (!types.has("accessory")) {
          violations.push(
            `Week ${week.week_num} Day ${day.day_num}: active-recovery day still requires an accessory block for light touches.`,
          );
        }
        continue;
      }
      if (!types.has("strength")) {
        violations.push(
          `Week ${week.week_num} Day ${day.day_num}: missing required strength block.`,
        );
      }
      if (!types.has("accessory")) {
        violations.push(
          `Week ${week.week_num} Day ${day.day_num}: missing required accessory block.`,
        );
      }
      if (!types.has("metcon")) {
        violations.push(
          `Week ${week.week_num} Day ${day.day_num}: missing required metcon block.`,
        );
      }
    }
  }
  return { rule: "cycle_coverage", passed: violations.length === 0, violations };
}

export function auditSkeletonStrengthFields(skeleton: SkeletonOutput): SkeletonAuditResult {
  const violations: string[] = [];
  for (const week of safeWeeks(skeleton)) {
    for (const day of safeDays(week)) {
      const types = safeBlockTypes(day);
      if (types.includes("strength")) {
        if (!day.primary_lift || day.primary_lift.trim() === "") {
          violations.push(
            `Week ${week.week_num} Day ${day.day_num}: strength block present but primary_lift is missing or empty.`,
          );
        }
        if (!day.strength_scheme || day.strength_scheme.trim() === "") {
          violations.push(
            `Week ${week.week_num} Day ${day.day_num}: strength block present but strength_scheme is missing or empty.`,
          );
        }
      }
    }
  }
  return { rule: "strength_fields", passed: violations.length === 0, violations };
}

/**
 * Every strength, skills, accessory and metcon block a day declares says what
 * it is for, in the planner's own field for it: the skills block by
 * skill_names, the strength block by primary_lift, the accessory block by
 * accessory_focus, the metcon by metcon_time_domain. A group class (and a
 * month planned before those fields) says it with a block_intents entry
 * instead; either counts. A typed comparison: no name is read.
 */
export function auditSkeletonBlocksAccountedFor(skeleton: SkeletonOutput): SkeletonAuditResult {
  const violations: string[] = [];
  const focusBearing = new Set<string>(FOCUS_BEARING_BLOCK_TYPES);
  for (const wk of safeWeeks(skeleton)) {
    for (const day of safeDays(wk)) {
      const intentTypes = new Set<string>((day.block_intents ?? []).map((bi) => bi.block_type));
      const named = (day as { skill_names?: unknown }).skill_names;
      const decided = new Set<string>([
        ...(Array.isArray(named) && named.length > 0 ? ["skills"] : []),
        ...((day.primary_lift ?? "").trim() ? ["strength"] : []),
        ...(((day as { accessory_focus?: string }).accessory_focus ?? "").trim() ? ["accessory"] : []),
        ...(day.metcon_time_domain ? ["metcon"] : []),
      ]);
      for (const bt of safeBlockTypes(day)) {
        if (focusBearing.has(bt) && !intentTypes.has(bt) && !decided.has(bt)) {
          violations.push(`Week ${wk.week_num} Day ${day.day_num}: block_types declares "${bt}" but nothing says what it is for.`);
        }
      }
    }
  }
  return { rule: "blocks_accounted_for", passed: violations.length === 0, violations };
}

// ============================================================
// Runner
// ============================================================

export interface SkeletonAuditRunResult {
  passed: boolean;
  failures: SkeletonAuditResult[];
  all: SkeletonAuditResult[];
}

export function runSkeletonAudits(ctx: SkeletonAuditContext): SkeletonAuditRunResult {
  // Structural pre-check — if weeks isn't an array, downstream audits
  // can't iterate meaningfully. Short-circuit cleanly.
  const structural = auditSkeletonStructural(ctx.skeleton);
  if (!structural.passed) {
    return { passed: false, failures: [structural], all: [structural] };
  }
  const all: SkeletonAuditResult[] = [
    auditSkeletonDayCount(ctx.skeleton, ctx.daysPerWeek),
    auditSkeletonBlockTypeEnum(ctx.skeleton),
    auditSkeletonCoverage(ctx.skeleton),
    auditSkeletonStrengthFields(ctx.skeleton),
    // Removed 2026-12-02 (word-matching, now the planner's instructions):
    // the same main lift on consecutive days (compared the two names), and
    // "the plan text promises a lift no day programs" (matched lift names in
    // the text against a list of 16).
    auditSkeletonBlocksAccountedFor(ctx.skeleton),
  ];
  const failures = all.filter((r) => !r.passed);
  return { passed: failures.length === 0, failures, all };
}

export function formatSkeletonViolationsForRetry(failures: SkeletonAuditResult[]): string {
  if (failures.length === 0) return "";
  const lines: string[] = [];
  lines.push(
    "Your previous skeleton failed the checks below. Fix these violations in your regenerated skeleton. Do NOT explain — just emit a corrected skeleton via the emit_skeleton tool.",
  );
  lines.push("");
  for (const failure of failures) {
    lines.push(`[${failure.rule}]`);
    for (const v of failure.violations) {
      lines.push(`  - ${v}`);
    }
    lines.push("");
  }
  return lines.join("\n").trimEnd();
}

export function summarizeSkeletonAuditRun(result: SkeletonAuditRunResult): string {
  const parts = result.all.map(
    (r) => `${r.rule}=${r.passed ? "ok" : `FAIL(${r.violations.length})`}`,
  );
  return parts.join(" ");
}
