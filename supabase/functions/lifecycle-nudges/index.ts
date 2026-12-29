/**
 * lifecycle-nudges — the lifecycle-email sweep (July '26; reviewed).
 *
 * ONE secret, N sweeps, two pg_cron jobs: the hourly run does everything; a
 * second job every few minutes posts {"only":"welcome_1"} and runs just the
 * welcome note, so it lands minutes after signup. Each sweep is: a candidates RPC
 * (SECURITY DEFINER, window-bounded, opt-out- and cadence-aware — see the
 * migration for the full safety model), a founder-voiced template rendered
 * with the SHARED chrome (escaped names, unsubscribe link, postal footer),
 * a Resend send, and an email_sends log (one-shot guard — failed rows are
 * ignored by the RPCs, so transient failures retry next run).
 *
 * Sweeps:
 *   0. The welcome series (Dec '26) — welcome_1 minutes after the address is
 *      confirmed, welcome_2 at 36 hours, welcome_3 at day 7. Rules in the
 *      welcome_series migration, wording in _shared/welcome-series.ts.
 *   1. welcome_nudge — the email the series replaces. Still sent to accounts
 *      created BEFORE the series went live (its rule says so), so nobody near
 *      the switch is missed or gets both. It runs dry 7 days after go-live;
 *      this sweep and renderWelcome can be deleted then.
 *   2. free_limit_nudge — exhausted the 3 free Coach questions within 7d,
 *      never paid (churned subscribers are excluded — they never had a
 *      "free limit" to hit).
 *   3. eval_followup — completed the free evaluation 2–7d ago, stalled.
 *
 * Failure surfacing: a sweep whose RPC errors is reported in the response
 * (HTTP 500) AND fires a founder alert email — a broken sweep must never be
 * indistinguishable from "no candidates today".
 *
 * AUTH: verify_jwt=false; X-Cron-Key = LIFECYCLE_CRON_KEY (shared gate in
 * _shared/cron-auth.ts), fail-closed.
 */

import { createClient, SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  ALERT_EMAIL,
  emailButton,
  emailLink,
  emailWrap,
  escapeHtml,
  firstNameOf,
  logEmailSend,
  sendViaResend,
  unsubscribeUrl,
} from "../_shared/checkout-emails.ts";
import { requireCronKey } from "../_shared/cron-auth.ts";
import { COACH_DAILY_LIMIT } from "../_shared/account-status.ts";
import { pullArchivedAt, pullShownEvaluation } from "../_shared/member-record.ts";
import { FREE_LIMIT_NO_EVAL_SUBJECT, renderFreeLimitNoEval } from "../_shared/free-limit-email.ts";
import { daysSince, WELCOME_RENDER, WELCOME_SUBJECTS, type WelcomeKey } from "../_shared/welcome-series.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const CRON_KEY = Deno.env.get("LIFECYCLE_CRON_KEY");

const hi = (firstName: string | null) => (firstName ? `Hi ${firstName},` : "Hi,");

// ── Sweep 1: welcome nudge (accounts from before the welcome series) ───────

const WELCOME_SUBJECT = "The free stuff in your account";

function renderWelcome(firstName: string | null, unsubUrl: string | null): string {
  return emailWrap(
    `<p>${hi(firstName)}</p>` +
    `<p>Thanks for creating an account. Before anything else — there's real value already sitting in it, free:</p>` +
    `<p><strong>Your Athlete History</strong> — Done the Open? ${emailLink("/athletedata", "Link your history", "welcome_nudge")} for a detailed breakdown of your performance. Retest, or try new workouts. No history? Every workout and every data feature is still yours. Start building a history!</p>` +
    `<p><strong>Your Free Fitness Evaluation</strong> — ${emailLink("/profile", "Complete your profile", "welcome_nudge")} (5 minutes — estimates count, and an honest guess beats a blank) and our AI candidly analyzes your fitness: strengths, weaknesses, and training priorities. It's yours to keep — share it with your coach or build your next training block on it.</p>` +
    `<p><strong>AI Coach</strong> — ${emailLink("/chat", "3 free questions", "welcome_nudge")}, answered by an AI trained on our methodology. Complete your profile and evaluation first and the answers get personal.</p>` +
    `<p>All of that is free, already available in your account.</p>` +
    `<p><strong>When you want more:</strong> ${emailLink("/features/engine", "Year of the Engine", "welcome_nudge")} gives you 8 conditioning programs with personalized targets every training day and analytics we believe no other platform matches. ${emailLink("/features/programs", "AI Programming", "welcome_nudge")} builds fully individualized training — every block, warmup to cooldown — and evolves week by week based on what you actually log. Like a high-level coach, at a fraction of the price. Both include the AI Coach and full nutrition tracking.</p>` +
    emailButton("/profile", "Start with the evaluation — 5 minutes", "welcome_nudge") +
    `<p>Looking forward to working with you.</p>` +
    `<p>-Matt</p>`,
    { unsubUrl },
  );
}

