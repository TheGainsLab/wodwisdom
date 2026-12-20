/**
 * The training-lifts function for a page test, built by the server's own
 * code (the pure part: no database) over the test's tables.
 */
import { LIFT_WINDOWS, type LiftWindow, strengthAnswer } from '../../supabase/functions/_shared/training-strength-answer.ts';
import { accessoryAnswer } from '../../supabase/functions/_shared/training-accessory-answer.ts';
import { cardioAnswer, skillsAnswer } from '../../supabase/functions/_shared/training-skills-answer.ts';
import { metconsAnswer, powerNotice } from '../../supabase/functions/_shared/training-metcons-answer.ts';
import { normalizeGender } from '../../supabase/functions/_shared/metcon-workcalc.ts';

type Row = Record<string, unknown>;

export function trainingLifts(tables: Record<string, Row[]>, userId: string) {
  return (sent: unknown) => {
    const body = (sent ?? {}) as { want?: string; window?: string };
    if (body.want === 'cardio') {
      const mine = (tables.workout_logs ?? []).filter((r) => r.user_id == null || r.user_id === userId);
      const ids = new Set(mine.map((l) => l.id));
      return JSON.parse(JSON.stringify(cardioAnswer({
        logs: mine as never,
        blocks: (tables.workout_log_blocks ?? []).filter((b) => ids.has(b.log_id) && b.block_type === 'cardio').map((b) => ({
          performed_date: null, cardio_modality: null, avg_power_watts: null, avg_w_per_kg: null, joules: null, work_seconds: null, time_domain: null, ...b,
        })) as never,
      })));
    }
    if (body.want === 'metcons') {
      const own = (r: Row) => r.user_id == null || r.user_id === userId;
      const mine = (tables.workout_logs ?? []).filter(own);
      const ids = new Set(mine.map((l) => l.id));
      const blocks = (tables.workout_log_blocks ?? []).filter((b) => ids.has(b.log_id) && b.block_type === 'metcon').map((b) => ({
        block_label: null, block_text: null, score: null, rx: null, rpe: null, capped: null, time_domain: null, avg_power_watts: null,
        avg_w_per_kg: null, joules: null, work_seconds: null, notes: null, performed_date: null, sort_order: null, ...b,
      }));
      const blockIds = new Set(blocks.map((b) => b.id));
      const prof = ((tables.athlete_profiles ?? []).find(own) ?? {}) as Row;
      const bw = Number(prof.bodyweight);
      return JSON.parse(JSON.stringify({
        ...metconsAnswer({
          logs: mine as never, blocks: blocks as never,
          lines: (tables.workout_log_entries ?? []).filter((e) => blockIds.has(e.block_id) && e.completed !== false)
            .map((e) => ({ faults_observed: null, sort_order: null, ...e })) as never,
        }),
        bodyweight_on_file: Number.isFinite(bw) && bw > 0,
        power_notice: powerNotice({ bodyweight: Number.isFinite(bw) && bw > 0, gender: normalizeGender((prof.gender as string | null) ?? null) != null }),
      }));
    }
    if (body.want !== 'strength' && body.want !== 'accessory' && body.want !== 'skills') return { error: 'Missing want' };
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
    if (body.want === 'skills') {
      const ratings: Record<string, string> = {};
      for (const [k, v] of Object.entries((profile.skills ?? {}) as Record<string, unknown>)) if (typeof v === 'string' && v.length > 0) ratings[k] = v;
      const d = new Date();
      const p2 = (n: number) => String(n).padStart(2, '0');
      return JSON.parse(JSON.stringify(skillsAnswer({
        logs: logs as never, blocks: blocks as never, sets: sets as never, ratings, window: body.window as LiftWindow,
        today: `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`,
      })));
    }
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
