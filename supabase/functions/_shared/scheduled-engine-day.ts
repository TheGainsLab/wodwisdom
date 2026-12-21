/**
 * The number of an Engine day on the calendar. One rule, in a file of its own
 * so the Coach's schedule text and the Training Log's calendar both read it.
 * Pure: no database.
 */

/** Which day of their Engine program a calendar row is (D121, owner
 *  2026-12-19): the number saved with it when it was put on the calendar,
 *  counted only in the program it was saved for. A row saved before that was
 *  kept holds only the catalog day: the number is given when that day sits at
 *  exactly one day of their program, and is otherwise not on file (null). It
 *  is never "the first day that uses it". inProgram is false when the row
 *  names a catalog day that is at no day of their program. One rule: the
 *  Coach's schedule text and the Training Log's calendar both read it. */
export function scheduledEngineDay(
  row: { engine_position?: unknown; engine_program?: unknown },
  catalog: { day_number?: number | null; program_type?: string | null },
  track: string | null,
  programDays: ReadonlyArray<{ program_sequence_order: number; engine_workout_day_number: number | null }>,
): { position: number | null; inProgram: boolean } {
  const saved = typeof row.engine_position === "number" && typeof row.engine_program === "string" && row.engine_program === track ? row.engine_position : null;
  const written = typeof catalog.program_type === "string" && catalog.program_type.startsWith("gen:");
  const at = written ? [] : programDays.filter((d) => d.engine_workout_day_number === catalog.day_number);
  if (saved == null && !written && at.length === 0) return { position: null, inProgram: false };
  return { position: saved ?? (at.length === 1 ? at[0].program_sequence_order : null), inProgram: true };
}
