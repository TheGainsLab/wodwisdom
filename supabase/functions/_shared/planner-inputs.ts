/**
 * planner-inputs.ts — what the planner is sent besides the plan inputs, and
 * the counts run on what it returns. ONE place, used by the build
 * (generate-program-v3) and the dry run (metcon-dry-run), so the dry run
 * shows the planner exactly what a build would.
 */
import { movementListFor, type WriterPayload } from "./build-writer-payload.ts";
import { buildTrainingDesignInput, type TrainingDesignInput } from "./training-design-input.ts";
import type { SkeletonOutput } from "./v3-output-schema.ts";
import { auditSkeletonMetconMix, type SkeletonAuditResult } from "./v3-skeleton-audits.ts";
import { auditSkeletonSkillNames } from "./skills-plan.ts";
import { memberFileBlock } from "./writer-rules.ts";

/** The planner's typed input for one member: their training constraints,
 *  taken from a payload built now. ONE place, so a dry run sends the planner
 *  what a build sends it. */
export function plannerInputFor(payload: WriterPayload): TrainingDesignInput {
  return buildTrainingDesignInput({
    days_per_week: payload.training_context.days_per_week,
    // Null when the member never stated a session length.
    session_length_minutes: payload.training_context.session_length_minutes ?? null,
    equipment: payload.equipment,
    do_not_program: payload.training_context.injuries_structured?.do_not_program ?? [],
    // The planner names a movement only for the main lift and the skill
    // focus, so it is shown the strength and skills part of the list.
    vocabulary: movementListFor(payload, ["strength", "skills"]),
    lifts: payload.lifts,
  });
}

/** What the planner reads: the member's file (the same text every writer
 *  reads) and the planner's article. Any part that is empty is left out.
 *  Everything about the member is in the file. Until 2026-12-09 their goal,
 *  skill ratings and missing equipment were sent again here in a block of
 *  their own; what a rating means and how often a skill comes up in the
 *  sport are not about the member, and are in the planner's instructions. */
export function plannerDocument(memberFile: string, articles: string): string {
  return [memberFileBlock(memberFile), articles].filter(Boolean).join("\n\n");
}

/** The movement names the planner is shown, as a block of its own. It is our
 *  list, not a fact about the member. "" when the list is empty. */
export function plannerMovementList(names: string[]): string {
  return names.length > 0
    ? `MOVEMENT LIST (how we spell each movement; a guide, never a limit):\n${names.join(" · ")}`
    : "";
}

/** Everything counted on a plan after the planner and sent back once on a
 *  miss: the metcon time-domain mix and rotation, and a skills day that
 *  names no skill. Never fails a job. */
export function planCounts(skeleton: SkeletonOutput, fromWeek = 1): SkeletonAuditResult {
  const mix = auditSkeletonMetconMix(skeleton, fromWeek);
  const violations = [...mix.violations, ...auditSkeletonSkillNames(skeleton, fromWeek)];
  return { rule: mix.rule, passed: violations.length === 0, violations };
}
