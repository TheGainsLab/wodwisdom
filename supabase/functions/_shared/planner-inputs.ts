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
import { auditSkeletonSkillNames, buildSkillsBrief } from "./skills-plan.ts";
import { buildLiftsBrief } from "./strength-plan.ts";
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
    previous_cycle: payload.previous_cycle,
  });
}

/** What the planner reads besides its typed input: the member's file (the
 *  same text every writer reads), where each lift stands, the skill ratings
 *  and what they mean, and the planner's article. Any part that is empty is
 *  left out. Nothing from the evaluation is here (2026-12-01): the planner
 *  decides the month's emphasis from the file. */
export function plannerDocument(
  memberFile: string | null,
  payload: Pick<WriterPayload, "skills" | "equipment" | "training_context" | "lifts" | "basics" | "athlete_model">,
  articles: string,
): string {
  return [
    memberFile ? memberFileBlock(memberFile) : "",
    buildLiftsBrief({
      lifts: payload.lifts,
      // deno-lint-ignore no-explicit-any
      normative: (payload.athlete_model as any)?.normative ?? null,
      goalText: payload.training_context?.goal_text ?? null,
      basics: payload.basics,
      injuriesText: payload.training_context?.injuries_constraints_text ?? null,
      coachNotes: payload.training_context?.coach_notes ?? [],
    }),
    buildSkillsBrief({
      skills: payload.skills as Record<string, string | null>,
      goalText: payload.training_context?.goal_text ?? null,
      equipment: payload.equipment,
    }),
    articles,
  ].filter(Boolean).join("\n\n");
}

/** Everything counted on a plan after the planner and sent back once on a
 *  miss: the metcon time-domain mix and rotation, and a skills day that
 *  names no skill. Never fails a job. */
export function planCounts(skeleton: SkeletonOutput, fromWeek = 1): SkeletonAuditResult {
  const mix = auditSkeletonMetconMix(skeleton, fromWeek);
  const violations = [...mix.violations, ...auditSkeletonSkillNames(skeleton, fromWeek)];
  return { rule: mix.rule, passed: violations.length === 0, violations };
}
