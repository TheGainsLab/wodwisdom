/**
 * Training Log calendar: the dates marked, and each session's label, are the
 * server's answer (training-calendar). A session is "Done" only when every
 * counted block of its written day has work logged; one with no written day
 * to compare with is "Logged"; an outside activity has its own mark.
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import TrainingLogPage from '../../src/pages/TrainingLogPage';
import { openPage, expectNoCrash, USER } from './harness';
import { programTables } from './fixtures';

const pad = (n: number) => String(n).padStart(2, '0');
/** A date in the current month, so its cell is on the first screen. */
const day = (d: number) => { const n = new Date(); return `${n.getFullYear()}-${pad(n.getMonth() + 1)}-${pad(d)}`; };

function tables(opts: { sourceId: string; metconDone: boolean }) {
  const base = programTables({ weeks: [[1, 1, 'written']] }, ['programming', 'ai_chat']);
  const written = (base.program_blocks_v2 as Array<{ program_workout_id: string; block_type: string; sort_order: number }>)
    .filter((b) => b.program_workout_id === 'm1w1d1' && !['warm-up', 'mobility', 'cool-down', 'active-recovery'].includes(b.block_type));
  // One saved block per counted written block; every block but the metcon has a set.
  const blocks = written.map((w) => ({
    id: `sb${w.sort_order}`, log_id: 'log1', sort_order: w.sort_order, block_type: w.block_type, rx: null, rpe: null, notes: null,
    score: w.block_type === 'metcon' && opts.metconDone ? '9:49' : null, capped: false, block_label: w.block_type, block_text: 'For time: 21-15-9',
  }));
  return {
    ...base,
    // Stored as finished whether or not every block was done.
    workout_logs: [{ id: 'log1', user_id: USER, source_type: 'program', source_id: opts.sourceId, status: 'completed', workout_date: day(2), created_at: `${day(2)}T10:00:00Z`, workout_text: 'x', workout_type: 'other' }],
    workout_log_blocks: blocks,
    workout_log_entries: blocks.filter((b) => b.block_type !== 'metcon').map((b, i) => ({
      id: `e${i}`, log_id: 'log1', block_id: b.id, movement: 'Back Squat', sets: 1, reps: 5, weight: 100, weight_unit: 'lbs', set_number: 1, completed: true, sort_order: 0,
    })),
    athlete_activities: [{ id: 'act1', user_id: USER, date: day(1), activity_type: 'run', duration_minutes: 30, workout_type: 'other', parsed: null, score: null, rpe: null, image_path: null }],
  };
}
const open = (t: ReturnType<typeof tables>, functions?: Record<string, unknown>) => openPage({
  data: { userId: USER, tables: t, ...(functions ? { functions } : {}) } as never, path: '/training-log', route: '/training-log',
  element: (s) => <TrainingLogPage session={s} />,
});
const cell = (page: Awaited<ReturnType<typeof open>>, d: number) =>
  [...page.container.querySelectorAll('.wc-cell')].find((c) => c.querySelector('.wc-cell-num')?.textContent === String(d)) as HTMLElement;

describe('Training Log calendar', () => {
  it('every counted block logged: the date is trained and the session says Done', async () => {
    const page = await open(tables({ sourceId: 'm1w1d1', metconDone: true }));
    await waitFor(() => expect(cell(page, 2).className).toMatch(/wc-cell--trained/), { timeout: 4000 });
    fireEvent.click(cell(page, 2));
    await waitFor(() => expect(page.container.querySelector('.day-sheet')?.textContent).toMatch(/Done/));
    expect(page.container.querySelector('.day-sheet')?.textContent).not.toMatch(/In progress/);
    expectNoCrash(page);
  });

  it('a block left with nothing logged: the session says In progress, though it was stored as finished', async () => {
    const page = await open(tables({ sourceId: 'm1w1d1', metconDone: false }));
    await waitFor(() => expect(cell(page, 2).className).toMatch(/wc-cell--trained/), { timeout: 4000 });
    fireEvent.click(cell(page, 2));
    await waitFor(() => expect(page.container.querySelector('.day-sheet')?.textContent).toMatch(/In progress/));
    expectNoCrash(page);
  });

  it('no written day to compare with: the session says Logged and is view only', async () => {
    const page = await open(tables({ sourceId: 'a-day-that-is-gone', metconDone: true }));
    await waitFor(() => expect(cell(page, 2).className).toMatch(/wc-cell--trained/), { timeout: 4000 });
    fireEvent.click(cell(page, 2));
    const sheet = await waitFor(() => { const s = page.container.querySelector('.day-sheet'); expect(s?.textContent).toMatch(/Logged/); return s as HTMLElement; });
    expect(sheet.textContent).toMatch(/View only/);
    expect(sheet.textContent).not.toMatch(/Done|In progress/);
    expectNoCrash(page);
  });

  it('an outside activity has its own mark and is not shown as trained', async () => {
    const page = await open(tables({ sourceId: 'm1w1d1', metconDone: true }));
    await waitFor(() => expect(cell(page, 1).className).toMatch(/wc-cell--outside/), { timeout: 4000 });
    expect(cell(page, 1).className).not.toMatch(/wc-cell--trained|wc-cell--both/);
    expect(cell(page, 1).getAttribute('title')).toBe('Outside activity');
    expectNoCrash(page);
  });

  it('the calendar cannot be read: nothing is marked, and the page says so', async () => {
    const page = await open(tables({ sourceId: 'm1w1d1', metconDone: true }), { 'training-calendar': () => ({ error: 'read failed' }) });
    await waitFor(() => expect(page.container.textContent).toMatch(/The calendar could not be loaded/), { timeout: 4000 });
    expect(page.container.querySelector('.wc-cell--trained')).toBeNull();
    expect(page.container.querySelector('.wc-cell--outside')).toBeNull();
    expectNoCrash(page);
  });
});
