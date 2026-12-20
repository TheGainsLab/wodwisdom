/**
 * The profile-save function for a page test, built by the server's own rules
 * (supabase/functions/_shared/profile-save.ts, the pure part: no database)
 * over the test's tables. A save the page sends is checked the way the server
 * checks it, stored in the test's rows, and recorded as a write so a test can
 * see what was stored.
 */
import { getTierStatus } from '../../supabase/functions/_shared/tier-status.ts';
import { profilePageOf } from './profileSteps';
import { changedBySave, checkProfileForm, cleanAnswers, convertUnits, type ProfileForm } from '../../supabase/functions/_shared/profile-save.ts';

type Row = Record<string, unknown>;
export interface InvokeContext { writes: { table: string; op: string; payload: unknown }[]; failing: (table: string) => boolean }

export function profileSave(tables: Record<string, Row[]>, userId: string) {
  return (sent: unknown, ctx?: InvokeContext) => {
    const body = (sent ?? {}) as Record<string, unknown>;
    const rows = () => (tables.athlete_profiles ??= []);
    const mine = () => rows().find((r) => r.user_id === userId) ?? null;
    if (body.action === 'convert') {
      return { ok: true, ...convertUnits({ lifts: body.lifts, bodyweight: body.bodyweight, height: body.height }, body.from as 'lbs' | 'kg', body.to as 'lbs' | 'kg') };
    }
    if (body.action === 'engine_goal') {
      const t = typeof body.engine_goal === 'string' ? body.engine_goal.trim() : '';
      if (t === '' && body.allow_clear !== true) return { ok: true, saved: 'nothing' };
      const payload = { user_id: userId, engine_goal: t || null };
      ctx?.writes.push({ table: 'athlete_profiles', op: 'upsert', payload });
      const row = mine(); if (row) Object.assign(row, payload); else if (t) rows().push(payload);
      return { ok: true, saved: t ? 'goal' : 'cleared' };
    }
    const form = (body.form ?? {}) as ProfileForm;
    const { problems, row } = checkProfileForm(form);
    if (!row) return { ok: false, error: problems.map((p) => p.message).join(' '), problems };
    // A test can make saves fail, to check the page says so.
    if (ctx?.failing('athlete_profiles')) return { ok: false, error: 'write refused (test)' };
    const before = mine();
    const write: Row = { ...row };
    if (!before?.athletic_reviewed_at && form.review === true) write.athletic_reviewed_at = new Date().toISOString();
    if (form.intake_answers !== undefined) {
      const answers = cleanAnswers(form.intake_answers);
      if (JSON.stringify(answers) !== JSON.stringify(cleanAnswers(before?.coaching_intake_raw))) {
        write.coaching_intake_raw = Object.keys(answers).length > 0 ? answers : null;
        write.coaching_intake = null;
      }
    }
    const change = changedBySave(before, row);
    // The write a test sees is the row as stored: a stamp already there is kept.
    const payload = { user_id: userId, ...write, athletic_reviewed_at: write.athletic_reviewed_at ?? before?.athletic_reviewed_at ?? null };
    ctx?.writes.push({ table: 'athlete_profiles', op: 'upsert', payload });
    if (before) Object.assign(before, payload); else rows().push({ ...payload });
    const stored = mine()!;
    // What a save changes is said by the server from the member's program; a
    // page test that needs the sentences gives its own answer for this function.
    void change;
    return JSON.parse(JSON.stringify({
      ok: true,
      profile: { ...stored, athletic_reviewed_at: stored.athletic_reviewed_at ?? null, engine_goal: stored.engine_goal ?? null, coaching_intake_raw: stored.coaching_intake_raw ?? null },
      effect: { schedule: [], equipment: [], coach: [] },
      steps: getTierStatus(stored),
      page: profilePageOf(tables, userId).profile_page,
    }));
  };
}
