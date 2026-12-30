/**
 * checkout-emails — shared outbound-email infrastructure (July '26).
 *
 * Grew from the abandoned-checkout pair (recovery email + founder alert)
 * into the shared module every automated sender uses: the Resend send +
 * email_sends logging, the HTML chrome (wrap/link/button), escaping,
 * first-name extraction, and the CAN-SPAM footer (postal address +
 * per-recipient unsubscribe link backed by an HMAC token the
 * email-unsubscribe endpoint verifies).
 *
 * Senders: stripe-webhook (recovery), create-checkout (founder alert),
 * lifecycle-nudges (welcome / free-limit / eval sweeps), weekly-digest.
 */

// deno-lint-ignore-file no-explicit-any

const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY");
const FROM_EMAIL = Deno.env.get("ADMIN_FROM_EMAIL") || "coach@thegainslab.com";
const ALERT_EMAIL = Deno.env.get("ADMIN_ALERT_EMAIL") || FROM_EMAIL;
const SENDER_NAME = "The Gains Lab";
export const SITE = "https://www.thegainslab.com";

// CAN-SPAM requires a physical postal address in commercial email. Set the
// BUSINESS_POSTAL_ADDRESS function secret to the real address (PO box or
// registered-agent address is fine).
export const POSTAL_ADDRESS = Deno.env.get("BUSINESS_POSTAL_ADDRESS") || "The Gains Lab, United States";

// Unsubscribe tokens: HMAC-SHA256(user_id) under LIFECYCLE_CRON_KEY (the
// lifecycle secret doubles as the signing key — one secret to manage). If
// the secret is unset, links can't be minted and senders omit them.
const UNSUB_SECRET = Deno.env.get("LIFECYCLE_CRON_KEY");

export const PLAN_NAMES: Record<string, string> = {
  coach: "AI Coach",
  nutrition: "AI Nutrition",
  coach_nutrition: "AI Coach + Nutrition",
  programming: "AI Programming",
  engine: "AI Year of the Engine",
  all_access: "All Access",
};

export function planName(plan: string | null | undefined): string {
  return (plan && PLAN_NAMES[plan]) || plan || "your plan";
}

// Recovery links go to the plan's FEATURE page, not /checkout — the checkout
// route needs a signed-in session, and recovery clicks usually arrive in an
// email client's browser with no session. Feature pages sell the plan AND
// check out anonymously; the webhook matches the purchase back by email.
const PLAN_LINKS: Record<string, string> = {
  coach: "/features/coaching",
  nutrition: "/features/nutrition",
  coach_nutrition: "/features/nutrition",
  programming: "/features/programs",
  engine: "/features/engine",
  all_access: "/features",
};

export function planLink(plan: string | null | undefined): string {
  return SITE + ((plan && PLAN_LINKS[plan]) || "/features");
}

// ── Escaping & names ────────────────────────────────────────────────────────

/** Escape user-controlled strings before interpolating into email HTML. */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** First name from a full_name, HTML-escaped; null when unusable. */
export function firstNameOf(fullName: string | null | undefined): string | null {
  const first = fullName?.trim().split(/\s+/)[0];
  return first ? escapeHtml(first) : null;
}

// ── HMAC unsubscribe tokens ─────────────────────────────────────────────────

