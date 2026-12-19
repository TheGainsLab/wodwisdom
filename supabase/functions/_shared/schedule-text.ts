/**
 * What the member put on their calendar, as words: one section of the
 * member's text, written from the member record alone (member-record.ts
 * pullSchedule, the training_schedule rows). Pure: nothing is read here.
 *
 * Founder, 2026-12-10: "the coach should see the calendar". A member may
 * train any day in any order, so the app holds no schedule of its own; the
 * only dates on days are the ones the member set on the Calendar page.
 *
 * Facts only: the date and the day they put on it, from today on.
 */
import type { EngineProgramRows } from "./member-record.ts";
import { weekLabel } from "./program-position-answer.ts";

type Row = Record<string, unknown>;

export const SCHEDULE_TITLE = "WHAT THEY HAVE SCHEDULED (days they put on their own calendar, from today on)";

export function scheduleText(
  rows: Row[],
  days: Array<{ id: string; week_num: number; day_num: number; month_number?: number | null }>,
  /** Their Engine program's days and the day types' names; null when the record was read without the Engine. */
  engine: Pick<EngineProgramRows, "days" | "dayTypes"> | null,
  /** The member's local date today (YYYY-MM-DD). */
  today: string,
): string {
  const dayOf = new Map(days.map((d) => [d.id, d]));
  const typeName = new Map((engine?.dayTypes ?? []).map((t) => [t.id, t.name]));
  const out: string[] = [];
  const upcoming = rows
    .filter((r) => typeof r.scheduled_date === "string" && r.scheduled_date >= today)
    .sort((a, b) => String(a.scheduled_date).localeCompare(String(b.scheduled_date)));
  for (const r of upcoming) {
    const date = String(r.scheduled_date).slice(0, 10);
    // A program day: one of the days of the program they are on.
    const day = typeof r.program_workout_id === "string" ? dayOf.get(r.program_workout_id) : undefined;
    if (day) { out.push(`- ${date}: ${weekLabel(day.month_number ?? 1, day.week_num)} Day ${day.day_num}`); continue; }
    // An Engine day: the calendar holds the catalog day; their program gives
    // its day number (the first day of their program that serves it, which is
    // the day the calendar's Open link goes to).
    const catalog = (r.engine_workouts ?? null) as { day_type?: string | null; day_number?: number | null } | null;
    // Something is on the calendar that cannot be named: said, not skipped (D94).
    const unnamed = `- ${date}: something is scheduled that is not a day of the program they are on, nor a day of their Engine program as it was read`;
    if (typeof r.engine_workout_id !== "string" || !catalog || !engine) { out.push(unnamed); continue; }
    const position = engine.days.find((d) => d.engine_workout_day_number === catalog.day_number)?.program_sequence_order;
    if (position == null) { out.push(unnamed); continue; }
    const type = catalog.day_type ? typeName.get(catalog.day_type) ?? catalog.day_type.replace(/_/g, " ") : "";
    out.push(`- ${date}: Engine Day ${position}${type ? ` (${type})` : ""}`);
  }
  return out.join("\n");
}