// ── Sweep 2: free-limit nudge ───────────────────────────────────────────────
// Two wordings (Dec '26). Someone with no evaluation yet is pointed to the
// free evaluation (_shared/free-limit-email.ts). Someone who has run theirs
// gets the wording below.

const FREE_LIMIT_SUBJECT = "You used all three — that's the idea";

function renderFreeLimit(firstName: string | null, unsubUrl: string | null): string {
  return emailWrap(
    `<p>${hi(firstName)}</p>` +
    `<p>You've asked your three free AI Coach questions. That's what they were there for — I hope the answers were useful.</p>` +
    `<p>Here's the thing about this coach: its answers are only as good as what it knows about <em>you</em>. ${emailLink("/profile", "Complete your profile and free evaluation", "free_limit_nudge")}, and it stops giving general advice — it answers with your lifts, your conditioning, and your goals in the room.</p>` +
    `<p>And inside a training plan, it sees everything: your program, your baselines, today's session. Ask "how should I pace this?" and it's talking about <em>your</em> workout — pacing computed from <em>your</em> time trial — not a generic template. That's the version of the Coach no general-purpose AI can be.</p>` +
    `<p><strong>${emailLink("/features/engine", "Year of the Engine", "free_limit_nudge")}</strong> or <strong>${emailLink("/features/programs", "AI Programming", "free_limit_nudge")}</strong> — $29.99/mo each, both with the AI Coach (up to ${COACH_DAILY_LIMIT} questions a day) and full nutrition tracking included.</p>` +
    `<p>Whatever you asked about this week — that's exactly the kind of thing it's built for, every day.</p>` +
    emailButton("/features", "See the plans", "free_limit_nudge") +
    `<p>-Matt</p>`,
    { unsubUrl },
  );
}

// ── Sweep 3: evaluation follow-up ───────────────────────────────────────────

const EVAL_FOLLOWUP_SUBJECT = "Your evaluation, and what to do with it";

/**
 * Shared bottom half of both eval follow-up variants (founder rewrite,
 * Oct '26): proof-first funnel. Products pitched as one committed frame,
 * then the two prominent CTAs are EVIDENCE (/examples) and the FREE door
 * (/knowledge) — the undecided want to see outputs and use something
 * today more than they want a fourth paragraph of pitch. Product names
 * still deep-link to their pre-selected checkouts.
 */
