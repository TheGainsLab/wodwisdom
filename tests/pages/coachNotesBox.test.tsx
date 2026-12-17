/**
 * "Tell your coach" notes: the page shows what the server says and sends what
 * the member typed (2026-12-17). The chip beside a note, how long it lasts
 * and the week a note was used for all come from the coach-notes function.
 * The page used to guess the week as "the week it was typed under, plus one".
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { useEffect, useState } from 'react';
import { fireEvent, waitFor } from '@testing-library/react';
import CoachNotesBox from '../../src/components/CoachNotesBox';
import { loadCoachNotes, type CoachNote } from '../../src/lib/coachNotes';
import { openPage, expectNoCrash, USER } from './harness';

const row = (id: string, o: Record<string, unknown>) => ({
  id, user_id: USER, text: id, horizon: 'next_week', program_id: null, week_num: null, source: 'program_page',
  created_at: '2026-12-10T00:00:00Z', expires_at: '2099-01-01T00:00:00Z', consumed_engine_at: null, consumed_programming_at: null, ...o,
});
function Box({ readOnly = false, weekNum = null as number | null }) {
  const [notes, setNotes] = useState<CoachNote[] | null>(null);
  useEffect(() => { loadCoachNotes().then(setNotes, () => setNotes([])); }, []);
  if (!notes) return <div>loading</div>;
  return <CoachNotesBox notes={readOnly ? notes.filter((n) => n.week_num === weekNum) : notes} programId={null} weekNum={weekNum} readOnly={readOnly} onChange={setNotes} />;
}
const open = (coach_notes: Record<string, unknown>[], el: React.ReactNode, functions: Record<string, unknown> = {}) =>
  openPage({ data: { userId: USER, tables: { coach_notes }, functions }, path: '/x', route: '/x', element: () => el });

describe('Tell your coach: the notes are the server\'s to describe', () => {
  it('a finished week shows the week a note was used for, as stored; never the week it was typed under plus one', async () => {
    // Typed under week 2; used 17 days later for the first week of month 2, which is week 5.
    const page = await open([
      row('No squats, sore knee', { week_num: 2, consumed_programming_at: '2026-11-30T19:05:11Z', used_month_number: 2, used_week_num: 1 }),
      row('Used before the week was stored', { week_num: 2, consumed_programming_at: '2026-11-30T19:05:11Z' }),
      row('Still waiting', { week_num: 2 }),
    ], <Box readOnly weekNum={2} />);
    await waitFor(() => expect(page.container.textContent).toContain('What you told your coach'));
    const lines = [...page.container.querySelectorAll('li')].map((li) => li.textContent ?? '');
    expect(lines.find((l) => l.startsWith('No squats'))).toMatch(/· used for Week 5$/);
    expect(lines.find((l) => l.startsWith('Used before'))).toMatch(/· used, week not recorded$/);
    expect(lines.find((l) => l.startsWith('Still waiting'))).not.toMatch(/used/);
    expect(page.container.textContent).not.toMatch(/read for week/);
    expectNoCrash(page);
  });

  it('typing a note, changing how long it lasts and removing it go through the server, which sets the chip', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const page = await open([row('Run three days', { horizon: 'until_removed', expires_at: null })], <Box weekNum={6} />);
    const real = page.fake.client.functions.invoke;
    page.fake.client.functions.invoke = ((name: string, opts: { body: Record<string, unknown> }) => { if (name === 'coach-notes') sent.push(opts.body); return (real as (...a: unknown[]) => unknown)(name, opts); }) as never;
    await waitFor(() => expect(page.getByRole('button', { name: 'until removed' })).toBeTruthy());
    fireEvent.change(page.getByPlaceholderText(/more chest-to-bar/), { target: { value: '  More pull-ups ' } });
    fireEvent.click(page.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(page.getByRole('button', { name: 'next week' })).toBeTruthy());
    // What was typed and where; no expiry, no dates, no user id of the page's own.
    expect(sent[0]).toEqual({ action: 'add', text: '  More pull-ups ', horizon: 'next_week', program_id: null, week_num: 6, source: 'program_page' });
    fireEvent.click(page.getByRole('button', { name: 'next week' }));
    await waitFor(() => expect(page.getAllByRole('button', { name: 'until removed' }).length).toBe(2));
    expect(sent[1]).toEqual({ action: 'set_length', id: 'note-1', horizon: 'until_removed' });
    fireEvent.click(page.getAllByRole('button', { name: 'Remove note' })[0]);
    await waitFor(() => expect(page.getAllByRole('button', { name: 'Remove note' }).length).toBe(1));
    expect(sent[2].action).toBe('remove');
    for (const body of sent) for (const worked of ['expires_at', 'user_id', 'created_at', 'used_month_number', 'used_week_num']) expect(body).not.toHaveProperty(worked);
    expectNoCrash(page);
  });

  it('a note that could not be saved says so and keeps what was typed', async () => {
    const page = await open([], <Box />, { 'coach-notes': (b: { action?: string }) => (b.action === 'add' ? { error: 'Could not save the note. Try again.' } : { notes: [] }) });
    const field = await waitFor(() => page.getByPlaceholderText(/more chest-to-bar/) as HTMLInputElement);
    fireEvent.change(field, { target: { value: 'Easy week' } });
    fireEvent.click(page.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(page.container.textContent).toContain('Could not save the note. Try again.'));
    expect(field.value).toBe('Easy week');
    expectNoCrash(page);
  });
});
