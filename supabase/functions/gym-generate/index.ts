/**
 * gym-generate/index.ts — the staged gym cohort generation worker.
 *
 * RESUMABLE PER-STAGE DISPATCHER for the gym path — the mirror of
 * generate-program-v3's fix, on gym_program_jobs (see gym-dispatcher.ts and the
 * 20260707200000 migration for why: the old synchronous cohort run could never
 * finish inside the platform wall-clock).
 *
 * Stages: skeleton → fill_week_1..4 → benchmark_audit →
 *         safety_review →
 *         saving → complete.
 *
 * Every stage's actual work is the SAME Engine pipeline code the synchronous
 * path used (generateSkeletonWithAudits, callWeekFill, auditOutput,
 * finishWrittenWeeks,
 * persistCohortResult) — the stage functions are ports of
 * generate-program-v3's stages with retail's payload/tdi swapped for the cohort
 * envelope the cron seeds into resume_state. Nothing in the pipeline itself
 * changes.
 *
 * Owner-review gate: a job created with pause_after_skeleton=true parks at
 * status='awaiting_approval' after the skeleton stage (skeleton_json holds the
 * reviewable artifact). POST { approve_job_id } resumes it at fill_week_1.
 *
 * Kickoff lives in gym-cohort-cron (claims the due gym, builds envelope +
 * roster, creates the job, fires stage 1). This function accepts:
 *   - { resume_job_id }  service-key bearer — self-retrigger / reaper re-dispatch
 *   - { approve_job_id } service-key bearer OR x-cron-key — owner approval
 */

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/cors.ts";
import type { WriterOutput } from "../_shared/v2-output-schema.ts";
import { getDomainPack } from "../_shared/domain-packs/registry.ts";
import type { SkeletonOutput } from "../_shared/v3-output-schema.ts";
import { auditSessionBudget, budgetRetryMessage } from "../_shared/gym-session-budget.ts";
import {
  callSkeletonWriter,
  callWeekFill,
  finishWrittenWeeks,
  generateSkeletonWithAudits,
} from "../_shared/engine/pipeline.ts";
import type { EngineGenerateResult } from "../_shared/engine/contract.ts";
import { persistCohortResult } from "../_shared/cohort/persist-cohort-result.ts";
import {
  enqueueSignatureDraftsForWeeks,
  formatEnqueueStats,
  triggerDraftWorker,
} from "../_shared/signature-draft-queue.ts";
import {
  type GymProgramJobRow,
  type GymResumeState,
  type GymStage,
  type GymStageOutcome,
  gymSelfRetrigger,
  runGymStageWithLease,
} from "../_shared/gym-dispatcher.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const GYM_COHORT_CRON_KEY = Deno.env.get("GYM_COHORT_CRON_KEY");

/** Into safety_review: the final output and what the form check recorded. */
function toSafety(rs: GymResumeState, output: WriterOutput, residualFailures: unknown[]): GymResumeState {
  return { ...rs, output, residualFailures };
}

// ============================================================
// Session-time budget audit (gym-local — a CLASS runs on a clock).
// Estimator + audit live in _shared/gym-session-budget.ts (pure, unit-tested);
// this file owns the retry policy around them.
// ============================================================

/** Extra writer attempts dedicated to the budget audit (structural audits keep
 *  their own loop inside generateSkeletonWithAudits). */
const BUDGET_RETRIES = 2;