function evalFollowupWaysForward(): string {
  const cta = (path: string, label: string) =>
    `<p style="margin:18px 0"><strong>${emailLink(path, label, "eval_followup")}</strong></p>`;
  return (
    `<p>But an evaluation you don't act on is just interesting reading.</p>` +
    `<p>The real value comes when we combine what we've learned about you with your goals and build training specifically for you.</p>` +
    `<p><strong>${emailLink("/checkout?plan=programming", "AI Programming", "eval_followup")}</strong> builds your training around your strengths, weaknesses, and goals. Every session is individualized — even the warmups and cooldowns. And as you improve, your training evolves with you.</p>` +
    `<p><strong>${emailLink("/checkout?plan=engine", "Year of the Engine", "eval_followup")}</strong> is for athletes who want to focus on conditioning. Every session is personalized, with targets calibrated to your abilities and adjusted as you improve.</p>` +
    `<p>Both include <strong>AI Coach</strong> (up to ${COACH_DAILY_LIMIT} questions a day), which knows your evaluation, goals, and training history. It's like having a coach by your side every time you train.</p>` +
    `<p>Rather than just tell you what that looks like, we've put together real examples from actual athletes and programs.</p>` +
    cta("/examples", "SEE REAL TRAINING EXAMPLES") +
    `<p>We've also added a free <strong>Research Library</strong>. We break down scientific studies into useful, actionable information for athletes and coaches. You can even talk to the research with our AI Research Assistant — your first three questions are free.</p>` +
    cta("/knowledge", "EXPLORE THE RESEARCH LIBRARY") +
    `<p><strong>${emailLink("/checkout?plan=all_access", "All Access", "eval_followup")}</strong> combines AI Programming and Year of the Engine, along with the Research Library, for less than most group training programs.</p>` +
    `<p><strong>The evaluation tells us where you are. You tell us where you want to go. We build the training between the two.</strong></p>` +
    `<p>&mdash; Matt</p>` +
    `<p style="font-size:13px;color:#5a584f">P.S. Questions? Just reply. I read every response.</p>`
  );
}

function renderEvalFollowup(firstName: string | null, unsubUrl: string | null): string {
  return emailWrap(
    `<p>${hi(firstName)}</p>` +
    `<p>Coach Matt here &mdash; really me, not the AI.</p>` +
    `<p>A few days ago, our AI took an honest look at your fitness &mdash; your lifting, your skills, and your engine. ${emailLink("/profile", "You can revisit your evaluation here", "eval_followup")}.</p>` +
    evalFollowupWaysForward(),
    { unsubUrl },
  );
}

// Eval-aware variant: quotes the athlete's own one-line verdict back at
// them — the single strongest personalization the email has (founder call,
// Oct '26: verdict only; the old second quote block, the top priority,
// delayed the pitch without adding hook). Falls back to the generic render
// when the structured evaluation isn't available.
function renderEvalFollowupAware(
  firstName: string | null,
  unsubUrl: string | null,
  headline: string,
): string {
  return emailWrap(
    `<p>${hi(firstName)}</p>` +
    `<p>Coach Matt here &mdash; really me, not the AI.</p>` +
    `<p>A few days ago, our AI took an honest look at your fitness &mdash; your lifting, your skills, and your engine. Here's the one-line verdict it reached:</p>` +
    `<p style="border-left:3px solid #ccc;padding-left:12px;color:#5a584f"><strong>${escapeHtml(headline)}</strong></p>` +
    evalFollowupWaysForward(),
    { unsubUrl },
  );
}

/** Eval follow-up sweep: same candidates RPC + guards as the other sweeps,
 *  but each send is personalized from the lead's own evaluation. */
async function runEvalFollowupSweep(supa: SupabaseClient): Promise<SweepResult> {
  const { data, error } = await supa.rpc("eval_followup_candidates", { p_limit: 25 });
  if (error) {
    console.error(`[lifecycle-nudges] eval_followup_candidates failed:`, error);
    return { candidates: 0, sent: 0, failed: 0, error: `eval_followup_candidates: ${error.message}` };
  }
  let sent = 0;
  let failed = 0;
  for (const c of (data ?? []) as Candidate[]) {
    // The evaluation the member was shown, by the one read every reader
    // uses (member-record.ts): finished, shown to them, and run since their
    // archive. One that could not be read is not "no evaluation": no email
    // goes out, and the member is still a candidate at the next sweep.
    let headline: string | null = null;
    try {
      const shown = await pullShownEvaluation(supa, c.user_id, await pullArchivedAt(supa, c.user_id));
      const said = (shown?.structured as { headline_takeaway?: unknown } | null)?.headline_takeaway;
      headline = typeof said === "string" && said.trim() ? said.trim() : null;
    } catch (e) {
      console.error(JSON.stringify({ tag: "eval_followup_evaluation_unread", fn: "lifecycle-nudges", user: c.user_id, effect: "no email sent this sweep", error: e instanceof Error ? e.message : String(e) }));
      failed++;
      continue;
    }

    const unsubUrl = await unsubscribeUrl(c.user_id);
    const html = headline
      ? renderEvalFollowupAware(firstNameOf(c.full_name), unsubUrl, headline)
      : renderEvalFollowup(firstNameOf(c.full_name), unsubUrl);
    const messageId = await sendViaResend(c.email, EVAL_FOLLOWUP_SUBJECT, html);
    await logEmailSend(supa, c.user_id, "eval_followup", EVAL_FOLLOWUP_SUBJECT, messageId);
    if (messageId) sent++; else failed++;
  }
  return { candidates: (data ?? []).length, sent, failed };
}

