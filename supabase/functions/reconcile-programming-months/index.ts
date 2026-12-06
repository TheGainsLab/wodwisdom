/**
 * reconcile-programming-months — daily paid-vs-delivered sweep (the suspenders).
 *
 * The belt is event-driven delivery: stripe-webhook fires generate-next-month on
 * invoice.payment_succeeded, and monthly-generation-cron drips quarterly users.
 * Both can fail silently (the June '26 incident: a monthly subscriber's paid
 * renewal never generated because the webhook's fire-and-forget call died — found
 * only when the customer emailed). This sweep doesn't care WHY delivery slipped:
 * for every active `programming` subscriber it compares months PAID (Stripe
 * invoices, same math as reconcile-engine-months) against months DELIVERED
 * (latest generated program's generated_months) and heals the gap.
 *
 * Auto-heal fires generate-next-month ONLY when the case is unambiguous:
 *   - active Stripe subscription with >= 1 paid invoice on a supported cadence,
 *   - the next month is DUE: >= 28 days since the last delivered month (dated
 *     by that month's profile evaluation). Lifetime paid-vs-delivered alone
 *     can't distinguish a dropped renewal from a subscription that predates
 *     first delivery — the cadence guard means phantom pre-delivery debt is
 *     never "healed" as a catch-up burst (found the hard way in the July '26
 *     dry run: a subscriber 3 "months" behind who was actually current),
 *   - profile is generation-ready (getTierStatus().canRunPrograms),
 *   - no generation job already pending/processing for the user,
 *   - at most ONE month per user per run (drip — with the cadence guard this
 *     bounds delivery to one month per ~28 days per user, ever).
 * Anything ambiguous is flagged, not fired. Every run inserts an audit row into
 * programming_reconciliations, so the sweep can't itself become a silent system.
 *
 * Version-agnostic by construction: generate-next-month routes v3 → append,
 * v1/v2 → migrate to a new v3 program, no program → first-gen. Healthy users
 * (delivered >= entitled) are strict no-ops.
 *
 * Body/query: { dry_run?: boolean } or ?dry_run=true — full report, no side
 * effects (still writes the audit row, marked dry_run).
 *
 * Auth: X-Cron-Key header = RECONCILE_CRON_KEY (verify_jwt=false; pg_cron
 * sends the header). The key is a secret we set ourselves, so the platform's
 * service-key drift (sb_secret_ vs legacy JWT) that broke the old bearer
 * comparison cannot affect it. Anyone else gets 403 and no report.
 *
 * Deploy:   supabase functions deploy reconcile-programming-months
 * Schedule: daily via pg_cron (see cron.schedule snippet in the PR/docs), after
 *           monthly-generation-cron so the quarterly drip gets first crack.
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { fetchWithTimeout } from "../_shared/fetch-with-timeout.ts";
import { getTierStatus } from "../_shared/tier-status.ts";
import { RETURNER_BUILD_WAIT_DAYS, returnerStillHasTheButton } from "../_shared/program-archive.ts";
import { entitledProgrammingMonths, loadPaidPeriods, mergePeriods } from "../_shared/paid-periods.ts";
import { requireCronKey } from "../_shared/cron-auth.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const STRIPE_SECRET_KEY = Deno.env.get("STRIPE_SECRET_KEY")!;
const RECONCILE_CRON_KEY = Deno.env.get("RECONCILE_CRON_KEY");

const STRIPE_AUTH = "Basic " + btoa(STRIPE_SECRET_KEY + ":");
const MS_PER_DAY = 1000 * 60 * 60 * 24;

interface Flagged {
  user_id: string;
  email: string | null;
  reason: string;
  delivered?: number;
  entitled?: number;
}

interface Healed {
  user_id: string;
  email: string | null;
  delivered: number;
  entitled: number;
  target_month: number;
  mode_hint: string;
}

Deno.serve(async (req) => {
  // Only the scheduler may call this. It sends X-Cron-Key = RECONCILE_CRON_KEY,
  // a secret we set ourselves (not the platform service key, whose format
  // drift is why the old bearer check was dropped). Fail-closed.
  const denied = requireCronKey(req, RECONCILE_CRON_KEY);
  if (denied) return denied;
  const supa = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
  const body = await req.json().catch(() => ({}));
  const dryRun =
    new URL(req.url).searchParams.get("dry_run") === "true" || body?.dry_run === true;

  const healed: Healed[] = [];
  const flagged: Flagged[] = [];
  const errors: Array<{ user_id: string; error: string }> = [];
  let healthy = 0;
  let checked = 0;

  try {
    const nowIso = new Date().toISOString();
    // retail_stripe only: manual/admin/gym grants have nothing in Stripe to
    // reconcile against — including them just flags no_stripe_customer noise
    // every night (July '26 ops audit: a test account permanently flagged).
    const { data: ents } = await supa
      .from("user_entitlements")
      .select("user_id")
      .eq("feature", "programming")
      .eq("source_kind", "retail_stripe")
      .or(`expires_at.is.null,expires_at.gt.${nowIso}`);
    const users = Array.from(new Set((ents ?? []).map((e) => e.user_id as string)));
    checked = users.length;

    for (const userId of users) {
      try {
        const outcome = await reconcileOne(supa, userId, dryRun);
        if (outcome === "healthy") healthy++;
        else if ("target_month" in outcome) healed.push(outcome);
        else flagged.push(outcome);
      } catch (e) {
        errors.push({ user_id: userId, error: (e as Error).message });
      }
    }
  } catch (e) {
    errors.push({ user_id: "*", error: (e as Error).message });
  }

  const summary = { dry_run: dryRun, checked, healthy, healed, flagged, errors };

  // Audit row — best-effort, but a failure to write it is itself loud (500).
  const { error: auditErr } = await supa
    .from("programming_reconciliations")
    .insert({ dry_run: dryRun, checked, healthy, healed, flagged, errors });

  return new Response(JSON.stringify(summary, null, 2), {
    status: auditErr ? 500 : 200,
    headers: { "Content-Type": "application/json" },
  });
});

async function reconcileOne(
  // deno-lint-ignore no-explicit-any
  supa: any,
  userId: string,
  dryRun: boolean,
): Promise<"healthy" | Healed | Flagged> {
  const { data: profile } = await supa
    .from("profiles")
    .select("email, stripe_customer_id")
    .eq("id", userId)
    .maybeSingle();
  const email = profile?.email ?? null;
  if (!profile?.stripe_customer_id) {
    return { user_id: userId, email, reason: "no_stripe_customer" };
  }

  // --- Returner pause: a re-subscriber flagged by the stripe webhook is
  // waiting to review their numbers before their next month builds. The pause
  // preempts ALL normal reconciliation for them: for 7 days the athlete owns
  // the Build button; after that, a paid month must not evaporate on silence —
  // fall back to generating from what's on file (generate-next-month clears
  // the flag when the kickoff succeeds).
  const { data: resumeRow } = await supa
    .from("athlete_profiles")
    .select("programming_resume_pending_at")
    .eq("user_id", userId)
    .maybeSingle();
  const resumeAt = resumeRow?.programming_resume_pending_at as string | null | undefined;
  if (resumeAt) {
    const resumeAgeDays = (Date.now() - Date.parse(resumeAt)) / MS_PER_DAY;
    if (resumeAgeDays < 7) {
      return { user_id: userId, email, reason: `resume_pending:awaiting_athlete:${resumeAgeDays.toFixed(1)}d` };
    }
    const { count: resumeInFlight } = await supa
      .from("program_jobs")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .in("status", ["pending", "processing"]);
    if ((resumeInFlight ?? 0) > 0) {
      return { user_id: userId, email, reason: "resume_pending:generation_in_flight" };
    }
    if (dryRun) {
      return { user_id: userId, email, reason: "resume_pending:would_fire_fallback" };
    }
    try {
      const resp = await fetchWithTimeout(
        `${SUPABASE_URL}/functions/v1/generate-next-month`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
            "x-webhook-user-id": userId,
          },
          body: JSON.stringify({}),
        },
        60_000,
      );
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        return { user_id: userId, email, reason: `resume_pending:fallback_rejected:${resp.status}:${err?.error ?? ""}` };
      }
      return { user_id: userId, email, reason: "resume_pending:fallback_fired" };
    } catch (e) {
      // A timeout is not a failure — the call outlives our wait; tomorrow's
      // sweep sees either the delivered month or the still-set flag.
      return { user_id: userId, email, reason: `resume_pending:fallback_timeout:${(e as Error).message}` };
    }
  }

  // --- Ground truth: what have they PAID for? (same math as reconcile-engine-months)
  const subsResp = await fetchWithTimeout(
    `https://api.stripe.com/v1/subscriptions?customer=${profile.stripe_customer_id}&status=active&limit=1`,
    { headers: { Authorization: STRIPE_AUTH } },
    15_000,
  );
  if (!subsResp.ok) throw new Error(`stripe subs ${subsResp.status}`);
  const sub = (await subsResp.json()).data?.[0];
  if (!sub) {
    // Distinguish "card bounced, Stripe retrying" (send a card nudge) from
    // "no subscription at all" (investigate) — mirrors reconcile-engine-months.
    // Best-effort: on lookup failure keep the generic reason.
    let reason = "no_active_subscription";
    try {
      const allResp = await fetchWithTimeout(
        `https://api.stripe.com/v1/subscriptions?customer=${profile.stripe_customer_id}&status=all&limit=10`,
        { headers: { Authorization: STRIPE_AUTH } },
        15_000,
      );
      if (allResp.ok) {
        const subs = (await allResp.json()).data ?? [];
        if (subs.some((s: { status: string }) => s.status === "past_due")) reason = "past_due:dunning";
        else if (subs.some((s: { status: string }) => s.status === "trialing")) reason = "trialing";
      }
    } catch { /* keep generic reason */ }
    return { user_id: userId, email, reason };
  }

  const recurring = sub.items?.data?.[0]?.price?.recurring ?? {};
  const interval = recurring.interval as string | undefined;
  const intervalCount = (recurring.interval_count as number | undefined) ?? 1;
  const isMonthly = interval === "month" && intervalCount === 1;
  const isQuarterly =
    (interval === "month" && intervalCount === 3) ||
    (interval === "quarter" && intervalCount === 1);
  if (!isMonthly && !isQuarterly) {
    return { user_id: userId, email, reason: `unsupported_interval:${interval}x${intervalCount}` };
  }

  const invResp = await fetchWithTimeout(
    `https://api.stripe.com/v1/invoices?customer=${profile.stripe_customer_id}&subscription=${sub.id}&status=paid&limit=100`,
    { headers: { Authorization: STRIPE_AUTH } },
    15_000,
  );
  if (!invResp.ok) throw new Error(`stripe invoices ${invResp.status}`);
  // PAID PERIODS, by the one rule in _shared/paid-periods.ts (2026-11-22) —
  // the same answer the webhook and the Engine recount give. This sweep used
  // to count every paid invoice (.length), so a plan change inside a period,
  // even a 0.00 one, read as another month owed and was "healed" a month the
  // webhook had rightly declined. Per subscription, as before; the record is
  // read so a refunded period is left out and the 15-day window sees the
  // person's periods under other subscriptions.
  const recordRows = await loadPaidPeriods(supa, userId, profile.stripe_customer_id);
  const merged = mergePeriods(recordRows, (await invResp.json()).data ?? [], sub);
  const paidInvoiceCount: number = merged.subscriptionCounted;
  if (paidInvoiceCount === 0) {
    return { user_id: userId, email, reason: "no_paid_invoices" };
  }

  // Months owed: each period at its own value, the quarter in progress
  // released a month at a time (the one rule, shared with the daily drip).
  // The old (periods − 1) × 3 + drip priced a month paid BEFORE a switch to
  // quarterly as three, and this sweep then "healed" months not yet due.
  const ent = entitledProgrammingMonths(merged.periods, sub);
  if (!ent) return { user_id: userId, email, reason: "missing_period_start" };
  const entitled: number = ent.entitled;

  // --- Delivered truth: latest generated program's cumulative month counter.
  const { data: progs } = await supa
    .from("programs")
    .select("id, generated_months, program_version")
    .eq("user_id", userId)
    .eq("source", "generated")
    .is("archived_at", null) // an archived program is not a delivery (2026-11-21)
    .order("created_at", { ascending: false })
    .limit(1);
  const latest = progs?.[0] ?? null;
  const delivered = latest ? (latest.generated_months as number | null) || 1 : 0;

  if (delivered >= entitled) return "healthy";

  // --- RETURNER (founder, 2026-11-21): no active program but an archived
  // one — they left and came back, and they start again at Month 1 from a
  // FRESH evaluation. Their profile is usually complete, so without this the
  // heal below would build that month from numbers they have not looked at
  // since they left, the day after they pay. They own the Generate button for
  // RETURNER_BUILD_WAIT_DAYS from the start of this subscription; after that a
  // paid month must not evaporate on silence, and the first-gen heal below
  // runs (it runs its own fresh evaluation). Someone with no archived
  // program is not a returner and is handled exactly as before.
  if (delivered === 0) {
    const { count: archivedCount } = await supa
      .from("programs")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .eq("source", "generated")
      .not("archived_at", "is", null);
    if ((archivedCount ?? 0) > 0) {
      const startSec = (sub.start_date as number | undefined) ?? (sub.created as number | undefined);
      const startMs = typeof startSec === "number" ? startSec * 1000 : null;
      if (returnerStillHasTheButton(startMs)) {
        const ageDays = startMs == null ? null : (Date.now() - startMs) / MS_PER_DAY;
        return {
          user_id: userId,
          email,
          reason: `returner:awaiting_athlete:${ageDays == null ? "unknown_start" : `${ageDays.toFixed(1)}d`}_of_${RETURNER_BUILD_WAIT_DAYS}d`,
          delivered,
          entitled,
        };
      }
    }
  }

  // --- Cadence guard: paid-behind is only healable when the NEXT month is
  // actually due — >= 28 days since the last month was DELIVERED (the month-N
  // evaluation is written during month-N generation; programs has no
  // updated_at). This separates "webhook dropped a renewal" (heal) from
  // "subscription predates first delivery" (phantom debt — a customer who
  // paid for months before ever generating must NOT get a catch-up burst;
  // they get their normal one-month cadence anchored to last delivery).
  // Also makes bursts structurally impossible: one month per ~28 days, ever.
  if (delivered > 0) {
    const { data: lastEval } = await supa
      .from("profile_evaluations")
      .select("created_at")
      .eq("user_id", userId)
      .eq("month_number", delivered)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    const lastDeliveredAt = lastEval?.created_at ?? latest?.created_at ?? null;
    if (lastDeliveredAt && Date.now() - Date.parse(lastDeliveredAt) < 28 * MS_PER_DAY) {
      // Current on cadence; the paid-ahead surplus (if any) is intentional
      // slack, not a defect — report healthy so the daily audit stays quiet.
      return "healthy";
    }
  }

  // --- Gap found and due. Guards before auto-heal (ambiguity → flag, never fire):
  // A generation already in flight will close the gap on its own; firing again
  // would double-generate the same month.
  const { count: inFlight } = await supa
    .from("program_jobs")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .in("status", ["pending", "processing"]);
  if ((inFlight ?? 0) > 0) {
    return { user_id: userId, email, reason: "generation_in_flight", delivered, entitled };
  }

  // Profile must be generation-ready — a paying user with an incomplete Tier 3
  // (e.g. a test account) needs the operator, not a half-grounded program.
  const { data: ap } = await supa
    .from("athlete_profiles")
    .select(
      "age, height, bodyweight, gender, units, lifts, skills, conditioning, equipment, days_per_week, session_length_minutes, injuries_constraints, goal, athletic_reviewed_at",
    )
    .eq("user_id", userId)
    .maybeSingle();
  const tier = getTierStatus(ap ?? null);
  if (!tier.canRunPrograms) {
    const missing = [...tier.tier1.missing, ...tier.tier2.missing, ...tier.tier3.missing];
    return {
      user_id: userId,
      email,
      reason: `profile_incomplete:${missing.join(",")}`,
      delivered,
      entitled,
    };
  }

  const targetMonth = delivered + 1; // drip: one month per run, never a burst
  const modeHint = !latest ? "firstgen" : latest.program_version === "v3" ? "append" : "migrate";

  if (dryRun) {
    return { user_id: userId, email, reason: "would_heal", delivered, entitled };
  }

  // Fire generate-next-month and READ THE VERDICT when one arrives within the
  // wait. The July '26 incident: heals were pure fire-and-forget, so instant
  // rejections (a 429 from an orphaned evaluation after an Anthropic-credit
  // outage) were reported as "healed" every night for a week while three
  // paying subscribers stayed stuck. A non-ok response is now flagged as
  // heal_rejected with the status + error, so the audit tells the truth.
  // A timeout is still not a failure (the call outlives our wait; tomorrow's
  // sweep verifies), and generate-next-month's orphan-resume path means a
  // half-finished month completes on the next attempt instead of deadlocking.
  try {
    const resp = await fetchWithTimeout(
      `${SUPABASE_URL}/functions/v1/generate-next-month`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
          "x-webhook-user-id": userId,
        },
        body: JSON.stringify(latest ? { program_id: latest.id } : {}),
      },
      30_000,
    );
    if (!resp.ok) {
      const errBody = await resp.json().catch(() => ({}));
      const detail = String(errBody?.error ?? "").slice(0, 120);
      return {
        user_id: userId,
        email,
        reason: `heal_rejected:${resp.status}${detail ? `:${detail}` : ""}`,
        delivered,
        entitled,
      };
    }
  } catch (_e) {
    // Timeout ≠ failure here (the call outlives our wait); the audit row plus
    // tomorrow's sweep are the real verification.
  }

  console.log(
    `[reconcile-programming] healing user=${userId} delivered=${delivered} entitled=${entitled} target=${targetMonth} mode=${modeHint}`,
  );
  return { user_id: userId, email, delivered, entitled, target_month: targetMonth, mode_hint: modeHint };
}
