/**
 * The member's next program day: the first written day, in program order,
 * with no training logged (founder, 2026-12-11). A day counts as trained by
 * the day-trained rule (founder, 2026-12-13): work was logged on it, a set or
 * a metcon result, finished or not. So a part-logged day is behind them, and
 * a day marked finished with nothing logged is still next. A finished v1
 * prose log, which has no blocks to read, counts.
 *
 * Home and the program page both read this, so they cannot disagree.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { type SavedBlock, TRAINED_LOG_STATUSES, trainedDayLogs } from '../../supabase/functions/_shared/day-trained-rule.ts';

export interface DayRef { id: string; month_number?: number | null; week_num: number; day_num: number; status?: string | null }

const order = (d: DayRef) => ((d.month_number ?? 1) * 100 + d.week_num) * 100 + d.day_num;

/** The first written day with nothing logged, or null when every written day has training on it. */
export function nextProgramDay<T extends DayRef>(days: readonly T[], trained: ReadonlySet<string>): T | null {
  const open = days.filter((d) => d.status !== 'outline' && !trained.has(d.id));
  if (open.length === 0) return null;
  return open.reduce((a, b) => (order(b) < order(a) ? b : a));
}

/**
 * The days with training logged, by the day-trained rule: a log in progress
 * or finished with a block in which work was done. With proseCounts (older,
 * non-v3 programs) a finished log with no saved blocks counts too: it is a
 * prose log, with no sets to read. savedBlocks are every saved block of the
 * logs, with their logged-set counts.
 */
export function trainedDayIds(
  logs: ReadonlyArray<{ id: string; source_id: string | null; status: string }>,
  savedBlocks: readonly SavedBlock[],
  opts: { proseCounts: boolean },
): Set<string> {
  const dayLogs = logs
    .filter((l) => !!l.source_id)
    .map((l) => ({ id: l.id, source_id: l.source_id as string, workout_date: null, status: l.status }));
  const out = new Set(trainedDayLogs(dayLogs, [...savedBlocks]).keys());
  if (opts.proseCounts) {
    const withBlocks = new Set(savedBlocks.map((b) => b.log_id));
    for (const l of logs) {
      if (l.source_id && l.status === 'completed' && !withBlocks.has(l.id)) out.add(l.source_id);
    }
  }
  return out;
}

/** The read for trainedDayIds: each saved block of these logs, with its count
 *  of logged sets (a set marked not done is left out). */
export const SAVED_BLOCK_SELECT = 'log_id, block_type, score, workout_log_entries(count)';
export type SavedBlockRow = { log_id: string; block_type: string | null; score: string | null; workout_log_entries?: Array<{ count: number }> | null };
export const toSavedBlock = (b: SavedBlockRow): SavedBlock => ({
  log_id: b.log_id, block_type: b.block_type, score: b.score, sets_logged: b.workout_log_entries?.[0]?.count ?? 0,
});
export { TRAINED_LOG_STATUSES };

/** "Week 2 · Day 1", with the month in front when the program has more than one. */
export function dayName(d: DayRef, months: number): string {
  return `${months > 1 ? `Month ${d.month_number ?? 1} · ` : ''}Week ${d.week_num} · Day ${d.day_num}`;
}

export interface NextUp {
  programId: string;
  /** Days open on their own page (the current format); older programs open on the program page. */
  opensDayPage: boolean;
  /** Null when every written day has training logged. */
  day: DayRef | null;
  name: string | null;
  /** One line on what the day holds: "Snatch · 21-15-9 for time (8-min cap)". */
  summary: string | null;
}

const chunks = <T,>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

/** What Home shows a member with a program. Null when they have none, or it could not be read. */
export async function loadNextUp(supabase: SupabaseClient, userId: string): Promise<NextUp | null> {
  const { data: programs } = await supabase.from('programs')
    .select('id, program_version, generated_months, created_at')
    .eq('user_id', userId).neq('committed', false).is('archived_at', null)
    .order('created_at', { ascending: false }).limit(1);
  const program = (programs as Array<{ id: string; program_version?: string | null; generated_months?: number | null }> | null)?.[0];
  if (!program) return null;
  const { data: dayRows } = await supabase.from('program_workouts')
    .select('id, month_number, week_num, day_num, status').eq('program_id', program.id);
  const days = (dayRows as DayRef[] | null) ?? [];
  const written = days.filter((d) => d.status !== 'outline');
  const logs: Array<{ id: string; source_id: string | null; status: string }> = [];
  for (const ids of chunks(written.map((d) => d.id), 60)) {
    const { data } = await supabase.from('workout_logs').select('id, source_id, status').eq('user_id', userId).in('source_id', ids);
    logs.push(...((data as typeof logs | null) ?? []));
  }
  const saved: SavedBlock[] = [];
  const statuses = TRAINED_LOG_STATUSES as readonly string[];
  const readLogs = logs.filter((l) => statuses.includes(l.status)).map((l) => l.id);
  for (const ids of chunks(readLogs, 60)) {
    const { data } = await supabase.from('workout_log_blocks')
      .select(SAVED_BLOCK_SELECT)
      .or('completed.is.null,completed.eq.true', { referencedTable: 'workout_log_entries' })
      .in('log_id', ids);
    saved.push(...((data as SavedBlockRow[] | null) ?? []).map(toSavedBlock));
  }
  const opensDayPage = program.program_version === 'v3';
  const day = nextProgramDay(days, trainedDayIds(logs, saved, { proseCounts: !opensDayPage }));
  if (!day) return { programId: program.id, opensDayPage, day: null, name: null, summary: null };

  let summary: string | null = null;
  if (opensDayPage) {
    const { data: blockRows } = await supabase.from('program_blocks_v2')
      .select('id, block_type, block_scheme, sort_order').eq('program_workout_id', day.id).order('sort_order');
    const blocks = (blockRows as Array<{ id: string; block_type: string; block_scheme: string | null }> | null) ?? [];
    const strength = blocks.find((b) => b.block_type === 'strength');
    const metcon = blocks.find((b) => b.block_type === 'metcon');
    let lifts: string[] = [];
    if (strength) {
      const { data: movs } = await supabase.from('program_movements_v2').select('movement, sort_order').eq('block_id', strength.id).order('sort_order');
      lifts = [...new Set(((movs as Array<{ movement: string }> | null) ?? []).map((m) => m.movement).filter(Boolean))];
    }
    summary = [lifts.join(' + '), metcon?.block_scheme ?? ''].filter((t) => t.trim() !== '').join(' · ') || null;
  }
  return { programId: program.id, opensDayPage, day, name: dayName(day, program.generated_months ?? 1), summary };
}