async function hmacHex(value: string): Promise<string | null> {
  if (!UNSUB_SECRET) return null;
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(UNSUB_SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Per-recipient unsubscribe URL, or null when no user / no secret. */
export async function unsubscribeUrl(userId: string | null): Promise<string | null> {
  if (!userId) return null;
  const token = await hmacHex(userId);
  if (!token) return null;
  const base = Deno.env.get("SUPABASE_URL");
  if (!base) return null;
  return `${base}/functions/v1/email-unsubscribe?u=${userId}&t=${token}`;
}

/** Verify an unsubscribe token minted by unsubscribeUrl. */
export async function verifyUnsubscribeToken(userId: string, token: string): Promise<boolean> {
  const expected = await hmacHex(userId);
  if (!expected || expected.length !== token.length) return false;
  let r = 0;
  for (let i = 0; i < expected.length; i++) r |= expected.charCodeAt(i) ^ token.charCodeAt(i);
  return r === 0;
}

// ── HTML chrome ─────────────────────────────────────────────────────────────

/** UTM-tag a site path so clicks (and any signup/purchase they lead to)
 *  attribute back to the specific email template that sent them. */
export function tagged(path: string, campaign: string): string {
  const sep = path.includes("?") ? "&" : "?";
  return `${SITE}${path}${sep}utm_source=gainslab_email&utm_medium=email&utm_campaign=${campaign}`;
}

export const emailLink = (path: string, label: string, campaign = "email") =>
  `<a href="${tagged(path, campaign)}" style="color:#0074d4;text-decoration:none;font-weight:600">${label}</a>`;

export const emailButton = (path: string, label: string, campaign = "email") =>
  `<p><a href="${tagged(path, campaign)}" style="display:inline-block;background:#0074d4;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600">${label}</a></p>`;

// ── The personal-note format (founder, 2026-12-30) ─────────────────────────
// The seven automatic marketing emails look like the notes the founder
// writes by hand in the admin composer (admin-send-email): the same column,
// left-aligned with no padding, the mail client's own text size, no buttons.
// Every link is blue and underlined; the one main link stands alone on its
// own line in bold. The small gray footer stays as it was.

const NOTE_LINK = "color:#0074d4;text-decoration:underline";

/** A link inside a sentence: blue, underlined, normal weight. */
export const noteLink = (path: string, label: string, campaign = "email") =>
  `<a href="${tagged(path, campaign)}" style="${NOTE_LINK}">${label}</a>`;

/** The email's main link, on its own line: blue, underlined, bold. Takes a
 *  full address, so a caller that builds its own can use it too. */
export const noteMainLinkTo = (href: string, label: string) =>
  `<p><a href="${href}" style="${NOTE_LINK};font-weight:700">${label}</a></p>`;

export const noteMainLink = (path: string, label: string, campaign = "email") =>
  noteMainLinkTo(tagged(path, campaign), label);

/** An evaluation's verdict quoted back, as the composer quotes it. */
export const noteQuote = (escapedText: string) =>
  `<p style="border-left:3px solid #ccc;padding-left:14px;font-style:italic;font-weight:600;color:#333">&ldquo;${escapedText}&rdquo;</p>`;

/** The shell of a personal note: the composer's column, then the small gray
 *  footer every automatic email carries (sender, unsubscribe when there is an
 *  account, postal address). A note the founder sends to one person has no
 *  footer; these are sent automatically to many, so they keep theirs. */
export function noteWrap(inner: string, opts: { unsubUrl?: string | null } = {}): string {
  const unsub = opts.unsubUrl
    ? ` · <a href="${opts.unsubUrl}" style="color:#9a9890">unsubscribe</a>`
    : "";
  return (
    `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 560px; margin: 0; color: #1a1a1a; line-height: 1.6;">` +
    inner +
    `<p style="color:#9a9890;font-size:12px;margin-top:28px">${SENDER_NAME} · <a href="${SITE}" style="color:#9a9890">${SITE.replace("https://", "")}</a>${unsub}<br>${escapeHtml(POSTAL_ADDRESS)}</p>` +
    `</div>`
  );
}

/**
 * The shared email shell: brand footer with the CAN-SPAM postal address and,
 * when provided, the recipient's unsubscribe link.
 */
export function emailWrap(inner: string, opts: { unsubUrl?: string | null; maxWidth?: number } = {}): string {
  const width = opts.maxWidth ?? 560;
  const unsub = opts.unsubUrl
    ? ` · <a href="${opts.unsubUrl}" style="color:#9a9890">unsubscribe</a>`
    : "";
  return (
    `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;max-width:${width}px;margin:0 auto;padding:24px;color:#1a1a1a;font-size:15px;line-height:1.6">` +
    inner +
    `<p style="color:#9a9890;font-size:12px;margin-top:28px">${SENDER_NAME} · <a href="${SITE}" style="color:#9a9890">${SITE.replace("https://", "")}</a>${unsub}<br>${escapeHtml(POSTAL_ADDRESS)}</p>` +
    `</div>`
  );
}

// ── Send + log ──────────────────────────────────────────────────────────────

/** POST one email through Resend. Returns the message id, or null on failure
 *  (logged, never thrown — automated emails are always best-effort).
 *
 *  `idempotencyKey` (one email to one person, e.g. "welcome_1/<user id>"):
 *  Resend keeps it for 24 hours and answers a repeat of the same request with
 *  the first send's result instead of sending again. That covers the one case
 *  our own records cannot: Resend took the email but we never heard back, so
 *  we recorded a failure and tried again. */
export async function sendViaResend(
  to: string,
  subject: string,
  html: string,
  idempotencyKey?: string,
): Promise<string | null> {
  if (!RESEND_API_KEY) {
    console.error("[checkout-emails] RESEND_API_KEY not configured; skipping send");
    return null;
  }
  try {
    const resp = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        "Content-Type": "application/json",
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey.slice(0, 256) } : {}),
      },
      body: JSON.stringify({
        from: `${SENDER_NAME} <${FROM_EMAIL}>`,
        to: [to],
        subject,
        html,
        reply_to: FROM_EMAIL,
      }),
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      console.error("[checkout-emails] Resend error:", err);
      return null;
    }
    const data = await resp.json();
    return (data?.id as string) ?? null;
  } catch (e) {
    console.error("[checkout-emails] Resend call failed:", e);
    return null;
  }
}

