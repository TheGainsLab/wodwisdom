/**
 * The coach-notes function for a page test, built by the server's own code
 * (the pure part: no database) over the test's tables. A change a page makes
 * is applied to the test's rows the way the function applies it, and the
 * answer is the member's notes as the server would show them.
 */
import { noteExpiry, noteViews, type CoachNote } from '../../supabase/functions/_shared/coach-notes.ts';

type Row = Record<string, unknown>;

export function coachNotes(tables: Record<string, Row[]>, userId: string) {
  let made = 0;
  return (sent: unknown) => {
    const body = (sent ?? {}) as Record<string, unknown>;
    const rows = () => (tables.coach_notes ??= []);
    if (body.action === 'add') {
      const horizon = body.horizon === 'until_removed' ? 'until_removed' : 'next_week';
      rows().push({
        id: `note-${++made}`, user_id: userId, text: String(body.text ?? '').trim().slice(0, 500), horizon,
        program_id: body.program_id ?? null, week_num: body.week_num ?? null, source: body.source === 'coach' ? 'coach' : 'program_page',
        created_at: new Date().toISOString(), expires_at: noteExpiry(horizon), consumed_engine_at: null, consumed_programming_at: null,
      });
    } else if (body.action === 'set_length') {
      const horizon = body.horizon === 'until_removed' ? 'until_removed' : 'next_week';
      for (const n of rows()) if (n.id === body.id && n.user_id === userId) { n.horizon = horizon; n.expires_at = noteExpiry(horizon); }
    } else if (body.action === 'remove') {
      tables.coach_notes = rows().filter((n) => !(n.id === body.id && n.user_id === userId));
    }
    return JSON.parse(JSON.stringify({ notes: noteViews(rows().filter((n) => n.user_id === userId) as unknown as CoachNote[]) }));
  };
}
