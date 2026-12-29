/**
 * eval-followup-email — the email a day after someone finishes their free
 * evaluation (Dec '26, founder's wording).
 *
 * eval_followup_candidates decides who and when. The email quotes the
 * evaluation's own one-line verdict back to them, names the two plans and
 * the price, and its one button is the proof (/examples). With no verdict to
 * quote, the opening links to their evaluation instead.
 *
 * The plan names link to the features page, not to checkout: someone who is
 * only curious should not land in the checkout-recovery funnel by clicking.
 */

import { emailButton, emailLink, emailWrap, escapeHtml } from "./checkout-emails.ts";

export const EVAL_FOLLOWUP_SUBJECT = "Your evaluation, and what to do with it";

/** `headline` is the evaluation's one-line verdict, quoted as written (escaped here). */
export function renderEvalFollowup(
  firstName: string | null,
  unsubUrl: string | null,
  facts: { headline?: string | null } = {},
): string {
  const headline = facts.headline?.trim();
  const opening = headline
    ? `<p>Matt here. Your evaluation is done, and this was the verdict:</p>` +
      `<p style="border-left:3px solid #ccc;padding-left:12px;color:#5a584f"><em>&ldquo;${escapeHtml(headline)}&rdquo;</em></p>`
    : `<p>Matt here. Your evaluation is done, and ${emailLink("/profile?evaluation=1", "you can read it here", "eval_followup")}.</p>`;
  return emailWrap(
    `<p>${firstName ? `Hi ${firstName},` : "Hi,"}</p>` +
    opening +
    `<p>An evaluation you don't act on is just interesting reading. The value comes from training built on it.</p>` +
    `<ul>` +
    `<li>${emailLink("/features/programs", "AI Programming", "eval_followup")} is built around your strengths, weaknesses and goals, and adjusts each week based on your results.</li>` +
    `<li>${emailLink("/features/engine", "Year of the Engine", "eval_followup")} is for athletes who want to focus on conditioning, with every session personalized to your performance.</li>` +
    `</ul>` +
    `<p>Both are $29.99 a month and include AI Coach, which knows your evaluation and your training.</p>` +
    emailButton("/examples", "SEE REAL TRAINING EXAMPLES", "eval_followup") +
    `<p>Not sure which one fits? Just reply and I'll help you choose.</p>` +
    `<p>&ndash; Matt</p>`,
    { unsubUrl },
  );
}
