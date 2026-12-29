/**
 * welcome-series — the three emails a new signup gets (Dec '26).
 *
 * They replace the single welcome email (welcome_nudge) for everyone who
 * signs up from go-live on. Who gets which, and when, is decided by the
 * candidate rules in the welcome_series migration; this file is only the
 * wording, so it can be read and tested without sending anything.
 *
 *   welcome_1  a note from Matt, minutes after the address is confirmed
 *   welcome_2  the free things in the account, 36 hours after signup
 *   welcome_3  a quick question, 7 days after signup
 *
 * welcome_1 is the founder's own text. welcome_2 and welcome_3 each have a
 * second wording for someone who has started a profile but has not run an
 * evaluation, so the email never asks them to begin what they have begun.
 * welcome_2 also leaves out its Coach section for someone who has already
 * asked all three free questions.
 */

import { emailButton, emailLink, emailWrap } from "./checkout-emails.ts";

export type WelcomeKey = "welcome_1" | "welcome_2" | "welcome_3";

/** What the wording depends on, beyond the name. */
export interface WelcomeFacts {
  /** They have a saved profile (but no evaluation, or they would not be sent this). */
  profileStarted?: boolean;
  /** They have asked all three free Coach questions (welcome_2 leaves its Coach section out). */
  questionsUsedUp?: boolean;
  /** Whole days since they signed up, for welcome_3's "a week ago". */
  daysSinceSignup?: number;
}

export const WELCOME_SUBJECTS: Record<WelcomeKey, string> = {
  welcome_1: "Welcome to The Gains Lab",
  welcome_2: "The free stuff in your account",
  welcome_3: "Quick question",
};

const hi = (firstName: string | null) => `<p>${firstName ? `Hi ${firstName},` : "Hi,"}</p>`;
const SIGN_OFF = `<p>&ndash; Matt</p>`;

// ── welcome_1 ───────────────────────────────────────────────────────────────

export function renderWelcome1(firstName: string | null, unsubUrl: string | null): string {
  return emailWrap(
    hi(firstName) +
    `<p>This is Coach Matt. Thanks for joining The Gains Lab.</p>` +
    `<p>This is not just another program. It's a training platform with an AI Coach that knows our methodology and delivers personalized coaching in every workout.</p>` +
    `<p>Before you train, the Coach explains the day's intent and gives you guidance for each training block. During the workout, it's right there on the page to answer questions. Afterward, it reviews your session and analyzes your performance.</p>` +
    `<p>AI Coach is built into both of our training products:</p>` +
    `<ul>` +
    `<li><strong>AI Programming</strong> is built around you and updates each week based on your results. Need more customization? Just tell the Coach.</li>` +
    `<li><strong>Year of the Engine</strong> offers eight conditioning tracks as well as a fully personalized option, with every training day calibrated to your performance.</li>` +
    `</ul>` +
    `<p>You can start for free right now. Complete your profile (about five minutes) and run your free evaluation. You'll see your strengths, weaknesses and training priorities, and it's yours to keep whether you train with us or not.</p>` +
    emailButton("/profile", "GET MY FREE EVALUATION", "welcome_1") +
    `<p>Your account also includes three free questions with AI Coach. Ask anything about fitness, training, nutrition or recovery. With your profile completed, you'll get personalized, actionable answers.</p>` +
    `<p>If you have a question for me, just reply here or message me right in the chat. This is an AI platform, but human coaches are just a click away.</p>` +
    SIGN_OFF,
    { unsubUrl },
  );
}

// ── welcome_2 ───────────────────────────────────────────────────────────────

export function renderWelcome2(firstName: string | null, unsubUrl: string | null, facts: WelcomeFacts = {}): string {
  const opening = facts.questionsUsedUp
    ? `<p>Matt here with a quick note. You still have a free evaluation waiting in your account.</p>`
    : `<p>Matt here with a quick note. You have two free tools in your account right now.</p>`;
  const evaluation = facts.profileStarted
    ? `<p>You've already started your profile. Finish it and run your free evaluation, and our AI Coach will analyze your fitness: strengths, weaknesses and training priorities. You don't need perfect numbers, and estimates are fine. It only takes a few minutes.</p>`
    : `<p>Complete your profile and run your free evaluation. Our AI Coach will analyze your fitness: strengths, weaknesses and training priorities. You don't need perfect numbers, and estimates are fine. It takes about five minutes.</p>`;
  const coachQuestions = facts.questionsUsedUp
    ? ""
    : `<p><strong>Your Free AI Coach Questions</strong></p>` +
      `<p>Your account comes with three. Not sure what to ask? Try one of these:</p>` +
      `<ul>` +
      `<li>"Which of my skills should be my top priority?"</li>` +
      `<li>"I want to lose weight and maintain strength. How should I balance macronutrients?"</li>` +
      `<li>"I'm on the road this week. Give me three hotel-friendly bodyweight metcons."</li>` +
      `</ul>`;
  return emailWrap(
    hi(firstName) +
    opening +
    `<p><strong>Your Evaluation</strong></p>` +
    evaluation +
    `<p>The evaluation is yours to keep. Train with us, or use it to build your own program.</p>` +
    emailButton("/profile", "GET MY FREE EVALUATION", "welcome_2") +
    coachQuestions +
    `<p>Questions for me? Just reply here.</p>` +
    SIGN_OFF,
    { unsubUrl },
  );
}

// ── welcome_3 ───────────────────────────────────────────────────────────────

/** "a week ago" is only said while it is true. The 3-day hold can push this
 *  email past day 7; from day 10 it says "over a week ago" (the rules stop
 *  sending it after day 14). */
export function joinedAgo(daysSinceSignup: number | undefined): string {
  return daysSinceSignup !== undefined && daysSinceSignup >= 10 ? "over a week ago" : "a week ago";
}

export function renderWelcome3(firstName: string | null, unsubUrl: string | null, facts: WelcomeFacts = {}): string {
  const ago = joinedAgo(facts.daysSinceSignup);
  const opening = facts.profileStarted
    ? `<p>You joined The Gains Lab ${ago} and started your profile, but you haven't run your free evaluation yet. Is anything holding you back?</p>`
    : `<p>You joined The Gains Lab ${ago}, and I noticed you haven't run your free evaluation yet. Is anything holding you back?</p>`;
  const ready = facts.profileStarted
    ? `<p>If you're ready, ${emailLink("/profile", "you can pick up where you left off", "welcome_3")}. It only takes a few minutes.</p>`
    : `<p>If you're ready, ${emailLink("/profile", "you can start here", "welcome_3")}. It takes about 5 minutes.</p>`;
  return emailWrap(
    hi(firstName) +
    opening +
    `<p>If you have a question or something isn't working, just reply and let me know. I'm happy to help.</p>` +
    ready +
    SIGN_OFF,
    { unsubUrl },
  );
}

export const WELCOME_RENDER: Record<
  WelcomeKey,
  (firstName: string | null, unsubUrl: string | null, facts?: WelcomeFacts) => string
> = {
  welcome_1: renderWelcome1,
  welcome_2: renderWelcome2,
  welcome_3: renderWelcome3,
};

/** Whole days between signup and now; undefined when the date is unreadable. */
export function daysSince(signedUpAt: string | null | undefined, now: Date = new Date()): number | undefined {
  if (!signedUpAt) return undefined;
  const t = Date.parse(signedUpAt);
  if (Number.isNaN(t)) return undefined;
  return Math.floor((now.getTime() - t) / 86_400_000);
}
