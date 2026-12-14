/**
 * answer-length.ts: how long a coach's answer may be, set in code.
 *
 * The coach's instructions have always asked for short answers (under 80
 * words for a short question). Counted over 7 to 14 December 2026: of 52 short
 * questions asked on an Engine day page, 45 were answered in more than 80
 * words; one member was sent 237 to 341 words five times running. An
 * instruction in the middle of a long prompt was not enough.
 *
 * So the length is decided per question: the classifier that already reads
 * every message labels it, the label sets a word limit that is given to the
 * coach as the LAST thing it reads, and the room it has to write in is cut
 * to match. Limits are the founder's (2026-12-14).
 */
export type AnswerLength = "short" | "explanation" | "in_depth";

/** The most words an answer may have, by kind of question. */
export const ANSWER_WORD_LIMITS: Record<AnswerLength, number> = { short: 100, explanation: 150, in_depth: 300 };

/** Used when the classifier did not answer. */
export const DEFAULT_ANSWER_LENGTH: AnswerLength = "explanation";

export function answerLengthOf(v: unknown): AnswerLength | null {
  return v === "short" || v === "explanation" || v === "in_depth" ? v : null;
}

/** The classifier's third field (chat/index.ts router). */
export const ANSWER_LENGTH_CLASSIFIER_FIELD =
  '3. "length" — how long an answer the message calls for, one of:\n' +
  '   - "short": it can be answered in a few sentences. A pace, a load, a swap, a yes or no, which one, how many, how long, when, where something is in the app, and any quick request such as "How should I pace this?" or "Can you please suggest a warmup for today?".\n' +
  '   - "explanation": it asks why or how something works, a technique, what a kind of training day is, or for a recommendation with its reason.\n' +
  '   - "in_depth": ONLY when the user explicitly asks for depth or detail ("explain in detail", "walk me through all of it", "give me the full breakdown").\n' +
  '   When unsure between two, choose the shorter.\n\n';

/** What the coach is told about this answer's length. Sent last, outside the cached prompt. */
export function answerLengthDirective(length: AnswerLength): string {
  const n = ANSWER_WORD_LIMITS[length];
  return (
    `LENGTH OF THIS ANSWER: at most ${n} words in total. Put the answer itself in the first sentence. ` +
    "This limit overrides any other guidance on length. A card you show or a change you make is not counted. " +
    "If there is more worth saying, stop at the limit and offer it in one short closing line."
  );
}

/**
 * The room the coach has to write in. A hard stop, so it is set well above
 * the word limit: about 2.5 tokens a word covers languages that take more
 * tokens than English, and 300 more leaves room for a card or a note. An
 * answer that keeps to its limit is never cut; one that runs to double is.
 */
export function answerMaxTokens(length: AnswerLength): number {
  return Math.round(ANSWER_WORD_LIMITS[length] * 2.5) + 300;
}
