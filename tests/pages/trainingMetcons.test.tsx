/**
 * Training Log Metcons tab: the figures are the server's answer
 * (training-lifts, want "metcons"). The page works nothing out and calls no
 * database function for the heat map.
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import TrainingLogPage from '../../src/pages/TrainingLogPage';
import { openPage, expectNoCrash, USER } from './harness';
import { programTables } from './fixtures';

const day = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const log = (id: string, ago: number) => ({ id, user_id: USER, source_type: 'program', source_id: 'm1w1d1', status: 'completed', workout_date: day(ago), created_at: new Date(Date.now() - ago * 86400000).toISOString(), workout_text: 'x', workout_type: 'metcon' });
const block = (id: string, log_id: string, extra: Record<string, unknown> = {}) => ({
  id, log_id, sort_order: 1, block_type: 'metcon', block_label: 'Metcon', block_text: `text of ${id}`, rx: false, rpe: null, notes: null, score: '5:00', capped: false,
  percentile: null, time_domain: 'short', ...extra,
});
const line = (id: string, log_id: string, block_id: string, movement: string, extra: Record<string, unknown> = {}) => ({ id, log_id, block_id, movement, completed: true, sort_order: 0, ...extra });

function tables() {
  const base = programTables({ weeks: [[1, 1, 'written']] }, ['programming', 'ai_chat']);
  return {
    ...base,
    movements: [{ canonical_name: 'thruster', display_name: 'Thruster' }],
    workout_logs: [log('l1', 10), log('l2', 3)],
    workout_log_blocks: [
      block('m1', 'l1', { rx: true, percentile: 40, avg_power_watts: 200, avg_w_per_kg: 2.5, joules: 60000 }),
      block('m2', 'l2', { score: '7:30', percentile: 70, avg_power_watts: 300, avg_w_per_kg: 3.5, joules: 90000, work_seconds: 240 }),
      // Saved with nothing done: not a completed metcon.
      block('m3', 'l2', { score: null, sort_order: 2 }),
    ],
    workout_log_entries: [
      line('e1', 'l1', 'm1', 'Thrusters'), line('e2', 'l1', 'm1', 'Thrusters', { sort_order: 1 }),
      line('e3', 'l2', 'm2', 'Thruster'),
      line('e4', 'l2', 'm3', 'Thruster'),
    ],
  };
}
const open = async (functions?: Record<string, unknown>) =>
  openPage({ data: { userId: USER, tables: tables(), ...(functions ? { functions } : {}) } as never, path: '/training-log?view=analytics', route: '/training-log', element: (s) => <TrainingLogPage session={s} /> });
const tab = (page: Awaited<ReturnType<typeof open>>, name: string) => page.queryByText(name, { selector: 'button.tl-tab' });

describe('Training Log Metcons tab', () => {
  it('shows the server\'s count, Rx count, stored watts per kilo, and a heat map that counts each metcon once', async () => {
    const page = await open();
    fireEvent.click(await waitFor(() => tab(page, 'Metcons') as HTMLElement));
    await waitFor(() => expect(page.container.textContent).toMatch(/MetCons completed/), { timeout: 8000 });
    const text = () => page.container.textContent ?? '';
    // Two done, one as written; the average of the stored 2.5 and 3.5.
    expect(text()).toMatch(/MetCons completed2/);
    expect(text()).toMatch(/1 Rx/);
    expect(text()).toMatch(/3\.00 W\/kg/);
    expect(text()).toMatch(/2 scored/);
    // History: newest first, with the stored figure; the empty one is not listed.
    expect(text().indexOf('text of m2')).toBeGreaterThan(-1);
    expect(text().indexOf('text of m2')).toBeLessThan(text().indexOf('text of m1'));
    expect(text()).not.toMatch(/text of m3/);
    expect(text()).toMatch(/2\.50 W\/kg/);
    // Heat map: Thruster was written twice in one metcon and is counted once for it.
    fireEvent.click(page.getByText('Heatmap (Movement × Time Domain)'));
    await waitFor(() => expect(text()).toMatch(/Thruster552x/));
    expectNoCrash(page);
  });

  it('an answer that cannot be read says so: it is not shown as no metcons', async () => {
    const page = await open({ 'training-lifts': () => ({ error: 'read failed' }) });
    fireEvent.click(await waitFor(() => tab(page, 'Metcons') as HTMLElement));
    await waitFor(() => expect(page.container.textContent).toMatch(/Your metcons could not be loaded/), { timeout: 8000 });
    expect(page.container.textContent).not.toMatch(/No metcons logged yet/);
    expectNoCrash(page);
  });
});