async function generateSkeletonWithinBudget(
  rs: GymResumeState,
  pack: ReturnType<typeof getDomainPack>,
): Promise<{ skeleton: SkeletonOutput; budgetWarnings: string[] }> {
  const tdi = rs.tdi!;
  let skeleton = await generateSkeletonWithAudits(tdi, pack);

  const budget = tdi.session_length_minutes;
  if (budget == null || budget <= 0) return { skeleton, budgetWarnings: [] };

  // Best-so-far pair: a retry is adopted only if it strictly reduces the
  // violation count, so a regressing candidate can't worsen what ships.
  let best = { skeleton, violations: auditSessionBudget(skeleton, budget) };
  for (let attempt = 1; attempt <= BUDGET_RETRIES && best.violations.length > 0; attempt++) {
    console.log(
      `[gym-generate] session-budget audit: ${best.violations.length} day(s) over ${budget} min; retry ${attempt}/${BUDGET_RETRIES}`,
    );
    // Budget findings never hard-fail the job — a transient LLM error on a
    // retry (429/5xx/timeout) is just a failed attempt; a structurally-valid
    // skeleton is already in hand.
    let candidate: SkeletonOutput;
    try {
      candidate = await callSkeletonWriter(tdi, budgetRetryMessage(best.violations, budget), pack);
    } catch (err) {
      console.warn(`[gym-generate] budget-retry writer call failed (attempt ${attempt}); keeping prior skeleton:`, err);
      continue;
    }
    const structural = pack.audits.runSkeleton({
      skeleton: candidate,
      daysPerWeek: tdi.days_per_week,
      trainingDesignInput: tdi,
    });
    if (!structural.passed) {
      // A budget retry must never trade a time problem for a structural one.
      console.warn(
        `[gym-generate] budget-retry skeleton failed structural audits (${pack.audits.summarizeSkeleton(structural)}); keeping prior skeleton`,
      );
      continue;
    }
    const candidateViolations = auditSessionBudget(candidate, budget);
    if (candidateViolations.length < best.violations.length) {
      best = { skeleton: candidate, violations: candidateViolations };
    } else {
      console.log(
        `[gym-generate] budget-retry did not improve (${candidateViolations.length} vs ${best.violations.length} violations); keeping prior skeleton`,
      );
    }
  }

  if (best.violations.length > 0) {
    console.warn(`[gym-generate] session-budget audit unresolved after ${BUDGET_RETRIES} retries — shipping with warnings:`);
    for (const v of best.violations) console.warn(`  - ${v}`);
  } else {
    console.log(`[gym-generate] session-budget audit: all days fit ${budget} min`);
  }
  return { skeleton: best.skeleton, budgetWarnings: best.violations };
}

// ============================================================
// Stages — ports of generate-program-v3's stages onto the cohort envelope.
// ============================================================

async function stageSkeleton(
  job: GymProgramJobRow,
  rs: GymResumeState,
): Promise<GymStageOutcome> {
  const pack = getDomainPack(rs.domain_pack);
  const { skeleton, budgetWarnings } = await generateSkeletonWithinBudget(rs, pack);
  console.log(`[gym-generate] skeleton passed audits (gym ${rs.gym_id})`);
  return {
    next: "fill_week_1",
    resumeState: { ...rs, skeleton, weeks: [], budgetWarnings },
    displayStage: "skeleton_done",
    // Mirror to skeleton_json + surface the budget findings in result_json — the
    // review desk polls `status` (which excludes resume_state), so a paused job
    // must expose the over-budget days HERE for the owner to weigh before
    // approving. The saving stage overwrites result_json with the full result
    // (which also carries session_budget_warnings), so this stays consistent.
    extraPatch: {
      skeleton_json: skeleton,
      result_json: { session_budget_warnings: budgetWarnings },
    },
    // The owner-review gate (thesis layer 1). False on shakedown runs.
    pause: job.pause_after_skeleton,
  };
}

async function stageFillWeek(
  _job: GymProgramJobRow,
  rs: GymResumeState,
  weekNum: number,
): Promise<GymStageOutcome> {
  const pack = getDomainPack(rs.domain_pack);
  const priorWeeks = rs.weeks ?? [];
  const wk = await callWeekFill(rs.payload!, rs.skeleton!, weekNum, priorWeeks, "", pack);
  const weeks = [...priorWeeks, wk];
  const next: GymStage = weekNum < 4 ? (`fill_week_${weekNum + 1}` as GymStage) : "benchmark_audit";
  return { next, resumeState: { ...rs, weeks }, displayStage: next };
}

async function stageBenchmarkAudit(
  _job: GymProgramJobRow,
  rs: GymResumeState,
): Promise<GymStageOutcome> {
  const pack = getDomainPack(rs.domain_pack);
  const payload = rs.payload!;
  const skeleton = rs.skeleton!;
  const output: WriterOutput = { month_plan: skeleton.month_plan, weeks: rs.weeks ?? [] };

  // Finish-time estimates, the weight-above-max guard, and the form check's
  // lines for the record (form-check.ts). Nothing rewrites a block: the block
  // rewriter is gone (2026-12-02).
  const finished = await finishWrittenWeeks(output, payload, skeleton, pack);
  for (const line of finished.guardLog) console.log(`[gym-generate] weight lowered to the max: ${line}`);
  if (finished.formProblems.length > 0) {
    console.warn(`[gym-generate] shipping with ${finished.formProblems.length} form problem(s) recorded`);
  }
  return { next: "safety_review", resumeState: toSafety(rs, output, finished.formProblems), displayStage: "safety_review" };
}

