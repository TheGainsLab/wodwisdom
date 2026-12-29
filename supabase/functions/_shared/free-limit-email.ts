/**
 * free-limit-email — the three-questions email (Dec '26, founder's wording).
 *
 * It goes out when a free account has asked its three Coach questions
 * (free_limit_candidates decides who and when; that rule is unchanged).
 * One subject, two emails:
 *
 *   no evaluation yet   they still have a free tool they have not used, so
 *                       the email points them to the evaluation, with a
 *                       second wording if they have started a profile.
 *   evaluation done     the email quotes their evaluation's one-line verdict
 *                       back to them and shows the plans. With no verdict to
 *                       quote, it links to their evaluation instead.
 */

import { emailButton, emailLink, emailWrap, escapeHtml } from "./checkout-emails.ts";

export const FREE_LIMIT_SUBJECT = "You used all three. Here's what's next";

export function renderFreeLimitNoEval(
  firstName: string | null,
  unsubUrl: string | null,
  facts: { profileStarted?: boolean } = {},
): string {
  const evaluation = facts.profileStarted
    ? `<p>You have another free tool waiting: your fitness evaluation. You've already started your profile, so you're only a few minutes away. Finish it, run your free evaluation, and we'll identify your strengths, weaknesses and training priorities. It's yours to keep.</p>`
    : `<p>You have another free tool waiting: your fitness evaluation. Complete your profile, run your free evaluation, and we'll identify your strengths, weaknesses and training priorities. It takes about five minutes, and it's yours to keep.</p>`;
  return emailWrap(
    `<p>${firstName ? `Hi ${firstName},` : "Hi,"}</p>` +
    `<p>You've used your three free AI Coach questions. I hope the answers were useful.</p>` +
    evaluation +
    emailButton("/profile", "GET MY FREE EVALUATION", "free_limit_nudge") +
    `<p>As a reminder, AI Coach is built into ${emailLink("/features", "both of our training plans", "free_limit_nudge")}, so you can ask questions and get personalized coaching as you train.</p>` +
    `<p>&ndash; Matt</p>`,
    { unsubUrl },
  );
}

/** For someone who has finished their evaluation. `headline` is the
 *  evaluation's own one-line verdict, quoted as written (escaped here). */
export function renderFreeLimitWithEval(
  firstName: string | null,
  unsubUrl: string | null,
  facts: { headline?: string | null } = {},
): string {
  const headline = facts.headline?.trim();
  const opening = headline
    ? `<p>You've used your three free AI Coach questions and completed your evaluation. Here's what it said:</p>` +
      `<p style="border-left:3px solid #ccc;padding-left:12px;color:#5a584f"><em>&ldquo;${escapeHtml(headline)}&rdquo;</em></p>`
    : `<p>You've used your three free AI Coach questions and completed your evaluation. ${emailLink("/profile", "You can revisit your evaluation here", "free_limit_nudge")}.</p>`;
  return emailWrap(
    `<p>${firstName ? `Hi ${firstName},` : "Hi,"}</p>` +
    opening +
    `<p>On a training plan, your AI Coach uses your evaluation to personalize your coaching. It's like having a high-level coach by your side every time you train.</p>` +
    `<p>AI Programming and Year of the Engine both include AI Coach, and each is $29.99 a month.</p>` +
    emailButton("/features", "SEE THE PLANS", "free_limit_nudge") +
    `<p>&ndash; Matt</p>`,
    { unsubUrl },
  );
}