/** Log a send to email_sends (admin user page history, timeline, dedup).
 *  user_id is NOT NULL there, so account-less sends are simply not logged.
 *  Failed sends log with status='failed' — candidate RPCs ignore those rows,
 *  so a transient failure retries on the next run instead of suppressing. */
export async function logEmailSend(
  supa: any,
  userId: string | null,
  templateKey: string,
  subject: string,
  messageId: string | null,
): Promise<void> {
  if (!userId) return;
  try {
    await supa.from("email_sends").insert({
      user_id: userId,
      template_key: templateKey,
      subject,
      resend_message_id: messageId,
      status: messageId ? "sent" : "failed",
    });
  } catch (e) {
    console.error("[checkout-emails] email_sends log failed:", e);
  }
}

// ── The checkout emails themselves ──────────────────────────────────────────

/** What the recovery email may say about the person, when it is known. */
export interface RecoveryFacts {
  /** Already HTML-escaped (firstNameOf). */
  firstName?: string | null;
  /** They have a finished evaluation they can see. */
  evaluationDone?: boolean;
  /** They have a saved profile. */
  profileStarted?: boolean;
  /** The billing period of the checkout they left: "monthly" or "quarterly". */
  interval?: string | null;
}

/** In this email the Engine goes by its plain name (founder, Dec '26). */
function recoveryPlanName(plan: string | null | undefined): string {
  return plan === "engine" ? "Year of the Engine" : planName(plan);
}

/** One line on what is already saved for them, or nothing. Only AI
 *  Programming (and All Access, which includes it) is built from the
 *  evaluation; on any other plan it is the Coach that uses it. */
function recoverySavedLine(plan: string, facts: RecoveryFacts): string {
  if (facts.evaluationDone) {
    return plan === "programming" || plan === "all_access"
      ? `<p>Your evaluation is saved, and your training will build on it.</p>`
      : `<p>Your evaluation is saved, and your AI Coach will use it to personalize your coaching.</p>`;
  }
  if (facts.profileStarted) return `<p>Your profile is saved, so you can continue to your evaluation anytime.</p>`;
  return "";
}

/** Where the recovery button goes: straight back to checkout for the plan
 *  and billing period they had picked (founder, 2026-12-29). /checkout takes
 *  a signed-in person through the account's checkout and a signed-out one
 *  straight to Stripe, for these three plans only; any other plan is bought
 *  from the pricing page. (The comeback emails keep planLink.) */
export function recoveryLink(plan: string | null | undefined, interval?: string | null): string {
  const tags = "utm_source=gainslab_email&utm_medium=email&utm_campaign=checkout_recovery";
  if (plan === "programming" || plan === "engine" || plan === "all_access") {
    return `${SITE}/checkout?plan=${plan}&interval=${interval === "quarterly" ? "quarterly" : "monthly"}&${tags}`;
  }
  return `${SITE}/pricing?${tags}`;
}