async function stageSafetyReview(
  _job: GymProgramJobRow,
  rs: GymResumeState,
): Promise<GymStageOutcome> {
  // ADVISORY ONLY — never regenerates (same rule as retail + run-engine).
  const pack = getDomainPack(rs.domain_pack);
  const payload = rs.payload!;
  const output = rs.output!;
  const safety = await pack.safety.review(
    output,
    payload.training_context.goal_text,
    payload.training_context.injuries_constraints_text,
  );

  if (safety.errored) {
    console.warn("[gym-generate] safety-review errored; proceeding:", safety.reasoning);
  } else if (!safety.safe) {
    console.warn(`[gym-generate] safety review flagged issues — LOGGED ONLY, no regeneration: ${safety.reasoning}`);
  }

  return {
    next: "saving",
    resumeState: { ...rs, safety: { safe: safety.safe, reasoning: safety.reasoning, errored: !!safety.errored } },
    displayStage: "saving",
  };
}

async function stageSaving(
  supa: SupabaseClient,
  job: GymProgramJobRow,
  rs: GymResumeState,
): Promise<GymStageOutcome> {
  const pack = getDomainPack(rs.domain_pack);
  const output = rs.output!;
  const skeleton = rs.skeleton!;
  const safety = rs.safety ?? { safe: true, reasoning: "", errored: true };

  // Save-path sanitizers — the same always-run finish steps as run-engine/v3.
  const stripped = pack.finish.stripInternalMarkers(output);
  if (stripped.patched > 0) {
    console.log(`[gym-generate] stripped ${stripped.patched} internal marker(s) from labels/schemes`);
  }
  const labelFix = pack.finish.enforceNoLabelOnCoachedBlocks(output);
  if (labelFix.patched > 0) {
    console.log(`[gym-generate] dropped ${labelFix.patched} redundant block_label(s) from coached blocks`);
  }

  // Idempotency gate (mirrors retail's program_months marker): claim this job's
  // save. cohort_program_id present on the marker = a prior attempt fully
  // persisted → reuse it. Marker present but id null = a prior worker died
  // between marker and persist → clear and redo.
  let cohortProgramId: string | null = null;
  const { error: markerErr } = await supa
    .from("gym_program_job_saves")
    .insert({ job_id: job.id });
  if (markerErr) {
    const isDup = markerErr.code === "23505" || /duplicate key|already exists/i.test(markerErr.message ?? "");
    if (!isDup) throw new Error(`gym_program_job_saves marker insert failed: ${markerErr.message}`);
    const { data: marker } = await supa
      .from("gym_program_job_saves")
      .select("cohort_program_id")
      .eq("job_id", job.id)
      .maybeSingle();
    cohortProgramId = (marker as { cohort_program_id: string | null } | null)?.cohort_program_id ?? null;
    if (cohortProgramId) {
      console.log(`[gym-generate] job ${job.id} already persisted ${cohortProgramId}; idempotent skip`);
    }
  }

  if (!cohortProgramId) {
    // Deterministic per-member scaling (no LLM) + the ONE shared persist path.
    const result: EngineGenerateResult = {
      mode: "cohort",
      tenant_id: rs.gym_id,
      domain_pack: pack.id,
      programs: [{
        athlete_ref: null,
        output,
        skeleton,
        residual_audit_failures: rs.residualFailures ?? [],
        safety,
      }],
      // Decision 11: the gym program has no per-member scaling (gym-level inputs
      // only). Caller-supplied rosters live in the Engine API (engine-generate).
      scalings: [],
    };
    try {
      const persisted = await persistCohortResult(supa, result);
      cohortProgramId = persisted.cohort_program_id;
    } catch (persistErr) {
      // Undo the marker so a legitimate retry can redo the save.
      await supa.from("gym_program_job_saves").delete().eq("job_id", job.id).then(() => {}, () => {});
      throw persistErr;
    }
    await supa
      .from("gym_program_job_saves")
      .update({ cohort_program_id: cohortProgramId })
      .eq("job_id", job.id)
      .then(() => {}, () => {});
  }

  // Signature queue (rev-61 automation chain, link 1): enqueue the cohort
  // program's metcon structures and kick the drafting worker — the
  // highest-leverage dedup case, since one class structure serves every
  // member. After the persist, never throws.
  try {
    const sigStats = await enqueueSignatureDraftsForWeeks(supa, output.weeks ?? [], "gym-generate");
    console.log(`[gym-generate] signature enqueue: ${formatEnqueueStats(sigStats)}`);
    if (sigStats.enqueued > 0) await triggerDraftWorker(SUPABASE_URL, SUPABASE_SERVICE_KEY);
  } catch (sigErr) {
    console.warn("[gym-generate] signature enqueue error (non-fatal):", sigErr);
  }

  // Success stamp on the gym config (moved here from the old cron — only a
  // PERSISTED program counts as generated). Non-fatal, like the old cron.
  const { error: stampErr } = await supa
    .from("gym_cohort_configs")
    .update({ last_generated_at: new Date().toISOString(), attempt_count: 0, next_attempt_at: null })
    .eq("gym_id", rs.gym_id);
  if (stampErr) {
    console.error("[gym-generate] success stamp failed:", rs.gym_id, stampErr.message);
  }

  const elapsedMs = rs.startedAtMs ? Date.now() - rs.startedAtMs : null;
  console.log(
    `[gym-generate] complete: gym ${rs.gym_id} program ${cohortProgramId} elapsed=${elapsedMs}ms safe=${safety.safe}`,
  );

  return {
    next: "complete",
    resumeState: rs,
    complete: {
      cohortProgramId,
      resultJson: {
        cohort_program_id: cohortProgramId,
        safety,
        residual_audit_failures: rs.residualFailures ?? [],
        session_budget_warnings: rs.budgetWarnings ?? [],
        elapsed_ms: elapsedMs,
      },
    },
  };
}

