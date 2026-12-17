/**
 * The training-overview function for a page test, built by the server's own
 * code (the pure part: no database) over the test's tables.
 */
import { last7StrengthBlockIds, overviewAnswer, poolAnswer } from '../../supabase/functions/_shared/training-overview-answer.ts';

type Row = Record<string, unknown>;

export function trainingOverview(tables: Record<string, Row[]>, userId: string) {
  return (sent: unknown) => {
    const want = (sent as { want?: string } | null)?.want;
    const t = (name: string) => tables[name] ?? [];
    const own = (r: Row) => r.user_id == null || r.user_id === userId;
    const logs = t('workout_logs').filter(own) as never[];
    const logIds = new Set((logs as Row[]).map((l) => l.id));
    const blocks = t('workout_log_blocks').filter((b) => logIds.has(b.log_id)).map((b) => ({
      ...b, rx: b.rx ?? null, rpe: b.rpe ?? null, score: b.score ?? null, performed_date: b.performed_date ?? null,
      // A fixture may give the count the database would (workout_log_entries(count)).
      sets_logged: (b.workout_log_entries as Array<{ count: number }> | undefined)?.[0]?.count ?? t('workout_log_entries').filter((e) => e.block_id === b.id && e.completed !== false).length,
    })) as never[];
    const programs = t('programs').filter(own).map((p) => ({ id: p.id as string, name: (p.name ?? null) as string | null, created_at: String(p.created_at ?? ''), archived_at: p.archived_at ?? null }));
    const mine = new Set(programs.map((p) => p.id));
    const days = t('program_workouts').filter((d) => mine.has(d.program_id as string));
    const engine = t('engine_workout_sessions').filter((e) => own(e) && e.completed !== false);
    if (want === 'pool') {
      const live = programs.filter((p) => p.archived_at == null);
      const liveIds = new Set(live.map((p) => p.id));
      const liveDays = days.filter((d) => liveIds.has(d.program_id as string));
      const dayIds = new Set(liveDays.map((d) => d.id));
      const schedule = t('training_schedule').filter(own);
      return JSON.parse(JSON.stringify(poolAnswer({
        programs: live, days: liveDays as never, logs, blocks,
        written: t('program_blocks_v2').filter((b) => dayIds.has(b.program_workout_id)).map((b) => ({
          ...b, block_label: b.block_label ?? null, block_scheme: b.block_scheme ?? null,
          movements: t('program_movements_v2').filter((m) => m.block_id === b.id).map((m) => ({ movement: m.movement, sort_order: m.sort_order })),
        })) as never,
        scheduledDayIds: schedule.map((s) => s.program_workout_id).filter(Boolean) as string[],
        scheduledEngineIds: schedule.map((s) => s.engine_workout_id).filter(Boolean) as string[],
        engineDayNumbers: engine.map((e) => (e.program_day_number ?? null) as number | null),
      })));
    }
    if (want !== 'overview') return { error: 'Missing want' };
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const strength = new Set(last7StrengthBlockIds(logs, blocks, today));
    return JSON.parse(JSON.stringify(overviewAnswer({
      logs, blocks, engineDates: engine.map((e) => e.date as string), programs, days: days as never,
      weights: t('workout_log_entries').filter((e) => strength.has(e.block_id as string) && e.completed !== false) as never,
      today,
    })));
  };
}
