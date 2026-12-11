/**
 * Checks on the output a member types after an Engine session: the total (or,
 * for watts, the average). A time trial's output becomes the baseline every
 * later target is set from, so a missing or slipped digit is caught here
 * rather than saved.
 */

/** The message to show for a typed output, or null when it is a number above
 *  zero. `unitLabel` is the unit as the form shows it ("Meters"). */
export function outputProblem(typed: string, unitLabel: string): string | null {
  const text = typed.trim();
  const n = Number(text);
  if (text !== '' && Number.isFinite(n) && n > 0) return null;
  return `Enter your ${unitLabel.toLowerCase()} for this session.`;
}

/** Below half or above double the target, the number is more likely a slip
 *  than a result: it is saved only once the member has confirmed it. */
export const OFF_TARGET_LOW = 0.5;
export const OFF_TARGET_HIGH = 2;

/** The question to put before saving a training day's output, or null when it
 *  is within reach of the target (or there is no target to compare with). */
export function offTargetNote(actualPace: number, targetPace: number | null): string | null {
  if (targetPace == null || !(targetPace > 0) || !(actualPace > 0)) return null;
  const ratio = actualPace / targetPace;
  if (ratio >= OFF_TARGET_LOW && ratio <= OFF_TARGET_HIGH) return null;
  return `That is ${Math.round(ratio * 100)}% of your target. Check the number, then save it if it is right.`;
}

/** A max-effort day has no target, so its output is held against the
 *  time-trial pace instead. Short bursts run well above that pace, so the
 *  upper bound is wider. */
export const OFF_BASELINE_HIGH = 3;

/** The same question for a day with no target, or null when the output is
 *  within reach of the time-trial pace (or there is no baseline). */
export function offBaselineNote(actualPace: number, baselinePace: number | null): string | null {
  if (baselinePace == null || !(baselinePace > 0) || !(actualPace > 0)) return null;
  const ratio = actualPace / baselinePace;
  if (ratio >= OFF_TARGET_LOW && ratio <= OFF_BASELINE_HIGH) return null;
  return `That is ${Math.round(ratio * 100)}% of your time-trial pace. Check the number, then save it if it is right.`;
}

/** The question to put before saving a time trial: the result spelled out, so
 *  a slipped digit shows. `pace` is the rate as the form shows it. */
export function baselineNote(typed: string, unitLabel: string, workTime: string, pace: string): string {
  return `${typed.trim()} ${unitLabel.toLowerCase()} in ${workTime}: ${pace}. Every later target is set from this. Save it as your baseline?`;
}