// ── Sweep 4: logging nudge ──────────────────────────────────────────────────
// The everywhere-problem (founder): users who train but never log. Targets
// entitled Engine/Programming users who signed in this week but haven't
// logged a session in 14+ days — engaged, just not recording. The pitch is
// coaching, not nagging: this product's targets literally adapt to logs.

const LOGGING_SUBJECT = "Your training only counts if the engine sees it";

function renderLoggingNudge(firstName: string | null, unsubUrl: string | null): string {
  return emailWrap(
    `<p>${hi(firstName)}</p>` +
    `<p>You've been in the app lately — good. But I don't see results logged from recent sessions, and in this system that matters more than bookkeeping: <strong>your targets calibrate off what you log.</strong> No logs, no adaptation — the program slowly turns into a generic template, which is exactly what you're not paying for.</p>` +
    `<p>It doesn't need to be precise. A rough time or output after each session is enough for the engine to work with.</p>` +
    emailButton("/training-log", "Log your last session", "logging_nudge") +
    `<p>And if something about logging is slowing you down — too many steps, wrong units, anything — reply and tell me. I'll fix it.</p>` +
    `<p>-Matt</p>`,
    { unsubUrl },
  );
}

// ── Sweeps 5+6 (returner resume nudges): RETIRED 2026-11-21 ────────────────
// They told a re-subscriber "your next month is waiting on your tap" and
// pointed at the Athlete page's "Build my next month" banner. With the
// Programming archive a returner has no paused month and no such banner (they
// run a fresh evaluation and build a new program), and nothing sets
// programming_resume_pending_at any more. The resume_nudge_candidates RPC is
// left in the database, unused.

// ── The sweep runner ────────────────────────────────────────────────────────

interface Candidate { user_id: string; email: string; full_name: string | null }
interface FreeLimitCandidate extends Candidate { has_evaluation?: boolean | null; profile_started?: boolean | null }

/** The three-questions email for one person: by whether they have run an
 *  evaluation. A row that does not say (the rule from before Dec '26) gets
 *  the wording everyone got then. */
function freeLimitMail(c: FreeLimitCandidate, firstName: string | null, unsubUrl: string | null): { subject: string; html: string } {
  if (c.has_evaluation === false) {
    return {
      subject: FREE_LIMIT_NO_EVAL_SUBJECT,
      html: renderFreeLimitNoEval(firstName, unsubUrl, { profileStarted: c.profile_started === true }),
    };
  }
  return { subject: FREE_LIMIT_SUBJECT, html: renderFreeLimit(firstName, unsubUrl) };
}
interface SweepResult { candidates: number; sent: number; failed: number; error?: string }

async function runSweep(
  supa: SupabaseClient,
  rpc: string,
  templateKey: string,
  subject: string,
  render: (firstName: string | null, unsubUrl: string | null) => string,
  rpcArgs: Record<string, unknown> = {},
  // When given, chooses the subject and wording per person instead.
  mailFor?: (c: Candidate, firstName: string | null, unsubUrl: string | null) => { subject: string; html: string },
): Promise<SweepResult> {
  const { data, error } = await supa.rpc(rpc, { p_limit: 25, ...rpcArgs });
  if (error) {
    console.error(`[lifecycle-nudges] ${rpc} failed:`, error);
    return { candidates: 0, sent: 0, failed: 0, error: `${rpc}: ${error.message}` };
  }
  let sent = 0;
  let failed = 0;
  for (const c of (data ?? []) as Candidate[]) {
    const unsubUrl = await unsubscribeUrl(c.user_id);
    const firstName = firstNameOf(c.full_name);
    const mail = mailFor ? mailFor(c, firstName, unsubUrl) : { subject, html: render(firstName, unsubUrl) };
    const messageId = await sendViaResend(c.email, mail.subject, mail.html);
    // Failed sends log with status='failed' — the RPCs ignore those rows,
    // so tomorrow's run retries instead of permanently suppressing.
    await logEmailSend(supa, c.user_id, templateKey, mail.subject, messageId);
    if (messageId) sent++; else failed++;
  }
  return { candidates: (data ?? []).length, sent, failed };
}

