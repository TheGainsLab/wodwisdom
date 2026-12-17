/**
 * The training-calendar function for a page test, built by the server's own
 * code (the pure part: no database) over the test's tables, so what is on the
 * test's screen is what the real function would send for those rows.
 */
import { calendarAnswer } from '../../supabase/functions/_shared/training-calendar-answer.ts';

type Row = Record<string, unknown>;

export function trainingCalendar(tables: Record<string, Row[]>, userId: string) {
  return () => {
    const t = (name: string) => tables[name] ?? [];
    const own = (r: Row) => r.user_id == null || r.user_id === userId;
    const logs = t('workout_logs').filter(own);
    const logIds = new Set(logs.map((l) => l.id));
    const programs = t('programs').filter(own);
    const mine = new Set(programs.map((p) => p.id));
    const archived = new Set(programs.filter((p) => p.archived_at != null).map((p) => p.id));
    const days = t('program_workouts').filter((d) => mine.has(d.program_id) && logs.some((l) => l.source_id === d.id))
      .map((d) => ({ id: d.id as string, program_id: d.program_id as string, archived: archived.has(d.program_id) }));
    const stored = new Set(days.map((d) => d.id));
    const dayProgram = new Map(t('program_workouts').map((d) => [d.id, d.program_id]));
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return JSON.parse(JSON.stringify(calendarAnswer({
      logs: logs as never,
      blocks: t('workout_log_blocks').filter((b) => logIds.has(b.log_id)).map((b) => ({
        ...b, rx: b.rx ?? null, rpe: b.rpe ?? null, score: b.score ?? null, performed_date: b.performed_date ?? null,
        // A fixture may give the count the database would (workout_log_entries(count)).
      sets_logged: (b.workout_log_entries as Array<{ count: number }> | undefined)?.[0]?.count ?? t('workout_log_entries').filter((e) => e.block_id === b.id && e.completed !== false).length,
      })) as never,
      days,
      written: t('program_blocks_v2').filter((w) => stored.has(w.program_workout_id as string)) as never,
      archivedProgramIds: [...archived] as string[],
      engineDates: t('engine_workout_sessions').filter((e) => own(e) && e.completed !== false).map((e) => e.date as string),
      activityDates: t('athlete_activities').filter(own).map((a) => a.date as string),
      schedule: t('training_schedule').filter(own).map((s) => ({
        id: s.id as string, scheduled_date: s.scheduled_date as string,
        archived: s.program_workout_id ? archived.has(dayProgram.get(s.program_workout_id)) : null,
      })),
      today: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    })));
  };
}
