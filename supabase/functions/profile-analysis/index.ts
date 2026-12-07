/**
 * profile-analysis — async job pattern.
 *
 * On request: validates auth + tier gate, inserts a profile_evaluations
 * row with status='pending', kicks the Claude work into a background task
 * via EdgeRuntime.waitUntil, and returns the evaluation_id immediately
 * (~1s). The client polls profile-analysis-status until status='complete'
 * or 'failed'.
 *
 * This pattern is required because the full synchronous analysis runs
 * many seconds (payload build + Claude call), which iOS Safari routinely
 * aborts with a "TypeError: Load failed" error when the device locks or
 * the tab backgrounds.
 *
 * The evaluation is written by an AI from the member's bundle
 * (buildWriterPayload, made from the member record) as five parts: see
 * _shared/evaluation.ts. The five parts are stored in structured_evaluation
 * and, as one text, in `analysis`.
 *
 * The same function writes the MONTH IN REVIEW when a program build asks for
 * it ({ month_review: true }, service calls only): see _shared/month-review.ts.
 */

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/cors.ts";
import { getTierStatus } from "../_shared/tier-status.ts";
import { evaluationForRun } from "../_shared/evaluation-run.ts";
import { loadMemberProfile } from "../_shared/member-record.ts";
import { profileSnapshotOf } from "../_shared/evaluation-snapshot.ts";
import { writeMonthReview } from "../_shared/month-review.ts";
import { ALERT_EMAIL, buildEvalCompletedAlert, sendViaResend } from "../_shared/checkout-emails.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

/** Background task: does the heavy work and writes result back to the evaluation row. */
async function runAnalysis(
  evalId: string,
  userId: string,
  monthNumber: number,
  creditConsumed = false,
  notifyAdmin = false,
): Promise<void> {
  const supa = createClient(SUPABASE_URL!, SUPABASE_SERVICE_KEY!);
  const start = Date.now();
  console.log(`[profile-analysis] Job ${evalId} start (month ${monthNumber})`);
  try {
    await supa
      .from("profile_evaluations")
      .update({ status: "processing" })
      .eq("id", evalId);

    // The evaluation is written by an AI straight from the member's bundle,
    // which is made from the member record (2026-12-03). It used to be
    // rendered from a stored coach state; there is none now, and nothing is
    // reused: each run reads the member as they are.
    //
    // A new month writes fresh only when the member's intake changed since
    // their last evaluation; otherwise that one is used again, with no AI
    // call (evaluation-run.ts). The row is saved either way.
    const { evaluation, analysis, mark, reused } = await evaluationForRun(supa, userId, { monthNumber, evalId });
    if (reused) console.log(`[profile-analysis] Job ${evalId}: intake unchanged, last evaluation used again`);
    const { data: started } = await supa.from("profile_evaluations").select("profile_snapshot").eq("id", evalId).maybeSingle();

    await supa
      .from("profile_evaluations")
      .update({
        analysis,
        structured_evaluation: evaluation,
        profile_snapshot: { ...((started?.profile_snapshot as Record<string, unknown> | null) ?? {}), intake_mark: mark },
        evaluation_version: "v2",
        status: "complete",
        ready_at: new Date().toISOString(),
      })
      .eq("id", evalId);

    const elapsed = ((Date.now() - start) / 1000).toFixed(1);
    console.log(`[profile-analysis] Job ${evalId} complete in ${elapsed}s (${analysis.length} chars)`);

    // Warm-lead alert: a person just ran their evaluation (never fired for
    // service-initiated regenerations or monthly continuations). Best-effort —
    // the eval is already saved; an alert failure must not mark the job failed.
    if (notifyAdmin) {
      try {
        const { data: prof } = await supa
          .from("profiles").select("email, full_name").eq("id", userId).maybeSingle();
        const { subject, html } = buildEvalCompletedAlert({
          email: prof?.email ?? null,
          fullName: prof?.full_name ?? null,
          userId,
          headline: evaluation.headline_takeaway ?? null,
        });
        const messageId = await sendViaResend(ALERT_EMAIL, subject, html);
        console.log(`[profile-analysis] eval-completed alert ${messageId ? "sent" : "FAILED"} for ${prof?.email ?? userId}`);
      } catch (alertErr) {
        console.error(`[profile-analysis] eval-completed alert error:`, alertErr);
      }
    }
  } catch (e) {
    const message = (e as Error).message || "Analysis failed";
    const elapsed = ((Date.now() - start) / 1000).toFixed(1);
    console.error(`[profile-analysis] Job ${evalId} FAILED after ${elapsed}s:`, message);
    // A failure must not cost a free user their only evaluation — hand the
    // consumed credit back so a retry is possible.
    if (creditConsumed) {
      // A named exception to "the member record is the only reader of the
      // profile": this reads one billing counter to write it back plus one.
      const { data: ap } = await supa
        .from("athlete_profiles")
        .select("eval_credits_remaining")
        .eq("user_id", userId)
        .maybeSingle();
      const { error: refundErr } = await supa
        .from("athlete_profiles")
        .update({ eval_credits_remaining: (ap?.eval_credits_remaining ?? 0) + 1 })
        .eq("user_id", userId);
      if (refundErr) console.error(`[profile-analysis] Job ${evalId} credit refund failed:`, refundErr);
      else console.log(`[profile-analysis] Job ${evalId} refunded eval credit`);
    }
    try {
      await supa
        .from("profile_evaluations")
        .update({
          status: "failed",
          error: message,
          ready_at: new Date().toISOString(),
        })
        .eq("id", evalId);
    } catch (cleanupErr) {
      console.error(`[profile-analysis] Job ${evalId} failed to mark failure:`, cleanupErr);
    }
  }
}

