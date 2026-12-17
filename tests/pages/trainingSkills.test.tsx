/**
 * Training Log Skills and Cardio tabs: the figures are the server's answer
 * (training-lifts). The page works nothing out, and the Cardio tab is offered
 * only when the server says there are cardio blocks.
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import TrainingLogPage from '../../src/pages/TrainingLogPage';
import { openPage, expectNoCrash, USER } from './harness';
import { programTables } from './fixtures';

const day = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const log = (id: string, ago: number) => ({ id, user_id: USER, source_type: 'program', source_id: 'm1w1d1', status: 'completed', workout_date: day(ago), created_at: new Date(Date.now() - ago * 86400000).toISOString(), workout_text: 'x', workout_type: 'strength' });
const block = (id: string, log_id: string, type: string, extra: Record<string, unknown> = {}) => ({ id, log_id, sort_order: 1, block_type: type, block_label: type, block_text: 'x', rx: true, rpe: null, notes: null, score: null, capped: false, ...extra });
const set = (id: string, log_id: string, block_id: string, movement: string, counts_toward: string, extra: Record<string, unknown> = {}) => ({
  id, log_id, block_id, movement, counts_toward, sets: 1, reps: 5, weight: null, weight_unit: 'lbs', set_number: 1, rpe: null,
  reps_completed: null, hold_seconds: null, quality: null, variation: null, scaling_note: null, faults_observed: null, completed: true, sort_order: 0, ...extra,
});

function tables(withCardio: boolean) {
  const base = programTables({ weeks: [[1, 1, 'written']] }, ['programming', 'ai_chat']);
  return {
    ...base,
    athlete_profiles: (base.athlete_profiles as Array<Record<string, unknown>>).map((p) => ({ ...p, skills: { strict_pull_ups: 'intermediate' } })),
    workout_logs: [log('old', 120), log('l1', 10), log('l2', 3)],
    workout_log_blocks: [
      block('b0', 'old', 'skills'), block('b1', 'l1', 'skills'), block('b2', 'l2', 'skills'),
      ...(withCardio ? [block('c1', 'l2', 'cardio', { cardio_modality: 'row', avg_power_watts: 212.4, avg_w_per_kg: 2.5, work_seconds: 600, joules: 127000, time_domain: 'medium' })] : []),
    ],
    workout_log_entries: [
      set('e0', 'old', 'b0', 'Strict Pull Up', 'strict_pull_ups', { reps: 9 }),
      set('e1', 'l1', 'b1', 'Strict Pull Up', 'strict_pull_ups', { sets: 3, reps: 4 }),
      set('e2', 'l2', 'b2', 'Strict Pull Up', 'strict_pull_ups', { reps: 6 }),
      // Marked not done: not logged work.
      set('e3', 'l2', 'b2', 'Strict Pull Up', 'strict_pull_ups', { reps: 30, completed: false, sort_order: 1 }),
      set('e4', 'l2', 'b2', 'L Sit', 'l_sit', { reps: null, hold_seconds: 20, sort_order: 2 }),
    ],
  };
}
const open = async (withCardio: boolean, functions?: Record<string, unknown>) =>
  openPage({ data: { userId: USER, tables: tables(withCardio), ...(functions ? { functions } : {}) } as never, path: '/training-log?view=analytics', route: '/training-log', element: (s) => <TrainingLogPage session={s} /> });
const tab = (page: Awaited<ReturnType<typeof open>>, name: string) => page.queryByText(name, { selector: 'button.tl-tab' });
const cards = (page: Awaited<ReturnType<typeof open>>) => [...page.container.querySelectorAll('.tl-movement-card')] as HTMLElement[];

describe('Training Log Skills tab', () => {
  it('shows the server\'s cards for the window: volume, best set, the profile rating, and the older day on All', async () => {
    const page = await open(false);
    fireEvent.click(await waitFor(() => tab(page, 'Skills') as HTMLElement));
    await waitFor(() => expect(cards(page).length).toBe(2), { timeout: 8000 });
    // 3×4 and a 6: 4 sets, 18 reps, best set 6. The 30 marked not done is not there.
    expect(cards(page)[0].textContent).toMatch(/^Strict Pull-Up2 days/);
    expect(cards(page)[0].textContent).toMatch(/4 sets · 18 reps · Best set 6 reps/);
    expect(cards(page)[1].textContent).toMatch(/^L-Sit1 day▼1 set · 20s total · Longest hold 20s/);
    fireEvent.click(cards(page)[0].querySelector('button') as HTMLElement);
    await waitFor(() => expect(cards(page)[0].textContent).toMatch(/Self-ratingStrictintermediate/));
    expect(cards(page)[0].textContent).toMatch(/Reps per session/);
    expect(cards(page)[0].textContent).toMatch(/3×4 · 12 reps/);
    fireEvent.click(page.getByRole('button', { name: 'All' }));
    await waitFor(() => expect(cards(page)[0].textContent).toMatch(/^Strict Pull-Up3 days.*Best set 9 reps/));
    expectNoCrash(page);
  });

  it('an answer that cannot be read says so: it is not shown as no skills data', async () => {
    const page = await open(false, { 'training-lifts': () => ({ error: 'read failed' }) });
    fireEvent.click(await waitFor(() => tab(page, 'Skills') as HTMLElement));
    await waitFor(() => expect(page.container.textContent).toMatch(/Your skills could not be loaded/), { timeout: 8000 });
    expect(page.container.textContent).not.toMatch(/No Skills Data/);
    expectNoCrash(page);
  });
});

describe('Training Log Cardio tab', () => {
  it('is offered when the server has cardio blocks, and shows them as the server wrote them', async () => {
    const page = await open(true);
    fireEvent.click(await waitFor(() => { const t = tab(page, 'Cardio'); expect(t).toBeTruthy(); return t as HTMLElement; }, { timeout: 8000 }));
    await waitFor(() => expect(cards(page).length).toBe(1));
    expect(cards(page)[0].textContent).toMatch(/RowBEST: 212 W1 session/);
    expect(cards(page)[0].textContent).toMatch(/212 W · 2\.50 W\/kg10:00medium127 kJ/);
    expectNoCrash(page);
  });

  it('is not offered to a member with no cardio blocks', async () => {
    const page = await open(false);
    await waitFor(() => expect(tab(page, 'Skills')).toBeTruthy(), { timeout: 8000 });
    await new Promise((r) => setTimeout(r, 300));
    expect(tab(page, 'Cardio')).toBeNull();
    expectNoCrash(page);
  });
});
