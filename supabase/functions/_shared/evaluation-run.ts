/**
 * evaluation-run.ts — the evaluation for one run of the evaluation function
 * (founder, 2026-12-03).
 *
 * The evaluation is a read of what the member entered in the first two steps
 * of their profile, and only that (evaluation.ts EvaluationIntake). It reads
 * the profile and nothing else. A first evaluation is
 * always written fresh. When a NEW MONTH asks for one, it is written fresh
 * only if the intake changed since the member's last evaluation; otherwise
 * the last one is used again, with no AI call. Either way the month gets its
 * own saved row: the next-month step uses that row to know the month was
 * started (generate-next-month).
 *
 * "Changed" is judged by the intake mark (evaluation.ts intakeMark): any
 * tier 1 or tier 2 value, or the evaluation's instructions. An evaluation saved
 * before marks existed has none, so the first month after this ships writes
 * fresh for everyone.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { type EvaluationIntake, evaluationAsText, generateEvaluation, intakeMark, loadEvaluationIntake } from "./evaluation.ts";
import { pullLastEvaluationWithMark } from "./member-record.ts";
import { loadArchiveCutoff } from "./program-archive.ts";
import type { EvaluationOutput } from "./v2-output-schema.ts";

export interface EvaluationRun {
  evaluation: EvaluationOutput;
  analysis: string;
  /** Saved with the evaluation, for the next month to compare against. */
  mark: string;
  /** True when the member's last evaluation was used again (no AI call). */
  reused: boolean;
}

interface Deps {
  loadIntake: (supa: SupabaseClient, userId: string) => Promise<EvaluationIntake>;
  generate: (intake: EvaluationIntake) => Promise<EvaluationOutput>;
  last: (supa: SupabaseClient, userId: string, exceptId: string | null) => Promise<{ structured: unknown; analysis: string; mark: string | null } | null>;
}

const REAL: Deps = {
  loadIntake: loadEvaluationIntake,
  generate: (intake) => generateEvaluation(intake),
  last: async (supa, userId, exceptId) => pullLastEvaluationWithMark(supa, userId, await loadArchiveCutoff(supa, userId), exceptId),
};

export async function evaluationForRun(
  supa: SupabaseClient,
  userId: string,
  run: { monthNumber: number; evalId: string | null },
  deps: Deps = REAL,
): Promise<EvaluationRun> {
  const intake = await deps.loadIntake(supa, userId);
  const mark = await intakeMark(intake);
  if (run.monthNumber > 1) {
    // A failed read here must not stop the month: write fresh instead.
    const last = await deps.last(supa, userId, run.evalId).catch((e) => {
      console.warn(`[evaluation] could not read the last evaluation; writing fresh: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    });
    if (last && last.mark === mark) {
      return { evaluation: last.structured as EvaluationOutput, analysis: last.analysis, mark, reused: true };
    }
  }
  const evaluation = await deps.generate(intake);
  return { evaluation, analysis: evaluationAsText(evaluation), mark, reused: false };
}