Deno.serve(async (req) => {
  const cors = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...cors, "Content-Type": "application/json" },
      });
    }

    const supa = createClient(SUPABASE_URL!, SUPABASE_SERVICE_KEY!);
    const token = authHeader.replace("Bearer ", "");

    // Auth: internal server-to-server (generate-next-month / webhook / cron pass
    // x-webhook-user-id + the service-role key) OR a user JWT. Service calls
    // (continuation + v1→v3 migration) trust the header and skip the credit gate.
    const webhookUserId = req.headers.get("x-webhook-user-id");
    const isServiceCall = !!webhookUserId && token === SUPABASE_SERVICE_KEY;
    let userId: string;
    if (isServiceCall) {
      userId = webhookUserId!;
    } else {
      const { data: { user }, error: authErr } = await supa.auth.getUser(token);
      if (authErr || !user) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { ...cors, "Content-Type": "application/json" },
        });
      }
      userId = user.id;
    }

    // The request, read once.
    // deno-lint-ignore no-explicit-any
    const body: any = await req.json().catch(() => ({}));

    // MONTH IN REVIEW (2026-12-03): a program build asks for the review of
    // the cycle the member just finished. Service calls only. Answered at
    // once; the review is written in the background and saved as that month's
    // training evaluation. Nothing waits for it, and a failure is only logged.
    if (body?.month_review === true) {
      if (!isServiceCall) {
        return new Response(JSON.stringify({ error: "Forbidden" }), {
          status: 403,
          headers: { ...cors, "Content-Type": "application/json" },
        });
      }
      const request = {
        monthNumber: typeof body.month_number === "number" ? body.month_number : 1,
        programId: typeof body.program_id === "string" ? body.program_id : null,
        visible: body.visible === true,
        onlyIfMissing: body.only_if_missing === true,
      };
      // deno-lint-ignore no-explicit-any
      (globalThis as any).EdgeRuntime?.waitUntil?.(
        writeMonthReview(supa, userId, request).then(
          (outcome) => console.log(`[profile-analysis] month in review (month ${request.monthNumber}, user ${userId}): ${outcome}`),
          (e) => console.error(`[profile-analysis] month in review FAILED (month ${request.monthNumber}, user ${userId}):`, e instanceof Error ? e.message : String(e)),
        ),
      );
      return new Response(JSON.stringify({ ok: true, month_review: "started" }), {
        status: 202,
        headers: { ...cors, "Content-Type": "application/json" },
      });
    }

    // The profile comes from the member record (2026-12-06). A read that
    // FAILED is not an empty profile: stop here, before any credit is taken,
    // rather than tell a member with a finished profile to finish it (or, for
    // a scheduled month, save an evaluation beside an empty profile copy).
    // A scheduled month that stops here is started again by the daily
    // reconciler (reconcile-programming-months).
    const profileRead = await loadMemberProfile(supa, userId);
    if (profileRead.status === "failed") {
      console.error(JSON.stringify({ tag: "profile_read_failed", fn: "profile-analysis", user: userId, effect: "evaluation not started", error: profileRead.error ?? null }));
      return new Response(
        JSON.stringify({ error: "PROFILE_UNAVAILABLE", message: "We couldn't load your profile. Please try again." }),
        { status: 503, headers: { ...cors, "Content-Type": "application/json" } }
      );
    }
    const athleteProfile = profileRead.data;

    // Tier-completeness gate is a USER-onboarding guard (don't run a first eval
    // on an unfinished profile). Service calls (continuation + v1→v3 migration)
    // are for established users with prior programs/evals — skip it; the payload
    // builder handles unrated fields gracefully.
    const tierStatus = getTierStatus(athleteProfile);
    if (!isServiceCall && !tierStatus.canRunEval) {
      const missing = [
        ...tierStatus.tier1.missing.map((f) => `basics.${f}`),
        ...tierStatus.tier2.missing.map((f) => `athletic.${f}`),
      ];
      return new Response(
        JSON.stringify({
          error: "TIER_INCOMPLETE",
          message: "Finish your Basics, key lifts, a 2k row, and one run (mile or 5k) to run your free evaluation.",
          missing_fields: missing,
        }),
        { status: 400, headers: { ...cors, "Content-Type": "application/json" } }
      );
    }

    const monthNumber: number = body?.month_number ?? 1;
    const programId: string | null = body?.program_id ?? null;
    const isContinuation = monthNumber > 1;

    // Credit gate. Free users get one manual eval (month_number=1).
    // Admins bypass. Service calls (continuation + v1→v3 migration, run on the
    // user's behalf by the cron/webhook) don't consume the pool either — those
    // are bundled with the active subscription.
    let creditConsumed = false;
    if (!isContinuation && !isServiceCall) {
      const { data: profile } = await supa
        .from("profiles")
        .select("role")
        .eq("id", userId)
        .maybeSingle();
      const isAdmin = profile?.role === "admin";

      if (!isAdmin) {
        const { data: remaining, error: creditErr } = await supa.rpc(
          "consume_eval_credit",
          { p_user_id: userId }
        );
        if (!creditErr && remaining != null && remaining >= 0) creditConsumed = true;
        if (creditErr) {
          console.error("consume_eval_credit failed:", creditErr);
          return new Response(
            JSON.stringify({ error: "Failed to start evaluation" }),
            { status: 500, headers: { ...cors, "Content-Type": "application/json" } }
          );
        }
        if (remaining == null || remaining < 0) {
          return new Response(
            JSON.stringify({
              error: "EVALUATION_LIMIT_REACHED",
              message: "You've used your free evaluation. Subscribers receive ongoing monthly analysis automatically.",
            }),
            { status: 403, headers: { ...cors, "Content-Type": "application/json" } }
          );
        }
      }
    }

    // Insert the job row with status='pending' and the profile snapshot.
    // Analysis is populated by the background task.
    const evalRow: Record<string, unknown> = {
      user_id: userId,
      analysis: null,
      status: "pending",
      month_number: monthNumber,
      visible: isContinuation ? false : true,
      // Only person-initiated evals alert the founder / enter the follow-up
      // window — service regenerations and continuations stay out of the funnel.
      initiated_by: isServiceCall ? "service" : "user",
      profile_snapshot: profileSnapshotOf(athleteProfile),
    };

    if (programId) evalRow.program_id = programId;

    const { data: savedEval, error: insertErr } = await supa
      .from("profile_evaluations")
      .insert(evalRow)
      .select("id, created_at")
      .single();

    if (insertErr || !savedEval) {
      console.error("Failed to create evaluation row:", insertErr);
      return new Response(
        JSON.stringify({ error: "Failed to start evaluation" }),
        { status: 500, headers: { ...cors, "Content-Type": "application/json" } }
      );
    }

    // Fire the background task. Supabase's EdgeRuntime.waitUntil keeps the
    // request alive for the return below and the task continues after.
    // deno-lint-ignore no-explicit-any
    (globalThis as any).EdgeRuntime?.waitUntil?.(
      runAnalysis(savedEval.id, userId, monthNumber, creditConsumed, !isServiceCall && !isContinuation)
    );

    return new Response(
      JSON.stringify({
        evaluation_id: savedEval.id,
        status: "pending",
        created_at: savedEval.created_at,
      }),
      { status: 202, headers: { ...cors, "Content-Type": "application/json" } }
    );
  } catch (e) {
    return new Response(
      JSON.stringify({ error: (e as Error).message }),
      { status: 500, headers: { ...cors, "Content-Type": "application/json" } }
    );
  }
});
