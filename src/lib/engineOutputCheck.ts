/**
 * The check on what a member types as their output after an Engine session:
 * that it is a number above zero. Whether the number looks like a slip
 * against the day's target is the server's question (engine-session-save).
 */

/** The message to show for a typed output, or null when it is a number above
 *  zero. `unitLabel` is the unit as the form shows it ("Meters"). */
export function outputProblem(typed: string, unitLabel: string): string | null {
  const text = typed.trim();
  const n = Number(text);
  if (text !== '' && Number.isFinite(n) && n > 0) return null;
  return `Enter your ${unitLabel.toLowerCase()} for this session.`;
}
