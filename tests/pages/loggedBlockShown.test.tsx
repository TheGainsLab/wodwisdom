/**
 * A logged block shows what was logged.
 *
 * 2026-12-11: a logged block collapsed to "Logged" and, opened, showed only
 * the prescription with ticks. The score, RPE, notes and the metcon's
 * benchmarks could only be seen by tapping "Edit log".
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import DayPage from '../../src/pages/DayPage';
import { openPage, expectNoCrash, USER } from './harness';
import { programTables } from './fixtures';

const entry = (block: string, movement: string, o: Record<string, unknown>) => ({
  id: `${block}-${movement}-${o.set_number ?? 0}`, log_id: 'log-d1', block_id: block, movement, set_number: null, reps: null, hold_seconds: null,
  distance: null, weight: null, rpe: null, calories: null, faults_observed: null, completed: true, skip_reason: null, ...o,
});
const open = () => {
  const tables = programTables({ weeks: [[1, 1, 'written'], [1, 2, 'outline']], loggedDays: [1] }, ['programming', 'ai_chat']);
  tables.workout_log_blocks = [
    { id: 'lb1', log_id: 'log-d1', sort_order: 1, block_type: 'strength', rx: false, rpe: 7, notes: 'Felt fast today', score: null, capped: false },
    { id: 'lb2', log_id: 'log-d1', sort_order: 2, block_type: 'metcon', rx: true, rpe: 8, notes: null, score: null, capped: false },
    { id: 'lb3', log_id: 'log-d1', sort_order: 3, block_type: 'metcon', rx: true, rpe: 9, notes: null, score: '6+4', capped: false, percentile: 61, median_benchmark: '5+10', excellent_benchmark: '7+0' },
  ] as never;
  tables.workout_log_entries = [
    ...[1, 2, 3, 4, 5].map((n) => entry('lb1', 'Back Squat', { set_number: n, reps: 5, weight: 100 })),
    entry('lb2', 'Kettlebell Swing', { reps: 60, weight: 24 }),
    entry('lb2', 'Run', { distance: 400, distance_unit: 'm' }),
    entry('lb3', 'Wall Ball', { reps: 124, weight: 9 }),
  ] as never;
  return openPage({ data: { userId: USER, tables }, path: '/day/m1w1d1', route: '/day/:workoutId', element: (s) => <DayPage session={s} /> });
};

describe('program day: a logged block shows what was logged', () => {
  it('collapsed: one line under the block name says what was done', async () => {
    const page = await open();
    await waitFor(() => expect(page.getAllByText('Logged').length).toBe(3));
    const lines = [...page.container.querySelectorAll('.logged-block-line')].map((n) => n.textContent);
    expect(lines).toEqual(['5×5 at 100 kg · RPE 7', '2 movements · RPE 8', '6+4 · Rx · RPE 9']);
    expectNoCrash(page);
  });

  it('opened: the sets, the score, the notes and the benchmarks, without tapping Edit log', async () => {
    const page = await open();
    await waitFor(() => expect(page.getAllByText('Logged').length).toBe(3));
    fireEvent.click(page.getByRole('button', { name: /Show logged Strength block/i }));
    await waitFor(() => expect(page.getByText('What you logged')).toBeTruthy());
    expect(page.getByText('Back Squat: 5×5 at 100 kg')).toBeTruthy();
    expect(page.getByText('Felt fast today')).toBeTruthy();
    expect(page.getByText('RPE 7')).toBeTruthy();

    const metcons = page.getAllByRole('button', { name: /Show logged .* block/i });
    fireEvent.click(metcons[metcons.length - 1]);
    await waitFor(() => expect(page.getByText('Score: 6+4 · Rx · RPE 9')).toBeTruthy());
    // A percentile stored by an older version is not shown (owner, 2026-12-17).
    expect(page.container.textContent).not.toMatch(/percentile/);
    // A distance is shown with the unit it was saved with.
    fireEvent.click(page.getAllByRole('button', { name: /Show logged .* block/i })[0]);
    await waitFor(() => expect(page.getByText('Run: 400 m')).toBeTruthy());
    expectNoCrash(page);
  });

  it('with the log panel open, the summary steps aside for the fields', async () => {
    const page = await open();
    await waitFor(() => expect(page.getAllByText('Logged').length).toBe(3));
    fireEvent.click(page.getByRole('button', { name: /Show logged Strength block/i }));
    await waitFor(() => expect(page.getByText('What you logged')).toBeTruthy());
    fireEvent.click(page.getByRole('button', { name: 'Edit log' }));
    await waitFor(() => expect(page.queryByText('What you logged')).toBeNull());
    expectNoCrash(page);
  });
});
