/**
 * free-limit-email — the three-questions email for someone who has NOT run
 * an evaluation yet (Dec '26, founder's wording).
 *
 * The email goes out when a free account has asked its three Coach questions
 * (free_limit_candidates decides who and when; that rule is unchanged). The
 * old wording sold the plans to everyone. Someone with no evaluation still
 * has a free tool they have not used, so this version points them there
 * first. Someone who has run their evaluation still gets the wording in
 * lifecycle-nudges/index.ts (renderFreeLimit).
 */

import { emailButton, emailLink, emailWrap } from "./checkout-emails.ts";

export const FREE_LIMIT_NO_EVAL_SUBJECT = "You used all three. Here's what's next";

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
