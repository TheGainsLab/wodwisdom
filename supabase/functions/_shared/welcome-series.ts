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
 */

import { emailButton, emailLink, emailWrap } from "./checkout-emails.ts";

export type WelcomeKey = "welcome_1" | "welcome_2" | "welcome_3";

/** What the wording depends on, beyond the name. */
export interface WelcomeFacts {
  /** They have a saved profile (but no evaluation, or they would not be sent this). */
  profileStarted?: boolean;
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
    `<p>Matt here. Thanks for joining The Gains Lab.</p>` +
    `<p>This isn't just a training program. It's a training platform with an AI Coach trained on our methodology. The Coach knows your profile, your goals, your training and your results &mdash; so the guidance you get is specific to you.</p>` +
    `<ul>` +
    `<li><strong>Before you train:</strong> It tells you how to pace the session and what to focus on.</li>` +
    `<li><strong>During a workout:</strong> It's right there on the page, knows what you're doing that day and answers your questions as you go.</li>` +
    `<li><strong>Afterward:</strong> It reviews your session, analyzes your performance and tells you what your numbers mean.</li>` +
    `</ul>` +
    `<p>AI Coach is built into both of our training products:</p>` +
    `<ul>` +
    `<li><strong>AI Programming</strong> is built around you and adjusts each week based on your results. Ask the Coach to change your training, and it does.</li>` +
    `<li><strong>Year of the Engine</strong> offers eight conditioning programs, with training personalized to your performance.</li>` +
    `</ul>` +
    `<p>But you can start for free right now.</p>` +
    `<p>Complete your profile (about five minutes) and run your free evaluation. We'll identify your strengths, weaknesses and training priorities. The evaluation is yours to keep whether you train with us or not.</p>` +
    `<p>Your account also includes three free questions with AI Coach. Ask anything about fitness, training, nutrition or recovery. With your profile completed, the Coach can give you personalized, actionable answers.</p>` +
    emailButton("/profile", "GET MY FREE EVALUATION", "welcome_1") +
    `<p>If you have a question for me, just reply here or message me right in the chat. This is an AI platform, but human coaches are just a click away.</p>` +
    SIGN_OFF,
    { unsubUrl },
  );
}

// ── welcome_2 ───────────────────────────────────────────────────────────────

export function renderWelcome2(firstName: string | null, unsubUrl: string | null, facts: WelcomeFacts = {}): string {
  const evaluation = facts.profileStarted
    ? `<p>You've already started your profile, and your numbers are saved. Finish it and run your free evaluation, and our AI candidly analyzes your fitness: strengths, weaknesses and training priorities. Estimates count, and an honest guess beats a blank. Share it with your coach, or build your next training block on it.</p>`
    : `<p>Complete your profile and our AI candidly analyzes your fitness: strengths, weaknesses and training priorities. It takes about 5 minutes. Estimates count, and an honest guess beats a blank. Share it with your coach, or build your next training block on it.</p>`;
  return emailWrap(
    hi(firstName) +
    `<p>Matt again. There's real value sitting in your account, and it's free.</p>` +
    `<p><strong>Your Fitness Evaluation</strong></p>` +
    evaluation +
    `<p><strong>Your 3 AI Coach questions</strong></p>` +
    `<p>Not sure what to ask? Try one of these:</p>` +
    `<ul>` +
    `<li>"What should I work on first?"</li>` +
    `<li>"How do I pace a 20-minute workout?"</li>` +
    `<li>"How should I train around a busy week?"</li>` +
    `</ul>` +
    emailButton("/profile", "GET MY FREE EVALUATION", "welcome_2") +
    `<p><strong>When you want more:</strong> ${emailLink("/features/programs", "AI Programming", "welcome_2")} builds your training around you and adjusts each week based on your results. ${emailLink("/features/engine", "Year of the Engine", "welcome_2")} gives you eight conditioning programs with personal targets every training day. The AI Coach is built into both.</p>` +
    `<p>Questions? Just reply.</p>` +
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
