/**
 * The member's next program day: the first written day, in program order,
 * with no training logged (founder, 2026-12-11). A day counts as trained once
 * anything is logged on it — a finished log, or an open one with a block
 * saved — so a part-logged day is behind them, not next.
 *
 * Home and the program page both read this, so they cannot disagree.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export interface DayRef { id: string; month_number?: number | null; week_num: number; day_num: number; status?: string | null }

const order = (d: DayRef) => ((d.month_number ?? 1) * 100 + d.week_num) * 100 + d.day_num;

/** The first written day with nothing logged, or null when every written day has training on it. */
export function nextProgramDay<T extends DayRef>(days: readonly T[], trained: ReadonlySet<string>): T | null {
  const open = days.filter((d) => d.status !== 'outline' && !trained.has(d.id));
  if (open.length === 0) return null;
  return open.reduce((a, b) => (order(b) < order(a) ? b : a));
}

/** The days with training logged: a completed log, or an in-progress one with a block saved. */
export function trainedDayIds(
  logs: ReadonlyArray<{ id: string; source_id: string | null; status: string }>,
  savedBlocksByLog: ReadonlyMap<string, number>,
): Set<string> {
  const out = new Set<string>();
  for (const l of logs) {
    if (!l.source_id) continue;
    if (l.status === 'completed' || (savedBlocksByLog.get(l.id) ?? 0) > 0) out.add(l.source_id);
  }
  return out;
}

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
  const saved = new Map<string, number>();
  const openLogs = logs.filter((l) => l.status !== 'completed').map((l) => l.id);
  for (const ids of chunks(openLogs, 60)) {
    const { data } = await supabase.from('workout_log_blocks').select('log_id').in('log_id', ids);
    for (const r of (data as Array<{ log_id: string }> | null) ?? []) saved.set(r.log_id, (saved.get(r.log_id) ?? 0) + 1);
  }
  const opensDayPage = program.program_version === 'v3';
  const day = nextProgramDay(days, trainedDayIds(logs, saved));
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