// ============================================================
// runStage — routes the job's current next_stage through the lease harness.
// ============================================================

async function runStage(jobId: string): Promise<void> {
  const supa = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
  const { data: job } = await supa
    .from("gym_program_jobs")
    .select("next_stage, status")
    .eq("id", jobId)
    .maybeSingle();
  if (!job?.next_stage || job.status !== "processing") return; // complete/failed/paused
  const stage = job.next_stage as GymStage;

  switch (stage) {
    case "skeleton":
      return runGymStageWithLease(supa, jobId, stage, (j, rs) => stageSkeleton(j, rs));
    case "fill_week_1":
    case "fill_week_2":
    case "fill_week_3":
    case "fill_week_4": {
      const weekNum = parseInt(stage.slice("fill_week_".length), 10);
      return runGymStageWithLease(supa, jobId, stage, (j, rs) => stageFillWeek(j, rs, weekNum));
    }
    case "benchmark_audit":
      return runGymStageWithLease(supa, jobId, stage, (j, rs) => stageBenchmarkAudit(j, rs));
    case "safety_review":
      return runGymStageWithLease(supa, jobId, stage, (j, rs) => stageSafetyReview(j, rs));
    case "saving":
      return runGymStageWithLease(supa, jobId, stage, (j, rs) => stageSaving(supa, j, rs));
    default:
      console.error(`[gym-generate] unknown stage: ${stage}`);
  }
}

// ============================================================
// HTTP handler — resume (self-retrigger / reaper) or approve (owner sign-off).
// Job CREATION lives in gym-cohort-cron.
// ============================================================

Deno.serve(async (req) => {
  const cors = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...cors, "Content-Type": "application/json" },
    });

  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  try {
    const body = await req.json().catch(() => ({}));
    const bearer = (req.headers.get("Authorization") ?? "").replace("Bearer ", "");
    const isService = bearer === SUPABASE_SERVICE_KEY;
    const isCronKey = !!GYM_COHORT_CRON_KEY && req.headers.get("x-cron-key") === GYM_COHORT_CRON_KEY;

    // ── Resume: self-retrigger / reaper re-dispatch. Service-only. ────────────
    const resumeJobId: string | null = body?.resume_job_id ?? null;
    if (resumeJobId) {
      if (!isService) return json({ error: "forbidden" }, 401);
      // deno-lint-ignore no-explicit-any
      (globalThis as any).EdgeRuntime?.waitUntil?.(runStage(resumeJobId));
      return json({ ok: true, resumed: resumeJobId }, 202);
    }

    // ── Approve: resume a job parked at awaiting_approval (the owner signed the
    // skeleton). Service key or the cron key (the portal's consumer-keyed
    // approve endpoint is the follow-up; this is the seam it will call).
    const approveJobId: string | null = body?.approve_job_id ?? null;
    if (approveJobId) {
      if (!isService && !isCronKey) return json({ error: "forbidden" }, 401);
      const supa = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
      const { data, error } = await supa
        .from("gym_program_jobs")
        .update({ status: "processing", stage: "approved_resuming", updated_at: new Date().toISOString() })
        .eq("id", approveJobId)
        .eq("status", "awaiting_approval")
        .select("id, next_stage");
      if (error) return json({ error: "approve_failed", detail: error.message }, 500);
      if (!data || data.length === 0) {
        return json({ error: "not_awaiting_approval", detail: "job not found or not awaiting approval" }, 409);
      }
      await gymSelfRetrigger(approveJobId);
      return json({ ok: true, approved: approveJobId, resuming_at: data[0].next_stage }, 202);
    }

    return json({ error: "bad_request", detail: "expected resume_job_id or approve_job_id" }, 400);
  } catch (err) {
    console.error("[gym-generate] unhandled:", err);
    return json({ error: "internal", detail: err instanceof Error ? err.message : "unknown" }, 500);
  }
});
