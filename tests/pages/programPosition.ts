/**
 * The program-position function for a page test, built by the server's own
 * code (the pure part: no database) over the test's tables. A page test that
 * opens the program page, a day or Home gets this from the harness, so what
 * is on the test's screen is what the real function would send for those rows.
 */
import { nextDayOf, positionAnswer, trainedDays, type PositionDay, type PositionLog } from '../../supabase/functions/_shared/program-position-answer.ts';
import type { SavedBlock } from '../../supabase/functions/_shared/day-trained-rule.ts';

type Row = Record<string, unknown>;

export function programPosition(tables: Record<string, Row[]>, userId: string, now: () => Date = () => new Date()) {
  return (sent: unknown) => {
    const body = (sent ?? {}) as { program_id?: string; day_id?: string };
    const t = (name: string) => tables[name] ?? [];
    const mine = t('programs').filter((p) => p.user_id === userId);
    let programId = body.program_id ?? null;
    if (!programId && body.day_id) {
      programId = (t('program_workouts').find((w) => w.id === body.day_id)?.program_id as string | undefined) ?? null;
      if (!programId) return { position: null };
    }
    const program = programId
      ? mine.find((p) => p.id === programId)
      : mine.filter((p) => p.committed !== false && p.archived_at == null).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
    if (!program) return { position: null };
    const days = t('program_workouts').filter((w) => w.program_id === program.id) as unknown as PositionDay[];
    const dayIds = new Set(days.map((d) => d.id));
    const logs = t('workout_logs').filter((l) => l.user_id === userId && dayIds.has(l.source_id as string)) as unknown as PositionLog[];
    const logIds = new Set(logs.map((l) => l.id));
    const savedBlocks: SavedBlock[] = t('workout_log_blocks').filter((b) => logIds.has(b.log_id as string)).map((b) => ({
      log_id: b.log_id as string,
      block_type: (b.block_type as string | null) ?? null,
      score: (b.score as string | null) ?? null,
      sets_logged: (b.workout_log_entries as Array<{ count: number }> | undefined)?.[0]?.count ?? 0,
      rx: (b.rx as boolean | null | undefined) ?? null,
      rpe: (b.rpe as number | null | undefined) ?? null,
    }));
    const at = now();
    const job = program.archived_at ? undefined : t('program_jobs')
      .filter((j) => j.user_id === userId && ['pending', 'processing'].includes(j.status as string) && Date.parse(j.updated_at as string) >= at.getTime() - 30 * 60 * 1000)
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
    const week = Number((job?.fill as { weekNum?: unknown } | null | undefined)?.weekNum);
    const month = Number(job?.month);
    const isV3 = program.program_version === 'v3';
    const next = nextDayOf(days, trainedDays(logs, savedBlocks.filter((b) => logs.some((l) => l.id === b.log_id && (l.status === 'in_progress' || l.status === 'completed'))), { proseCounts: !isV3 }));
    const outline = next && isV3
      ? t('program_blocks_v2').filter((b) => b.program_workout_id === next.id).sort((a, b) => Number(a.sort_order) - Number(b.sort_order)).map((b) => ({
        block_type: b.block_type as string,
        block_scheme: (b.block_scheme as string | null) ?? null,
        movements: t('program_movements_v2').filter((m) => m.block_id === b.id).sort((a, c) => Number(a.sort_order) - Number(c.sort_order)).map((m) => (m.movement as string) ?? '').filter(Boolean),
      }))
      : [];
    return {
      position: JSON.parse(JSON.stringify(positionAnswer({
        program: program as never,
        days,
        logs,
        savedBlocks,
        writtenBlocks: isV3 ? t('program_blocks_v2').filter((b) => dayIds.has(b.program_workout_id as string)) as never : [],
        monthStarts: t('program_month_skeletons').filter((r) => r.program_id === program.id) as never,
        job: job ? { job_id: job.id as string, week: Number.isInteger(week) && week > 0 ? week : null, month: Number.isInteger(month) && month > 0 ? month : null } : null,
        notes: t('coach_notes').filter((n) => n.user_id === userId) as never,
        nextBlocks: () => outline,
        now: at,
      }))),
    };
  };
}