// ── Sweep 0: the welcome series ─────────────────────────────────────────────

interface WelcomeCandidate extends Candidate {
  signed_up_at?: string | null;
  profile_started?: boolean | null;
  questions_used_up?: boolean | null;
}

/**
 * One email of the welcome series. Unlike runSweep, the email_sends row is
 * written BEFORE the send, as 'queued': welcome_1 is swept every few minutes
 * and again by the hourly run, and a unique index on that row means only one
 * of two overlapping runs can write it, so only one sends. The row then
 * becomes 'sent', or 'failed' (which the rules ignore, so the next run tries
 * again).
 */
async function runWelcomeSweep(supa: SupabaseClient, key: WelcomeKey): Promise<SweepResult> {
  const rpc = `${key}_candidates`;
  const { data, error } = await supa.rpc(rpc, { p_limit: 25 });
  if (error) {
    console.error(`[lifecycle-nudges] ${rpc} failed:`, error);
    return { candidates: 0, sent: 0, failed: 0, error: `${rpc}: ${error.message}` };
  }
  const subject = WELCOME_SUBJECTS[key];
  let sent = 0;
  let failed = 0;
  for (const c of (data ?? []) as WelcomeCandidate[]) {
    const id = crypto.randomUUID();
    const { error: claimError } = await supa.from("email_sends").insert({
      id, user_id: c.user_id, template_key: key, subject, status: "queued",
    });
    if (claimError) {
      // 23505: another run wrote the row first and is sending it. Not a failure.
      if (claimError.code !== "23505") {
        console.error(`[lifecycle-nudges] ${key} could not be claimed for ${c.user_id}:`, claimError);
        failed++;
      }
      continue;
    }
    const unsubUrl = await unsubscribeUrl(c.user_id);
    const html = WELCOME_RENDER[key](firstNameOf(c.full_name), unsubUrl, {
      profileStarted: c.profile_started === true,
      questionsUsedUp: c.questions_used_up === true,
      daysSinceSignup: daysSince(c.signed_up_at),
    });
    const messageId = await sendViaResend(c.email, subject, html);
    const { error: logError } = await supa.from("email_sends")
      .update({ status: messageId ? "sent" : "failed", resend_message_id: messageId })
      .eq("id", id);
    if (logError) console.error(`[lifecycle-nudges] ${key} send for ${c.user_id} was not recorded:`, logError);
    if (messageId) sent++; else failed++;
  }
  return { candidates: (data ?? []).length, sent, failed };
}

/** A sweep that errored must be LOUD: alert the founder. */
async function alertBrokenSweeps(errors: string[]): Promise<void> {
  await sendViaResend(
    ALERT_EMAIL,
    "Lifecycle sweep FAILED",
    emailWrap(`<p>One or more lifecycle sweeps errored:</p><ul>${errors.map((e) => `<li>${escapeHtml(e)}</li>`).join("")}</ul><p>No emails go out from a broken sweep until this is fixed.</p>`),
  );
}

