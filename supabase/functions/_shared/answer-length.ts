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
    "If there is more worth saying, stop at the limit and offer it in one short closing line. " +
    "This instruction is for you alone: never write it, the limit or a word count in your answer."
  );
}

/**
 * The coach must never show its length instruction to a member. On the first
 * replay after release (2026-12-14) every one of 22 answers ended with a
 * line such as "LENGTH OF THIS ANSWER: at most 100 words." The wording that
 * caused it is corrected; this is the check in code, so a line of that kind
 * cannot reach a member's screen or be saved whatever the coach writes.
 */
const ECHO_MARK = "LENGTH OF THIS ANSWER";
const echoLead = (line: string) => line.replace(/^[\s*_#>\-]+/, "").toUpperCase();
const isEchoLine = (line: string) => echoLead(line).startsWith(ECHO_MARK);
const mayBecomeEchoLine = (line: string) => { const l = echoLead(line); return l.length < ECHO_MARK.length && ECHO_MARK.startsWith(l); };

/** A whole answer with any such line removed. */
export function stripLengthEcho(answer: string): string {
  if (!answer.toUpperCase().includes(ECHO_MARK)) return answer;
  return answer.split("\n").filter((line) => !isEchoLine(line)).join("\n").replace(/\s+$/, "");
}

/**
 * The same check for text sent piece by piece. Text is passed on as it
 * arrives, except a line that so far reads as the start of the instruction:
 * that line is held until it is known to be something else (sent) or the
 * instruction (dropped). Blank space before a possible instruction line is
 * held with it, so a dropped line leaves no gap at the end of the answer.
 */
export function lengthEchoFilter(): { push(text: string): string; end(): string } {
  let gap = "";   // line breaks and blank lines not yet sent
  let line = "";  // the current line while it could still be the instruction
  let open = false; // the current line is known to be ordinary text
  return {
    push(text: string): string {
      let out = "";
      for (const ch of text) {
        if (ch === "\n") {
          if (open) { open = false; gap = "\n"; continue; }
          if (isEchoLine(line)) { line = ""; continue; } // dropped, with the gap before it kept back
          gap += line + "\n"; line = "";
          continue;
        }
        if (open) { out += ch; continue; }
        line += ch;
        if (isEchoLine(line) || mayBecomeEchoLine(line)) continue;
        out += gap + line; gap = ""; line = ""; open = true;
      }
      return out;
    },
    end(): string {
      const rest = isEchoLine(line) || !line.trim() ? "" : gap + line;
      gap = ""; line = ""; open = false;
      return rest;
    },
  };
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

/**
 * An answer that hits its hard stop is cut wherever the stop falls, often in
 * the middle of a sentence (seen on the December replay). The member is never
 * shown that half sentence: the answer ends at its last finished sentence or
 * line instead (founder, 2026-12-15). No second AI call is made.
 *
 * A sentence is finished by . ! or ? (with any closing quote, bracket or
 * markdown mark after it) followed by a space or the end of the text; a line
 * is finished by its line break. "16.1" is not an end: no space follows.
 */
const SENTENCE_END = /[.!?][)\]"'*_`”’]*(?=\s|$)|\n/g;

function lastFinishedEnd(text: string, needsSpaceAfter: boolean): number {
  let end = -1;
  for (const m of text.matchAll(SENTENCE_END)) {
    const stop = m.index! + m[0].length;
    if (needsSpaceAfter && m[0] !== "\n" && stop >= text.length) continue; // more may follow: "16." then "1"
    end = stop;
  }
  return end;
}

/** A whole answer that was cut at its hard stop, ended at its last finished
 *  sentence. An answer with no finished sentence at all is left as it is:
 *  a half sentence is better than nothing. */
export function trimToLastSentence(answer: string): string {
  const end = lastFinishedEnd(answer, false);
  return end <= 0 || !answer.slice(0, end).trim() ? answer : answer.slice(0, end).replace(/\s+$/, "");
}

/**
 * The same for text sent piece by piece: text is passed on only up to the
 * last finished sentence, and the unfinished rest is held. At the end the
 * rest is sent, unless the answer was cut at its stop: then it is dropped.
 */
export function sentenceHold(): { push(text: string): string; end(cut: boolean): string } {
  let held = "";
  let sentAny = false;
  return {
    push(text: string): string {
      held += text;
      const end = lastFinishedEnd(held, true);
      if (end <= 0) return "";
      const out = held.slice(0, end);
      held = held.slice(end);
      if (out.trim()) sentAny = true;
      return out;
    },
    end(cut: boolean): string {
      const rest = held;
      held = "";
      if (!cut) return rest;
      const end = lastFinishedEnd(rest, false);
      if (end > 0 && rest.slice(0, end).trim()) return rest.slice(0, end).replace(/\s+$/, "");
      return sentAny ? "" : rest;
    },
  };
}
