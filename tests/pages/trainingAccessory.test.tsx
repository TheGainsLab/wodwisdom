/**
 * Training Log Accessory tab: the figures are the server's answer
 * (training-lifts, want "accessory") for the window on screen. The page works
 * nothing out: no window, no totals, no PR badge, no sort by weight.
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import TrainingLogPage from '../../src/pages/TrainingLogPage';
import { openPage, expectNoCrash, USER } from './harness';
import { programTables } from './fixtures';

const day = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const log = (id: string, ago: number) => ({ id, user_id: USER, source_type: 'program', source_id: 'm1w1d1', status: 'completed', workout_date: day(ago), created_at: new Date(Date.now() - ago * 86400000).toISOString(), workout_text: 'x', workout_type: 'strength' });
const block = (id: string, log_id: string) => ({ id, log_id, sort_order: 1, block_type: 'accessory', block_label: 'Accessory', block_text: 'Rows', rx: true, rpe: null, notes: null, score: null, capped: false });
const set = (id: string, log_id: string, block_id: string, movement: string, weight: number | null, reps: number, extra: Record<string, unknown> = {}) => ({
  id, log_id, block_id, movement, counts_toward: 'none', sets: 1, reps, weight, weight_unit: 'lbs', set_number: 1, rpe: null,
  reps_completed: null, hold_seconds: null, quality: null, faults_observed: null, completed: true, sort_order: 0, ...extra,
});

function tables() {
  const base = programTables({ weeks: [[1, 1, 'written']] }, ['programming', 'ai_chat']);
  return {
    ...base,
    workout_logs: [log('old', 120), log('l1', 10), log('l2', 3)],
    workout_log_blocks: [block('b0', 'old'), block('b1', 'l1'), block('b2', 'l2')],
    workout_log_entries: [
      set('e0', 'old', 'b0', 'Dumbbell Row', 50, 10),
      set('e1', 'l1', 'b1', 'Dumbbell Row', 45, 10),
      set('e2', 'l1', 'b1', 'Barbell Curl', 60, 8, { sort_order: 1 }),
      set('e3', 'l2', 'b2', 'Dumbbell Row', 55, 8),
      // Marked not done: not logged work.
      set('e4', 'l2', 'b2', 'Dumbbell Row', 90, 8, { completed: false, sort_order: 1 }),
    ],
  };
}
const open = async (functions?: Record<string, unknown>) => {
  const page = await openPage({ data: { userId: USER, tables: tables(), ...(functions ? { functions } : {}) } as never, path: '/training-log?view=analytics', route: '/training-log', element: (s) => <TrainingLogPage session={s} /> });
  fireEvent.click(await waitFor(() => page.getByText('Accessory', { selector: 'button.tl-tab' })));
  return page;
};
const cards = (page: Awaited<ReturnType<typeof open>>) => [...page.container.querySelectorAll('.tl-movement-card')] as HTMLElement[];

describe('Training Log Accessory tab', () => {
  it('shows the server\'s cards for the window, in the server\'s order, with the PR against all time', async () => {
    const page = await open();
    await waitFor(() => expect(cards(page).length).toBe(2), { timeout: 8000 });
    // Last trained first. The set marked not done (90) is not the best.
    expect(cards(page)[0].textContent).toMatch(/^Dumbbell Row2 days/);
    expect(cards(page)[0].textContent).toMatch(/2 sets · 18 reps · Best \(90d\) 55lbs x8/);
    expect(cards(page)[1].textContent).toMatch(/^Barbell Curl1 day/);
    // By weight: the server's order, heaviest best set first.
    fireEvent.click(page.getByRole('button', { name: 'By Weight' }));
    await waitFor(() => expect(cards(page)[0].textContent).toMatch(/^Barbell Curl/));
    // 55 beats the 50 of four months ago, outside the window: a PR. The 45 is not.
    const row = cards(page)[1];
    fireEvent.click(row.querySelector('button') as HTMLElement);
    fireEvent.click(await waitFor(() => [...row.querySelectorAll('.tl-set-row')].find((r) => /1 set · 8 reps · 55lbs/.test(r.textContent ?? '')) as HTMLElement));
    await waitFor(() => expect(row.textContent).toMatch(/1 set 55lbs x8PR/));
    expect(row.textContent).not.toMatch(/90lbs/);
    expectNoCrash(page);
  });

  it('All time shows the older day too', async () => {
    const page = await open();
    await waitFor(() => expect(cards(page).length).toBe(2), { timeout: 8000 });
    fireEvent.click(page.getByRole('button', { name: 'All' }));
    await waitFor(() => expect(cards(page)[0].textContent).toMatch(/^Dumbbell Row3 days/));
    expectNoCrash(page);
  });

  it('an answer that cannot be read says so: it is not shown as no accessory data', async () => {
    const page = await open({ 'training-lifts': () => ({ error: 'read failed' }) });
    await waitFor(() => expect(page.container.textContent).toMatch(/Your accessory work could not be loaded/), { timeout: 8000 });
    expect(page.container.textContent).not.toMatch(/No Accessory Data/);
    expectNoCrash(page);
  });
});
