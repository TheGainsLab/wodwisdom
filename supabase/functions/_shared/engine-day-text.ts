/**
 * An Engine day's session, in words, for a coach to read: the same segment
 * timeline the day page plays (engine-block-resolve.ts resolveSegments),
 * written compactly. Pure.
 *
 *   "10 x (1:30 Work @ 85–105%, 1:30 Rest); 15:00 of work"
 */
import { type CatalogEngineDay, type ResolvedSegment, resolveSegments, sessionSeconds } from "./engine-block-resolve.ts";
import { type StructuredDay, structureLine } from "./engine-structure.ts";

/** The structure in the day screen's own words first (one wording for the
 *  member and the Coach, D47), then every segment with its length and
 *  intensity, which the screen's line does not carry. */
const withScreenLine = (day: CatalogEngineDay, segments: string) => {
  const shown = structureLine(day as unknown as StructuredDay);
  return shown ? `${shown} (segment by segment: ${segments})` : segments;
};

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, "0")}`;
/** "70–70%" is one number written as a range: say "70%". */
const intensity = (v: string) => v.replace(/^(\d+)–\1%$/, "$1%");
const token = (s: ResolvedSegment, withIntensity: boolean) => `${clock(s.duration_seconds)} ${s.label}${withIntensity && s.intensity ? ` @ ${intensity(s.intensity)}` : ""}`;

/** One block's segments: "n x (a, b)" when they repeat, else listed. */
function blockText(segs: ResolvedSegment[], withIntensity: boolean, whole = false): string {
  const t = segs.map((x) => token(x, withIntensity));
  if (t.length === 1) return t[0];
  for (let p = 1; p <= 4 && p < t.length; p++) {
    // The last round of a block has no rest after it, so the final repeat may stop short.
    if (t.every((x, i) => x === t[i % p])) {
      // Rounds are counted exactly (D94). The one thing a last round may
      // lack and still count is the rest after it: there is nothing to rest
      // for. Anything else that stops short is written out after the whole rounds.
      const full = Math.floor(t.length / p);
      const rest = t.slice(full * p);
      const onlyRestMissing = rest.length > 0 && segs.slice(rest.length, p).every((x) => x.type === "rest");
      if (onlyRestMissing && full + 1 >= 2) return `${full + 1} x (${t.slice(0, p).join(", ")})`;
      if (full >= 2) return `${full} x (${t.slice(0, p).join(", ")})${rest.length ? `, then ${rest.join(", ")}` : ""}`;
    }
  }
  return whole || t.length <= 10 ? t.join(", ") : `${t.slice(0, 8).join(", ")}, and ${t.length - 8} more segments`;
}

/** The day's blocks in order, each written out, with the rest between blocks. */
function dayParts(segs: ResolvedSegment[], withIntensity: boolean, whole = false): string[] {
  const parts: string[] = [];
  let current: ResolvedSegment[] = [];
  for (const s of segs) {
    if (s.type === "block-rest") {
      if (current.length) parts.push(blockText(current, withIntensity, whole));
      parts.push(`${clock(s.duration_seconds)} rest between blocks`);
      current = [];
    } else if (current.length && s.block_index !== current[0].block_index) {
      parts.push(blockText(current, withIntensity, whole));
      current = [s];
    } else current.push(s);
  }
  if (current.length) parts.push(blockText(current, withIntensity, whole));
  return parts;
}

const workSeconds = (segs: ResolvedSegment[]) => segs.filter((s) => s.type === "work").reduce((sum, s) => sum + s.duration_seconds, 0);

/** The whole day. "" when the day has no playable segments. */
export function describeEngineDay(day: CatalogEngineDay): string {
  const segs = resolveSegments(day);
  if (segs.length === 0) return "";
  return `${withScreenLine(day, dayParts(segs, true).join("; then "))}; ${clock(workSeconds(segs))} of work`;
}

/** How long the day's work is, rest left out: "16:00 of work". Added up from
 *  the stored workout's own segments. "" when the day has no playable segments. */
export function describeEngineDayWork(day: CatalogEngineDay): string {
  const segs = resolveSegments(day);
  return segs.length === 0 ? "" : `${clock(workSeconds(segs))} of work`;
}

/** The day's work and rest only, as it was given: "10 x (1:30 Work, 1:30 Rest)".
 *  Every segment is written, however many. For a logged session's line,
 *  which carries its own target and result. `intensity` adds the intensity
 *  the day asked for: "10 x (1:30 Work @ 85–105%, 1:30 Rest)". */
export function describeEngineDayPattern(day: CatalogEngineDay, opts: { intensity?: boolean } = {}): string {
  const segments = dayParts(resolveSegments(day), opts.intensity === true, true).join("; then ");
  return segments ? withScreenLine(day, segments) : "";
}

/** A length in words: "28 minutes", "23 minutes 30 seconds". */
export function sessionLengthText(seconds: number): string {
  const whole = Math.round(seconds);
  const m = Math.floor(whole / 60), s = whole % 60;
  const mins = `${m} minute${m === 1 ? "" : "s"}`;
  return s === 0 ? mins : m === 0 ? `${s} seconds` : `${mins} ${s} seconds`;
}

/** How long the whole day runs, work plus every rest, in seconds: the sum of
 *  the segments the timer plays. 0 when the day has no playable segments.
 *  A warm-up is not part of a session and is not counted. */
export function engineDaySeconds(day: CatalogEngineDay): number {
  return sessionSeconds(resolveSegments(day));
}

/** "28 minutes in total (work plus rest)". "" when the day has no playable segments. */
export function describeEngineDayLength(day: CatalogEngineDay): string {
  const seconds = engineDaySeconds(day);
  return seconds > 0 ? `${sessionLengthText(seconds)} in total (work plus rest)` : "";
}
