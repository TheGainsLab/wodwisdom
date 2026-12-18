/**
 * A member renames a movement by hand on the day page.
 *
 * The name is saved exactly as typed, and the movement's tag (which profile
 * lift or skill it counts toward) is cleared: the tag was the AI's answer for
 * the old name. The tagging function fills it for the new name. Editing
 * anything else about the movement leaves the tag alone (2026-12-01).
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import DayPage from '../../src/pages/DayPage';
import { renamedTo } from '../../src/pages/ProgramDetailPage';
import { openPage, expectNoCrash, USER } from './harness';
import { programTables } from './fixtures';

type Edit = { action: string; movement_id?: string; patch?: Record<string, unknown> };
const open = (answer: (body: Edit) => unknown = () => ({ ok: true })) => openPage({
  data: {
    userId: USER,
    tables: programTables({ weeks: [[1, 1, 'written'], [1, 2, 'outline']] }, ['programming', 'ai_chat', 'nutrition']),
    functions: { 'program-edit': (body: unknown) => answer(body as Edit) },
  },
  path: '/day/m1w1d1', route: '/day/:workoutId', element: (s) => <DayPage session={s} />,
});

describe('renaming a movement by hand', () => {
  it('saves the name as typed and clears the tag; another edit leaves the tag alone', async () => {
    const sent: Edit[] = [];
    const page = await open((body) => { sent.push(body); return { ok: true }; });
    expectNoCrash(page);
    // The page asks the server to save; it writes nothing itself.
    const updates = () => sent.filter((b) => b.action === 'movement_update').map((b) => b.patch as Record<string, unknown>);

    // Open the strength block for editing (the one that holds Back Squat).
    const editButtons = await waitFor(() => { const b = page.getAllByLabelText('Edit block'); expect(b.length).toBeGreaterThan(0); return b; }, { timeout: 4000 });
    for (const b of editButtons) fireEvent.click(b);
    const name = await waitFor(() => page.getByDisplayValue('Back Squat') as HTMLInputElement, { timeout: 4000 });

    fireEvent.focus(name);
    fireEvent.change(name, { target: { value: 'push up thing' } });
    fireEvent.blur(name);
    await waitFor(() => expect(updates().length).toBe(1));
    expect(updates()[0]).toEqual({ movement: 'push up thing', counts_toward: null });

    // An edit to the note does not touch the tag.
    const before = updates().length;
    const note = page.container.querySelectorAll('input, textarea');
    const target = Array.from(note).find((el) => /note|scal/i.test((el as HTMLInputElement).placeholder ?? '')) as HTMLInputElement | undefined;
    expect(target, 'a note field on the movement row').toBeTruthy();
    fireEvent.change(target!, { target: { value: 'go easy' } });
    fireEvent.blur(target!);
    await waitFor(() => expect(updates().length).toBe(before + 1));
    expect('counts_toward' in updates()[before]).toBe(false);
    expect(page.fake.writes.filter((w) => w.table === 'program_movements_v2').length).toBe(0);
    expectNoCrash(page);
  });

  it('an edit the server refuses is put back, with the server\'s words shown', async () => {
    const words = "This day is already logged, so it can't be changed.";
    const page = await open(() => ({ ok: false, error: words }));
    const editButtons = await waitFor(() => { const b = page.getAllByLabelText('Edit block'); expect(b.length).toBeGreaterThan(0); return b; }, { timeout: 4000 });
    for (const b of editButtons) fireEvent.click(b);
    const name = await waitFor(() => page.getByDisplayValue('Back Squat') as HTMLInputElement, { timeout: 4000 });
    fireEvent.focus(name);
    fireEvent.change(name, { target: { value: 'Front Squat' } });
    fireEvent.blur(name);
    await waitFor(() => expect(page.getByText(words)).toBeTruthy());
    await waitFor(() => expect((page.getByDisplayValue('Back Squat') as HTMLInputElement).value).toBe('Back Squat'));
    expectNoCrash(page);
  });

  it('the rename patch is the name and an empty tag, nothing else', () => {
    expect(renamedTo('Anything At All')).toEqual({ movement: 'Anything At All', counts_toward: null });
  });
});
