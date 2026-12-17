/**
 * The training-lifts function for a page test, built by the server's own
 * code (the pure part: no database) over the test's tables.
 */
import { LIFT_WINDOWS, type LiftWindow, strengthAnswer } from '../../supabase/functions/_shared/training-strength-answer.ts';
import { accessoryAnswer } from '../../supabase/functions/_shared/training-accessory-answer.ts';

type Row = Record<string, unknown>;

export function trainingLifts(tables: Record<string, Row[]>, userId: string) {
  return (sent: unknown) => {
    const body = (sent ?? {}) as { want?: string; window?: string };
    if (body.want !== 'strength' && body.want !== 'accessory') return { error: 'Missing want' };
    if (!LIFT_WINDOWS.includes(body.window as LiftWindow)) return { error: 'Missing window' };
    const t = (name: string) => tables[name] ?? [];
    const own = (r: Row) => r.user_id == null || r.user_id === userId;
    const logs = t('workout_logs').filter(own);
    const logIds = new Set(logs.map((l) => l.id));
    const blocks = t('workout_log_blocks').filter((b) => logIds.has(b.log_id) && b.block_type === body.want)
      .map((b) => ({ id: b.id, log_id: b.log_id, performed_date: b.performed_date ?? null, rpe: b.rpe ?? null }));
    const blockIds = new Set(blocks.map((b) => b.id));
    const sets = t('workout_log_entries').filter((e) => blockIds.has(e.block_id) && e.completed !== false).map((e) => ({
      sets: null, reps: null, weight: null, weight_unit: null, rpe: null, set_number: null, reps_completed: null, hold_seconds: null,
      quality: null, faults_observed: null, sort_order: null, counts_toward: null, ...e,
    }));
    const profile = t('athlete_profiles').find(own) ?? {};
    const lifts: Record<string, number> = {};
    for (const [k, v] of Object.entries((profile.lifts ?? {}) as Record<string, unknown>)) {
      const n = typeof v === 'number' ? v : parseFloat(String(v));
      if (Number.isFinite(n) && n > 0) lifts[k] = n;
    }
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    if (body.want === 'accessory') {
      return JSON.parse(JSON.stringify(accessoryAnswer({
        logs: logs as never, blocks: blocks as never, sets: sets as never, window: body.window as LiftWindow,
        today: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
      })));
    }
    return JSON.parse(JSON.stringify(strengthAnswer({
      logs: logs as never, blocks: blocks as never, sets: sets as never, lifts,
      unit: profile.units === 'kg' ? 'kg' : 'lb', window: body.window as LiftWindow,
      today: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    })));
  };
}
