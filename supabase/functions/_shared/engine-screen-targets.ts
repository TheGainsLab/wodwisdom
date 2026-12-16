/**
 * engine-screen-targets.ts — what the AI Coach is told about today's Engine
 * targets. Import-free.
 *
 * THE RULE: the coach quotes the athlete's SCREEN. Since 2026-12-16 the rows
 * of the day's "Workout Details" are built by the server
 * (engine-day-rows.ts): the day page draws them and the chat is given the
 * same rows as text, from the same function. From 2026-11-26 until then the
 * day page built the rows and sent them with the question.
 *
 * Before that the coach was sent ONE duration-weighted average, told it was
 * "AUTHORITATIVE… the number on the athlete's screen", and told that if the
 * athlete questioned it to explain it "rather than proposing a different
 * number". The average was never on the screen. A member wrote in: "there
 * have been discrepancies between the paces advised in the Workout Details
 * section and the AI advice… which should I follow?"
 */

/** A short stable key for a set of rows, so a cached answer is only reused
 *  for the same screen. */
export function screenTargetsKey(lines: string[]): string {
  let h = 5381;
  for (const ch of lines.join("\n")) h = ((h << 5) + h + ch.codePointAt(0)!) >>> 0;
  return h.toString(36);
}

/** What the Coach does with the day's targets (the targets text holds facts only). */
export const SCREEN_TARGETS_RULES =
  // First, because it overrides everything after it (2026-12-14).
  `NO TIME TRIAL COMES FIRST. Where the day's text says NO TIME TRIAL is recorded on the machine and unit they picked, there is no personal target on this day, whatever rows or percentages are listed. ` +
  `Asked how to pace it: (1) open by saying they have not recorded a time trial yet, or not on that machine, or not in that unit, as the text says; ` +
  `(2) say what a time trial gives them: a personalized target for every session, from one 10-minute effort; where they have one on another machine or in another unit, say why it does not carry over; ` +
  `(3) suggest doing it, naming the day the text gives; (4) then, if they would rather train today, give the feel of the day in the app's own words from the text, as effort only. ` +
  `Encourage the time trial; never refuse to help and never make it a condition. Never give a pace, a number or a percentage as a target, and never point them to a target on their screen: there is none. ` +
  `THE SCREEN IS THE AUTHORITY. Where TODAY'S TARGETS, EXACTLY AS SHOWN ON THE ATHLETE'S SCREEN are given: when you give pacing, give THOSE numbers, part by part, exactly as written. ` +
  `Never blend them into one pace for the session, never round one into another, and never give a number that is not in those lines. ` +
  `A part marked "Max Effort": say it is all-out. A part shown as a percentage or "—": say it has no computed target and do not invent one. ` +
  `If the athlete tells you their screen shows something different from those lines, their screen is right: say so plainly and coach to what they see. ` +
  `You may explain where targets come from (their time-trial baseline scaled to each part's intended intensity, adjusted by recent performance). ` +
  `Do not derive pacing from the raw time-trial baseline. ` +
  `If the athlete quotes a number from their screen, that number is right. ` +
  // Founder, 2026-12-16: no instruction lets the Coach fill a gap.
  `Where the day's text says NO MACHINE IS PICKED: say the targets appear on that page once they pick their machine and unit, and give no pace or number as a target. ` +
  `Where it says TODAY'S TARGETS COULD NOT BE READ: say you cannot read their targets right now and that they are on the page in front of them; give no pace or number as a target. ` +
  `Never work a target out yourself from a time trial, a percentage or past sessions. Never point an athlete to a target that is not there.`;

/** The targets section of the Engine day text: the day's rows, or "" when there are none. */
export function screenTargetsBlock(lines: string[]): string {
  if (lines.length === 0) return "";
  return (
    `\nTODAY'S TARGETS, EXACTLY AS SHOWN ON THE ATHLETE'S SCREEN (the "Workout Details" section of this day, one line per part, in order):\n` +
    lines.map((l) => `  ${l}`).join("\n") +
    `\nParts differ on purpose. A part marked "Max Effort" has no number. A part shown as a percentage or "—" has no computed target on the screen.`
  );
}
