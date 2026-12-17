/**
 * Training Log: Edit on a session opens that session's day page (the older
 * logging page it used to open is retired, 2026-12-17). A session whose
 * program day is no longer stored has no page to edit on: it says View only.
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import TrainingLogPage from '../../src/pages/TrainingLogPage';
import { openPage, expectNoCrash, USER } from './harness';
import { programTables } from './fixtures';

const ago = (n: number) => new Date(Date.now() - n * 86400000).toISOString();
function tables(dayId: string) {
  const base = programTables({ weeks: [[1, 1, 'written']] }, ['programming', 'ai_chat']);
  return {
    ...base,
    workout_logs: [{ id: 'log1', user_id: USER, source_type: 'program', source_id: dayId, status: 'completed', workout_date: ago(3).slice(0, 10), created_at: ago(3), workout_text: 'x', workout_type: 'strength' }],
    workout_log_blocks: [{ id: 'blk', log_id: 'log1', sort_order: 1, block_type: 'strength', rx: true, rpe: 7, notes: null, score: null, capped: false }],
    workout_log_entries: [{ id: 'e1', log_id: 'log1', block_id: 'blk', movement: 'Back Squat', counts_toward: 'back_squat', sets: 1, reps: 5, weight: 100, weight_unit: 'lbs', set_number: 1, rpe: 7, completed: true, sort_order: 0 }],
  };
}
const open = (dayId: string) => openPage({
  data: { userId: USER, tables: tables(dayId) }, path: '/training-log?view=analytics', route: '/training-log',
  element: (s) => <TrainingLogPage session={s} />,
});

describe('Training Log: editing a session', () => {
  it('a session on a stored day: Edit is offered and leads to the day page, not the retired page', async () => {
    const page = await open('m1w1d1');
    const card = await waitFor(() => { const c = page.container.querySelector('.workout-review-section'); expect(c).toBeTruthy(); return c as HTMLElement; }, { timeout: 4000 });
    fireEvent.click(card);
    const edit = await waitFor(() => page.getByRole('button', { name: 'Edit Workout' }));
    expect(page.container.textContent).not.toMatch(/View only/);
    fireEvent.click(edit);
    // The Training Log is left for the day's own page.
    await waitFor(() => expect(page.container.querySelector('.workout-review-section')).toBeNull());
    expectNoCrash(page);
  });

  it('a session whose program day is no longer stored: View only, and no Edit', async () => {
    const page = await open('a-day-that-is-gone');
    const card = await waitFor(() => { const c = page.container.querySelector('.workout-review-section'); expect(c).toBeTruthy(); return c as HTMLElement; }, { timeout: 4000 });
    fireEvent.click(card);
    await waitFor(() => expect(page.container.textContent).toMatch(/View only/));
    expect(page.queryByRole('button', { name: 'Edit Workout' })).toBeNull();
    expectNoCrash(page);
  });
});
