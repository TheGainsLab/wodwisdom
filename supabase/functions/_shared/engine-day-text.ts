/**
 * An Engine day's session, in words, for a coach to read: the same segment
 * timeline the day page plays (engine-block-resolve.ts resolveSegments),
 * written compactly. Pure.
 *
 *   "10 x (1:30 Work @ 85–105%, 1:30 Rest); 15:00 of work"
 */
import { type CatalogEngineDay, type ResolvedSegment, resolveSegments } from "./engine-block-resolve.ts";

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, "0")}`;
/** "70–70%" is one number written as a range: say "70%". */
const intensity = (v: string) => v.replace(/^(\d+)–\1%$/, "$1%");
const token = (s: ResolvedSegment) => `${clock(s.duration_seconds)} ${s.label}${s.intensity ? ` @ ${intensity(s.intensity)}` : ""}`;

/** One block's segments: "n x (a, b)" when they repeat, else listed. */
function blockText(segs: ResolvedSegment[]): string {
  const t = segs.map(token);
  if (t.length === 1) return t[0];
  for (let p = 1; p <= 4 && p < t.length; p++) {
    // The last round of a block has no rest after it, so the final repeat may stop short.
    if (t.every((x, i) => x === t[i % p])) {
      const n = Math.ceil(t.length / p);
      if (n >= 2) return `${n} x (${t.slice(0, p).join(", ")})`;
    }
  }
  return t.length <= 10 ? t.join(", ") : `${t.slice(0, 8).join(", ")}, and ${t.length - 8} more segments`;
}

/** The whole day. "" when the day has no playable segments. */
export function describeEngineDay(day: CatalogEngineDay): string {
  const segs = resolveSegments(day);
  if (segs.length === 0) return "";
  const parts: string[] = [];
  let current: ResolvedSegment[] = [];
  for (const s of segs) {
    if (s.type === "block-rest") {
      if (current.length) parts.push(blockText(current));
      parts.push(`${clock(s.duration_seconds)} rest between blocks`);
      current = [];
    } else if (current.length && s.block_index !== current[0].block_index) {
      parts.push(blockText(current));
      current = [s];
    } else current.push(s);
  }
  if (current.length) parts.push(blockText(current));
  const work = segs.filter((s) => s.type === "work").reduce((sum, s) => sum + s.duration_seconds, 0);
  return `${parts.join("; then ")}; ${clock(work)} of work`;
}
