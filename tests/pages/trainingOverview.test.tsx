/**
 * Training Log Overview and add-training list: the figures are the server's
 * answer (training-overview). The tile counts sessions; the last 7 days come
 * with their heaviest strength set; a program day leaves the add-training
 * list once anything is logged on it.
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import TrainingLogPage from '../../src/pages/TrainingLogPage';
import { openPage, expectNoCrash, USER } from './harness';
import { programTables } from './fixtures';

const pad = (n: number) => String(n).padStart(2, '0');
const today = () => { const n = new Date(); return `${n.getFullYear()}-${pad(n.getMonth() + 1)}-${pad(n.getDate())}`; };

const open = (tables: Record<string, unknown[]>, path: string, functions?: Record<string, unknown>) => openPage({
  data: { userId: USER, tables, ...(functions ? { functions } : {}) } as never, path, route: '/training-log',
  element: (s) => <TrainingLogPage session={s} />,
});

describe('Training Log Overview', () => {
  it('the tile counts sessions, and the last 7 days show the heaviest logged strength set', async () => {
    const base = programTables({ weeks: [[1, 1, 'written']], loggedDays: [1, 2] }, ['programming', 'ai_chat']);
    const tables = {
      ...base,
      workout_logs: (base.workout_logs as Array<Record<string, unknown>>).map((l) => ({ ...l, workout_text: 'x', workout_type: 'other' })),
      workout_log_blocks: (base.workout_log_blocks as Array<Record<string, unknown>>).map((b) => ({ ...b, block_label: 'Block', block_text: 'For time: 21-15-9' })),
      workout_log_entries: [
        { id: 'e1', log_id: 'log-d1', block_id: 'lb-d1-1', movement: 'Back Squat', sets: 1, reps: 5, weight: 100, weight_unit: 'kg', set_number: 1, completed: true, sort_order: 0 },
        { id: 'e2', log_id: 'log-d2', block_id: 'lb-d2-1', movement: 'Deadlift', sets: 1, reps: 5, weight: 200, weight_unit: 'lbs', set_number: 1, completed: true, sort_order: 0 },
        // Heavier, but marked not done: it is not a logged set.
        { id: 'e3', log_id: 'log-d2', block_id: 'lb-d2-1', movement: 'Deadlift', sets: 1, reps: 5, weight: 400, weight_unit: 'lbs', set_number: 2, completed: false, sort_order: 1 },
      ],
      engine_workout_sessions: [{ id: 'es1', user_id: USER, date: today(), completed: true, program_day_number: 3, day_type: 'endurance' }],
    };
    const page = await open(tables, '/training-log?view=analytics');
    // Two program days and one Engine session: 3 sessions.
    await waitFor(() => expect(page.container.textContent).toMatch(/Total sessions\s*3/), { timeout: 8000 });
    expect(page.container.textContent).not.toContain('Total days trained');
    await waitFor(() => expect(page.container.textContent).toMatch(/Last 7 days\s*2 workouts/));
    // 100 kg is more than 200 lbs.
    expect(page.container.textContent).toMatch(/Top set: Back Squat\s*100kg/);
    expectNoCrash(page);
  });
});

describe('Training Log add-training list', () => {
  const cellOfToday = (page: Awaited<ReturnType<typeof open>>) =>
    [...page.container.querySelectorAll('.wc-cell')].find((c) => c.querySelector('.wc-cell-num')?.textContent === String(new Date().getDate())) as HTMLElement;
  const openAdd = async (page: Awaited<ReturnType<typeof open>>) => {
    await waitFor(() => expect(cellOfToday(page)).toBeTruthy(), { timeout: 8000 });
    fireEvent.click(cellOfToday(page));
    fireEvent.click(await waitFor(() => page.getByRole('button', { name: /Add training/ })));
  };

  it('a day with something logged, though never marked finished, is not offered; the other days are', async () => {
    const page = await open(programTables({ weeks: [[1, 1, 'written']], inProgressDay: 1 }, ['programming', 'ai_chat']), '/training-log');
    await openAdd(page);
    const sheet = await waitFor(() => { const s = page.container.querySelector('.day-sheet') as HTMLElement; expect(s.textContent).toMatch(/Wk 1 Day 2/); return s; });
    expect(sheet.textContent).toMatch(/Wk 1 Day 4/);
    expect(sheet.textContent).not.toMatch(/Wk 1 Day 1/);
    // What the day holds, from the written blocks.
    expect(sheet.textContent).toMatch(/Back Squat · 4 rounds: 5:00 on \/ 1:15 off/);
    expectNoCrash(page);
  });

  it('the list cannot be read: the page says so and does not say there is nothing left', async () => {
    const page = await open(programTables({ weeks: [[1, 1, 'written']] }, ['programming', 'ai_chat']), '/training-log', { 'training-overview': () => ({ error: 'read failed' }) });
    await openAdd(page);
    await waitFor(() => expect(page.container.querySelector('.day-sheet')?.textContent).toMatch(/could not be loaded/));
    expect(page.container.querySelector('.day-sheet')?.textContent).not.toMatch(/No schedulable days left/);
    expectNoCrash(page);
  });
});