Deno.serve(async (req) => {
  const denied = requireCronKey(req, CRON_KEY);
  if (denied) return denied;

  const supa = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

  // The every-few-minutes job: only the welcome note, and nothing else the
  // hourly run does (no continuum refresh, no other sweep).
  const only = await req.json().then((b) => (b as { only?: unknown } | null)?.only, () => undefined);
  if (only === "welcome_1") {
    const welcome1 = await runWelcomeSweep(supa, "welcome_1");
    // Alert on a broken rule once an hour, not on every run.
    if (welcome1.error && new Date().getUTCMinutes() < 5) await alertBrokenSweeps([welcome1.error]);
    if (welcome1.candidates > 0 || welcome1.error) {
      console.log(`[lifecycle-nudges] welcome_1: ${welcome1.sent}/${welcome1.candidates} sent${welcome1.error ? ` | ERROR: ${welcome1.error}` : ""}`);
    }
    return new Response(JSON.stringify({ welcome_1: welcome1 }), {
      status: welcome1.error ? 500 : 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  // Continuum refresh (Phase 0, 2026-11-16): ride the daily tick to recompute
  // athletes whose Engine sessions are newer than their curve. The backfill
  // acks 202 at once and works in the background; a failure here never
  // affects the sweeps, so it only logs.
  try {
    const resp = await fetch(`${SUPABASE_URL}/functions/v1/engine-continuum-backfill`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Cron-Key": CRON_KEY ?? "" },
      body: JSON.stringify({ all: true, stale_only: true }),
    });
    console.log(`[lifecycle-nudges] continuum refresh kicked: ${resp.status}`);
  } catch (e) {
    console.warn(`[lifecycle-nudges] continuum refresh kick failed: ${e instanceof Error ? e.message : String(e)}`);
  }

  // The welcome series, in order. welcome_1 also runs here so the note still
  // goes out (within the hour) if the every-few-minutes job is ever missing.
  const welcome1 = await runWelcomeSweep(supa, "welcome_1");
  const welcome2 = await runWelcomeSweep(supa, "welcome_2");
  const welcome3 = await runWelcomeSweep(supa, "welcome_3");
  // Accounts from before the series went live (see the header).
  const welcome = await runSweep(supa, "welcome_nudge_candidates", "welcome_nudge", WELCOME_SUBJECT, renderWelcome);
  const freeLimit = await runSweep(supa, "free_limit_candidates", "free_limit_nudge", FREE_LIMIT_SUBJECT, renderFreeLimit, {}, freeLimitMail);
  const evalFollowup = await runEvalFollowupSweep(supa);
  // Sweep #4 emails SUBSCRIBERS — a different relationship than prospect
  // nudges (founder distinction, 2026-07-18: OK emailing users, undecided on
  // emailing paying customers). Dormant until ENABLE_SUBSCRIBER_NUDGES is
  // set to 'true' (function secret) and the function redeployed.
  const subscriberNudgesOn = Deno.env.get("ENABLE_SUBSCRIBER_NUDGES") === "true";
  const logging = subscriberNudgesOn
    ? await runSweep(supa, "logging_nudge_candidates", "logging_nudge", LOGGING_SUBJECT, renderLoggingNudge)
    : { candidates: 0, sent: 0, failed: 0 } as SweepResult;

  const results = { welcome_1: welcome1, welcome_2: welcome2, welcome_3: welcome3, welcome, free_limit: freeLimit, eval_followup: evalFollowup, logging };
  const errors = Object.values(results).map((r) => r.error).filter(Boolean) as string[];

  // A broken sweep must be LOUD: alert the founder and return non-200 so the
  // failure is visible in cron run history, not just a console line.
  if (errors.length > 0) await alertBrokenSweeps(errors);

  console.log(
    `[lifecycle-nudges] welcome_1: ${welcome1.sent}/${welcome1.candidates} sent` +
    ` | welcome_2: ${welcome2.sent}/${welcome2.candidates} sent` +
    ` | welcome_3: ${welcome3.sent}/${welcome3.candidates} sent` +
    ` | welcome (old): ${welcome.sent}/${welcome.candidates} sent` +
    ` | free_limit: ${freeLimit.sent}/${freeLimit.candidates} sent` +
    ` | eval_followup: ${evalFollowup.sent}/${evalFollowup.candidates} sent` +
    ` | logging: ${logging.sent}/${logging.candidates} sent` +
    (errors.length ? ` | ERRORS: ${errors.join("; ")}` : ""),
  );
  return new Response(JSON.stringify(results), {
    status: errors.length > 0 ? 500 : 200,
    headers: { "Content-Type": "application/json" },
  });
});
