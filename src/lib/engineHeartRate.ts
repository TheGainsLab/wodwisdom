/** The heart rate range the Engine day log accepts, in beats per minute. */
export const HEART_RATE_MIN = 30;
export const HEART_RATE_MAX = 230;
export const HEART_RATE_MESSAGE = `Heart rate must be between ${HEART_RATE_MIN} and ${HEART_RATE_MAX}.`;

/** The message to show for a typed heart rate, or null when it can be saved.
 *  An empty field is fine: heart rate is optional. */
export function heartRateProblem(typed: string): string | null {
  const text = typed.trim();
  if (text === '') return null;
  const n = Number(text);
  return Number.isInteger(n) && n >= HEART_RATE_MIN && n <= HEART_RATE_MAX ? null : HEART_RATE_MESSAGE;
}