/** The prospect-facing recovery email (checkout.session.expired). Founder's
 *  wording, Dec '26. Who gets it and when is the webhook's rule, unchanged. */
export function buildRecoveryEmail(
  plan: string,
  unsubUrl: string | null = null,
  facts: RecoveryFacts = {},
): { subject: string; html: string } {
  const name = recoveryPlanName(plan);
  const subject = `Still thinking about ${name}?`;
  const html = noteWrap(
    `<p>${facts.firstName ? `Hi ${facts.firstName},` : "Hi,"}</p>` +
    `<p>I saw you were checking out ${escapeHtml(name)}. No pressure here. I just wanted to make sure nothing got in your way.</p>` +
    recoverySavedLine(plan, facts) +
    noteMainLinkTo(recoveryLink(plan, facts.interval), "Pick up where you left off") +
    `<p>If you're still deciding, ${noteLink("/examples", "take a look at some real training examples from our athletes", "checkout_recovery")}.</p>` +
    `<p>Questions about the program? Just reply. It comes straight to me.</p>` +
    `<p>&ndash; Matt</p>`,
    { unsubUrl },
  );
  return { subject, html };
}

// ── Cancellation lifecycle emails (July '26) ────────────────────────────────
// Transactional account-state emails — sent by stripe-webhook at the two
// cancellation moments (scheduled / effective). No unsubscribe link: these
// confirm account changes, they don't market. All copy founder-approved.

const CANCEL_REPLY_LINE = `<p>Changed your mind, or something we could've done better? Just reply. We read all incoming emails.</p>`;

function greeting(fullName: string | null | undefined): string {
  const first = firstNameOf(fullName);
  return `<p>Hi ${first ?? "there"},</p>`;
}

function fmtDateSec(sec: number | null | undefined): string | null {
  if (typeof sec !== "number" || !isFinite(sec)) return null;
  return new Date(sec * 1000).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}

/** Ack when a cancellation is scheduled (cancel_at_period_end flips true). */
export function buildCancelScheduledEmail(args: {
  fullName: string | null;
  plan: string | null;
  lapseSec: number | null;
}): { subject: string; html: string } {
  const lapse = fmtDateSec(args.lapseSec);
  const subject = lapse ? `Your cancellation is set for ${lapse}` : "Your cancellation is scheduled";
  const html = emailWrap(
    greeting(args.fullName) +
    `<p>Confirming: your subscription is set to end${lapse ? ` on <strong>${lapse}</strong>` : " at the end of your billing period"}, and you won't be charged again. Until then, nothing changes — you have full access, so every training day between now and then is yours.</p>` +
    (() => {
      switch (returnKind(args.plan)) {
        case "programming":
          return `<p>After that, your account stays put. ${PROGRAMMING_RETURN}</p>`;
        case "both":
          return `<p>After that, your account stays put. ${PROGRAMMING_RETURN} ${ENGINE_RETURN_ALSO}</p>`;
        case "engine":
          return `<p>After that, your account stays put. ${ENGINE_RETURN}</p>`;
        default:
          return `<p>After that, your account stays put: your training history and PRs are saved, and they'll be here if you ever come back.</p>`;
      }
    })() +
    CANCEL_REPLY_LINE,
  );
  return { subject, html };
}

/** Confirmation when a scheduled cancellation is removed. */
export function buildCancelUnscheduledEmail(args: { fullName: string | null }): { subject: string; html: string } {
  const subject = "Your cancellation has been removed";
  const html = emailWrap(
    greeting(args.fullName) +
    `<p>Good news made official: your scheduled cancellation has been removed and your subscription continues as normal. Glad you're staying.</p>` +
    `<p>If anything prompted the wobble, we'd genuinely like to hear it — just reply. We read all incoming emails.</p>`,
  );
  return { subject, html };
}

