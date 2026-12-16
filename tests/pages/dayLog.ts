/**
 * The day-log function for a page test, built by the server's own code (the
 * pure part: no database) over the test's tables. A page test that opens a
 * day gets this from the harness, so what is on the test's screen is what the
 * real function would send for those rows.
 */
import { dayLogState, type DayLogBlockInput } from '../../supabase/functions/_shared/day-log-answer.ts';
import { roundSizeOf } from '../../supabase/functions/_shared/capped-progress.ts';

type Row = Record<string, unknown>;

export function dayLogOf(tables: Record<string, Row[]>, userId: string, dayId: string) {
  const t = (name: string) => tables[name] ?? [];
  const written = t('program_blocks_v2').filter((b) => b.program_workout_id === dayId) as never;
  const log = t('workout_logs')
    .filter((l) => l.source_id === dayId && (l.user_id == null || l.user_id === userId) && ['in_progress', 'completed'].includes((l.status as string) ?? 'completed'))
    .sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')))[0];
  const units = t('athlete_profiles').find((p) => p.user_id === userId)?.units === 'kg' ? 'kg' as const : 'lbs' as const;
  const rows: DayLogBlockInput[] = log
    ? t('workout_log_blocks').filter((b) => b.log_id === log.id).map((b) => ({
      ...(b as unknown as DayLogBlockInput),
      entries: t('workout_log_entries').filter((e) => e.block_id === b.id) as never,
    }))
    : [];
  const rounds_and_reps = t('program_blocks_v2').filter((b) => b.program_workout_id === dayId && b.block_type === 'metcon')
    .filter((b) => roundSizeOf(t('program_movements_v2').filter((m) => m.block_id === b.id) as never) != null).map((b) => b.sort_order as number);
  return JSON.parse(JSON.stringify({ log_id: (log?.id as string | undefined) ?? null, units, rounds_and_reps, ...dayLogState({ written, rows, units }) }));
}

export function dayLog(tables: Record<string, Row[]>, userId: string) {
  return (sent: unknown) => {
    const dayId = (sent as { day_id?: string } | null)?.day_id;
    return dayId ? dayLogOf(tables, userId, dayId) : { error: 'Missing day_id' };
  };
}
