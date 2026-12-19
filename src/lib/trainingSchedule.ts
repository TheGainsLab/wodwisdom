// The calendar's saves. Programs and Engine are dateless sequences; the
// calendar puts a DAY the member plans to do on a date. The server saves it
// (schedule-save) and owns the rules and the words for a refusal: one program
// day and one Engine session per date, and an Engine day on the calendar once.
import { askServer } from './serverSave';

export interface ScheduleResult {
  id?: string;
  scheduled_date?: string;
  /** The server's words when the save was refused (absent on success). */
  error?: string;
}

async function save(body: Record<string, unknown>): Promise<ScheduleResult> {
  try {
    const said = await askServer('schedule-save', body, 'Your calendar could not be changed. Try again.');
    return { id: said.id as string | undefined, scheduled_date: said.scheduled_date as string | undefined };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

/** Put a program day on a date. */
export function scheduleProgramDay(programWorkoutId: string, date: string): Promise<ScheduleResult> {
  return save({ action: 'add_program_day', workout_id: programWorkoutId, date });
}

/** Put an Engine day on a date. An Engine day goes on the calendar once; to
 *  move it, use rescheduleRow. */
export function scheduleEngineDay(engineWorkoutId: string, date: string, position?: number | null): Promise<ScheduleResult> {
  // `position`: which day of their Engine program this is, as the list that
  // offered it holds it. The server checks it and saves it with the day.
  return save({ action: 'add_engine_day', engine_workout_id: engineWorkoutId, date, ...(position != null ? { position } : {}) });
}

/** Move a calendar row to a new date. */
export function rescheduleRow(rowId: string, date: string, source: 'program' | 'engine'): Promise<ScheduleResult> {
  return save({ action: 'move', id: rowId, date, source });
}

/** Take a row off the calendar. */
export async function unschedule(rowId: string): Promise<{ error?: string }> {
  const r = await save({ action: 'remove', id: rowId });
  return r.error ? { error: r.error } : {};
}