// ── What coming back looks like, by product (2026-11-21) ────────────────────
// AI Programming: when access ends the program is ARCHIVED — kept to look
// back on, but a returner starts a new program from a fresh evaluation. The
// old copy promised "your spot in the program" to everyone, which is no
// longer true for Programming. The Engine is RESET when access ends (decided
// the same day): every session and record is kept, but a returner sets the
// Engine up again (two questions) and starts at Day 1 — so nothing here may
// promise a saved position or "where you left off". Any other plan, or a plan
// we could not read, gets a sentence that is true for both.
type ReturnKind = "programming" | "engine" | "both" | "other";

function returnKind(plan: string | null | undefined): ReturnKind {
  if (plan === "all_access") return "both";
  if (plan === "programming") return "programming";
  if (plan === "engine") return "engine";
  return "other";
}

const PROGRAMMING_RETURN =
  "Your training history and PRs stay on your account, and the program you were on is kept so you can look back at it. If you come back, you start a new program, built from a fresh evaluation of where you are then.";

const ENGINE_RETURN =
  "Every session you logged and every record you set stays on your account. If you come back, you set the Engine up again (two quick questions) and start at Day 1, with pacing built from a fresh time trial.";

/** The Engine sentence for All Access, after PROGRAMMING_RETURN has already
 *  said that history and PRs are kept. */
const ENGINE_RETURN_ALSO =
  "The Engine works the same way: every session you logged is kept, and if you come back you set it up again (two quick questions) and start at Day 1.";

/** Goodbye when the subscription actually ends. Two forks: voluntary
 *  (they scheduled it) vs involuntary (dunning exhausted → auto-cancel). */
export function buildGoodbyeEmail(args: {
  fullName: string | null;
  plan: string | null;
  involuntary: boolean;
}): { subject: string; html: string } {
  const kind = returnKind(args.plan);
  const link = `${planLink(args.plan)}?utm_source=gainslab_email&utm_medium=email&utm_campaign=${args.involuntary ? "card_failed_comeback" : "goodbye_comeback"}`;
  const button = `<p><a href="${link}" style="display:inline-block;background:#0074d4;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600">${args.involuntary ? "Resubscribe" : "Come back anytime"}</a></p>`;
  if (args.involuntary) {
    // (2026-11-24) Was "your progress is safe" / "your access paused today.
    // That's the only thing that happened; nothing was lost." — sent only
    // after the retries are exhausted and the subscription has ENDED, and
    // followed by a paragraph saying they start a new program. History and
    // PRs are kept (said below); the access is not paused, it has ended.
    const subject = "Your card declined — your access has ended";
    const html = emailWrap(
      greeting(args.fullName) +
      `<p>Your renewal didn't go through — the card on file was declined and the automatic retries couldn't recover it, so your access ended today.</p>` +
      (kind === "programming"
        ? `<p>${PROGRAMMING_RETURN} Resubscribe with a working card and you can run that evaluation and build it the same day:</p>`
        : kind === "both"
        ? `<p>${PROGRAMMING_RETURN} ${ENGINE_RETURN_ALSO} Resubscribe with a working card and you can build the new program and start the Engine the same day:</p>`
        : kind === "engine"
        ? `<p>${ENGINE_RETURN} Resubscribe with a working card and you can be training again the moment it goes through:</p>`
        : `<p>Your training history and PRs are saved. Resubscribe with a working card and your access is back the moment it goes through:</p>`) +
      button +
      `<p>If the decline looks wrong on your end, just reply. We read all incoming emails.</p>`,
    );
    return { subject, html };
  }
  const subject = "Your subscription has ended — your progress hasn't";
  const html = emailWrap(
    greeting(args.fullName) +
    `<p>Your subscription wrapped up today, as scheduled. Thanks for training with us.</p>` +
    (kind === "programming"
      ? `<p>${PROGRAMMING_RETURN}</p>`
      : kind === "both"
      ? `<p>${PROGRAMMING_RETURN} ${ENGINE_RETURN_ALSO}</p>`
      : kind === "engine"
      ? `<p>${ENGINE_RETURN}</p>`
      : `<p>Everything you logged is saved on your account, history and PRs included, and it'll be here if you return next month or next year.</p>`) +
    `<p>The door's open anytime:</p>` +
    button,
  );
  return { subject, html };
}

