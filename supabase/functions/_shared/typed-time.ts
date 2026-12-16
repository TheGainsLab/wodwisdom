/**
 * typed-time.ts — a length of time as a member types it, in seconds
 * (stage 4b-1). Pure.
 *
 * One reading for every logging page (owner, 2026-12-16): the two pages used
 * to read a bare number differently, seconds on one and minutes on the other.
 *
 *   "12:34"    12 minutes 34 seconds
 *   "1:02:03"  1 hour 2 minutes 3 seconds
 *   "12"       12 minutes
 *   "12.5"     12 and a half minutes
 *
 * Anything else, or nothing, is null: a time that cannot be read is not saved
 * as some other number.
 */
export function typedTimeSeconds(typed: string | null | undefined): number | null {
  const t = (typed ?? "").trim();
  if (!t) return null;
  if (/^\d{1,3}:[0-5]\d$/.test(t)) {
    const [m, s] = t.split(":");
    return parseInt(m, 10) * 60 + parseInt(s, 10);
  }
  if (/^\d{1,2}:[0-5]\d:[0-5]\d$/.test(t)) {
    const [h, m, s] = t.split(":");
    return parseInt(h, 10) * 3600 + parseInt(m, 10) * 60 + parseInt(s, 10);
  }
  if (/^\d+(\.\d+)?$/.test(t)) {
    const seconds = Math.round(parseFloat(t) * 60);
    return seconds > 0 ? seconds : null;
  }
  return null;
}

/** Seconds as M:SS. */
export function clockText(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
