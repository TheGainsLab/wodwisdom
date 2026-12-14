/**
 * engine-screen-targets.ts — what the AI Coach is told about today's Engine
 * targets. Import-free.
 *
 * THE RULE (2026-11-26): the coach quotes the athlete's SCREEN. The Engine day
 * page sends the rows of its "Workout Details" section, built by the same
 * function that draws them (src/lib/engineBreakdown.ts), and the coach is told
 * those rows are the authority.
 *
 * Before this the coach was sent ONE duration-weighted average, told it was
 * "AUTHORITATIVE… the number on the athlete's screen", and told that if the
 * athlete questioned it to explain it "rather than proposing a different
 * number". The average was never on the screen. A member wrote in: "there
 * have been discrepancies between the paces advised in the Workout Details
 * section and the AI advice… which should I follow?"
 */

const MAX_LINES = 80;
const MAX_LINE = 160;

/** The rows the page sent, made safe to place in a prompt: strings only,
 *  control characters removed, bounded in number and length. */
export function cleanScreenTargets(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const out: string[] = [];
  for (const raw of input) {
    if (typeof raw !== "string") continue;
    // deno-lint-ignore no-control-regex
    const line = raw.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_LINE);
    if (line) out.push(line);
    if (out.length >= MAX_LINES) break;
  }
  return out;
}

/** A short stable key for a set of rows, so a cached answer is only reused
 *  for the same screen. */
export function screenTargetsKey(lines: string[]): string {
  let h = 5381;
  for (const ch of lines.join("\n")) h = ((h << 5) + h + ch.codePointAt(0)!) >>> 0;
  return h.toString(36);
}

/**
 * The targets section of the Engine day dossier. Returns "" when the page sent
 * neither rows nor an average (the caller then says no target is available).
 */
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
  `Where only TODAY'S AVERAGE TARGET is given: tell the athlete to pace each part by the target shown beside it on their screen, and use the average only to describe the session's overall level. ` +
  `Never present it as the pace for a specific interval. If the athlete quotes a number from their screen, that number is right. ` +
  `Where no computed target pace is available: if asked about pacing, reason from the machine's time-trial baseline scaled DOWN to today's intended intensity (never prescribe baseline pace for sub-maximal work), and tell the athlete the app shows their exact personalized target on the training day screen. Where there is no time trial on the machine and unit, the rule at the top applies instead. Never point an athlete to a target that is not there.`;

export function screenTargetsBlock(lines: string[], averagePace: number | null, units: string | null): string {
  if (lines.length > 0) {
    return (
      `\nTODAY'S TARGETS, EXACTLY AS SHOWN ON THE ATHLETE'S SCREEN (the "Workout Details" section of this day, one line per part, in order):\n` +
      lines.map((l) => `  ${l}`).join("\n") +
      `\nParts differ on purpose. A part marked "Max Effort" has no number. A part shown as a percentage or "—" has no computed target on the screen.`
    );
  }
  if (averagePace != null) {
    const unit = units ? ` ${units}/min` : " per minute";
    return (
      `\nTODAY'S AVERAGE TARGET: ${Number(averagePace.toFixed(2))}${unit}, averaged across all of today's work. ` +
      `This is NOT a number on the athlete's screen. Their screen ("Workout Details" on this day) shows a target for each part of the session, and parts can differ from this average.`
    );
  }
  return "";
}