/** The founder-facing high-intent alert (2nd checkout open within 24h). */
export function buildIntentAlertEmail(args: {
  email: string | null;
  userId: string | null;
  plans: string[];
  attemptCount: number;
}): { subject: string; html: string } {
  const who = args.email ? escapeHtml(args.email) : (args.userId ?? "unknown");
  const plansLine = args.plans.map(planName).map(escapeHtml).join(", ") || "unknown plan";
  const subject = `High-intent checkout: ${args.email ?? args.userId ?? "unknown"} (${args.plans.map(planName).join(", ") || "unknown plan"})`;
  const timelineLink = args.userId
    ? `<p><a href="${SITE}/admin/users/${args.userId}/timeline">Open their admin timeline →</a></p>`
    : "";
  const html = emailWrap(
    `<p><strong>${who}</strong> has opened checkout <strong>${args.attemptCount}×</strong> in the last 24 hours without completing.</p>` +
    `<p>Plans viewed: ${plansLine}.</p>` +
    timelineLink +
    `<p style="color:#5a584f">This is the same-day window — a personal note converts better than the automated recovery email they'll get at the 24h mark.</p>`,
  );
  return { subject, html };
}

/** Founder-facing alert: a user just completed their evaluation — the warmest
 *  lead in the funnel. A personal note from the composer beats the automated
 *  eval follow-up (which waits 5 days after any manual send). */
export function buildEvalCompletedAlert(args: {
  email: string | null;
  fullName: string | null;
  userId: string;
  headline: string | null;
}): { subject: string; html: string } {
  const who = args.email ?? args.userId;
  const subject = `Evaluation completed: ${who}`;
  const nameLine = args.fullName ? `<p><strong>${escapeHtml(args.fullName)}</strong> (${escapeHtml(who)})` : `<p><strong>${escapeHtml(who)}</strong>`;
  const headlineBlock = args.headline
    ? `<p style="border-left:3px solid #ccc;padding-left:12px;color:#5a584f">${escapeHtml(args.headline)}</p>`
    : "";
  const html = emailWrap(
    `${nameLine} just completed their evaluation.</p>` +
    headlineBlock +
    `<p><a href="${SITE}/admin/users/${args.userId}">Open their admin page →</a> — the ✉ Message button opens the composer; a send from there delays the automated follow-up to 5 days after yours.</p>` +
    `<p style="color:#5a584f">If you do nothing, the eval-aware follow-up goes out automatically in 2–3 days.</p>`,
  );
  return { subject, html };
}

/** Founder-facing alert: a program generation job failed terminally. The
 *  athlete saw a failure message in the app and has no new program — without
 *  this alert the failure is invisible until someone stumbles on it (Wesley
 *  waited 8 days after an Aug '26 legality-guard failure before retrying). */
export function buildGenerationFailedAlert(args: {
  email: string | null;
  fullName: string | null;
  userId: string;
  stage: string | null;
  error: string;
  monthNumber: number | null;
}): { subject: string; html: string } {
  const who = args.email ?? args.userId;
  const subject = `Program generation FAILED: ${who}`;
  const nameLine = args.fullName
    ? `<p><strong>${escapeHtml(args.fullName)}</strong> (${escapeHtml(who)})`
    : `<p><strong>${escapeHtml(who)}</strong>`;
  const monthBit = args.monthNumber != null ? ` (month ${args.monthNumber})` : "";
  const continuationNote = (args.monthNumber ?? 1) >= 2
    ? `<p style="color:#5a584f">This was a continuation — their existing months are untouched; only the new month failed to generate.</p>`
    : `<p style="color:#5a584f">This was a first program — they currently have nothing, and the app told them generation failed. A quick personal note may save the signup.</p>`;
  const html = emailWrap(
    `${nameLine}'s program generation${monthBit} failed.</p>` +
    `<p style="border-left:3px solid #c0392b;padding-left:12px;color:#5a584f">` +
    (args.stage ? `Stage: <strong>${escapeHtml(args.stage)}</strong><br>` : "") +
    `${escapeHtml(args.error)}</p>` +
    continuationNote +
    `<p><a href="${SITE}/admin/users/${args.userId}">Open their admin page →</a></p>`,
  );
  return { subject, html };
}

export { ALERT_EMAIL };
