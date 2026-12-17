/**
 * The day-log function for a page test, built by the server's own code (the
 * pure part: no database) over the test's tables. A page test that opens a
 * day gets this from the harness, so what is on the test's screen is what the
 * real function would send for those rows.
 */
import { dayLogState, type DayLogBlockInput } from '../../supabase/functions/_shared/day-log-answer.ts';
import { roundSizeOf } from '../../supabase/functions/_shared/capped-progress.ts';
import { entriesFromTaps, type SentMovement } from '../../supabase/functions/_shared/log-form.ts';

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
  const blockIds = new Set(t('program_blocks_v2').filter((b) => b.program_workout_id === dayId).map((b) => b.id));
  const movements = t('program_movements_v2').filter((m) => blockIds.has(m.block_id))
    .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0)) as never;
  const rounds_and_reps = t('program_blocks_v2').filter((b) => b.program_workout_id === dayId && b.block_type === 'metcon')
    .filter((b) => roundSizeOf(t('program_movements_v2').filter((m) => m.block_id === b.id) as never) != null).map((b) => b.sort_order as number);
  return JSON.parse(JSON.stringify({ log_id: (log?.id as string | undefined) ?? null, units, rounds_and_reps, ...dayLogState({ written, movements, rows, units }) }));
}

export function dayLog(tables: Record<string, Row[]>, userId: string) {
  return (sent: unknown) => {
    const dayId = (sent as { day_id?: string } | null)?.day_id;
    return dayId ? dayLogOf(tables, userId, dayId) : { error: 'Missing day_id' };
  };
}

/** The sets the save would store for what a page sent, built by the server's
 *  own code from the written block at that place. */
export function setsOf(tables: Record<string, Row[]>, dayId: string, sent: { sort_order: number; movements: SentMovement[]; claim?: string | null; rpe?: number | null }) {
  const t = (name: string) => tables[name] ?? [];
  const w = t('program_blocks_v2').find((b) => b.program_workout_id === dayId && b.sort_order === sent.sort_order);
  if (!w) return [];
  const movements = t('program_movements_v2').filter((m) => m.block_id === w.id)
    .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0));
  return entriesFromTaps({
    block: { id: w.id as string, sort_order: sent.sort_order, block_type: w.block_type as string, scheme_format: (w.scheme_format ?? null) as never, movements: movements as never },
    sent: sent.movements, claim: sent.claim ?? null, rpe: sent.rpe ?? null, units: 'lbs',
  });
}
