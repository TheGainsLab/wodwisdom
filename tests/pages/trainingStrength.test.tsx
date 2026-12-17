/**
 * Training Log Strength tab: the figures are the server's answer
 * (training-lifts) for the window on screen. The page works nothing out: no
 * window, no totals, no estimated one-rep max.
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import TrainingLogPage from '../../src/pages/TrainingLogPage';
import { openPage, expectNoCrash, USER } from './harness';
import { programTables } from './fixtures';
import { trainingLifts } from './trainingLifts';

const day = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const log = (id: string, ago: number) => ({ id, user_id: USER, source_type: 'program', source_id: 'm1w1d1', status: 'completed', workout_date: day(ago), created_at: new Date(Date.now() - ago * 86400000).toISOString(), workout_text: 'x', workout_type: 'strength' });
const block = (id: string, log_id: string) => ({ id, log_id, sort_order: 1, block_type: 'strength', block_label: 'Strength', block_text: 'Back Squat', rx: true, rpe: null, notes: null, score: null, capped: false });
const set = (id: string, log_id: string, block_id: string, weight: number, reps: number, extra: Record<string, unknown> = {}) => ({
  id, log_id, block_id, movement: 'Back Squat', counts_toward: 'back_squat', sets: 1, reps, weight, weight_unit: 'kg', set_number: 1, rpe: null,
  reps_completed: null, hold_seconds: null, quality: null, faults_observed: null, completed: true, sort_order: 0, ...extra,
});

function tables() {
  // The fixture's member is in kilos with a 140 back squat on the profile.
  const base = programTables({ weeks: [[1, 1, 'written']] }, ['programming', 'ai_chat']);
  return {
    ...base,
    workout_logs: [log('old', 120), log('l1', 10), log('l2', 3)],
    workout_log_blocks: [block('b0', 'old'), block('b1', 'l1'), block('b2', 'l2')],
    workout_log_entries: [
      set('e0', 'old', 'b0', 110, 5),
      set('e1', 'l1', 'b1', 100, 5),
      set('e2', 'l2', 'b2', 120, 1),
      // Marked not done: not logged work.
      set('e3', 'l2', 'b2', 200, 1, { completed: false, sort_order: 1 }),
    ],
  };
}
const open = async (functions?: Record<string, unknown>) => {
  const t = tables();
  const page = await openPage({ data: { userId: USER, tables: t, ...(functions ? { functions } : {}) } as never, path: '/training-log?view=analytics', route: '/training-log', element: (s) => <TrainingLogPage session={s} /> });
  fireEvent.click(await waitFor(() => page.getByText('Strength', { selector: 'button.tl-tab' })));
  return { page, t };
};

describe('Training Log Strength tab', () => {
  it('shows the server\'s figures for the window: totals, best set against the profile, the estimate and the PR', async () => {
    const { page } = await open();
    const card = await waitFor(() => { const c = page.container.querySelector('.tl-movement-card') as HTMLElement; expect(c).toBeTruthy(); return c; }, { timeout: 8000 });
    // 90 days: the two recent days. The set marked not done is not there.
    expect(card.textContent).toMatch(/^Back Squat2 days/);
    expect(card.textContent).toMatch(/2 sets · 6 reps · 1RM 140kg · Best \(90d\) 120kg x1 \(86% of 1RM\)/);
    fireEvent.click(card.querySelector('button') as HTMLElement);
    // 100×5 estimates as 117; the 120 single as itself, not 124.
    await waitFor(() => expect(card.textContent).toMatch(/best 120kg · latest 120kg/));
    // The newest line, opened: 120 beats the 110 of four months ago, outside the window.
    fireEvent.click([...card.querySelectorAll('.tl-set-row')].find((r) => /1 reps/.test(r.textContent ?? '')) as HTMLElement);
    await waitFor(() => expect(card.textContent).toMatch(/120kg x1Set 1PR/));
    expect(card.textContent).not.toMatch(/200kg/);
    expectNoCrash(page);
  });

  it('another window is asked of the server', async () => {
    const asked: string[] = [];
    const t = tables();
    const real = trainingLifts(t as never, USER);
    const { page } = await open({ 'training-lifts': (sent: unknown) => { const b = sent as { want: string; window: string }; if (b.want === 'strength') asked.push(b.window); return real(sent); } });
    await waitFor(() => expect(page.container.querySelector('.tl-movement-card')?.textContent).toMatch(/^Back Squat2 days/), { timeout: 8000 });
    fireEvent.click(page.getByRole('button', { name: 'All' }));
    await waitFor(() => expect(page.container.querySelector('.tl-movement-card')?.textContent).toMatch(/^Back Squat3 days/));
    expect(asked).toEqual(['d90', 'all']);
    expectNoCrash(page);
  });

  it('an answer that cannot be read says so: it is not shown as no strength data', async () => {
    const { page } = await open({ 'training-lifts': () => ({ error: 'profile could not be read' }) });
    await waitFor(() => expect(page.container.textContent).toMatch(/Your lifts could not be loaded/), { timeout: 8000 });
    expect(page.container.textContent).not.toMatch(/No Strength Data/);
    expectNoCrash(page);
  });
});
