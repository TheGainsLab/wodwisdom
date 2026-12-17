/**
 * The day page collects; the server works out (stage 4b-1, 2026-12-16).
 *
 * A save carries what the member typed and tapped and no figure of the
 * page's own: no percentile, tier, benchmark or time domain, no block Rx flag
 * or effort worked out from the sets. What the page then shows is the save's
 * answer. And logging is off until the day's log has been read.
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import DayPage from '../../src/pages/DayPage';
import { openPage, expectNoCrash, USER } from './harness';
import { programTables } from './fixtures';
import { dayLogOf } from './dayLog';

type Body = { block: Record<string, unknown> & { entries: Array<Record<string, unknown>> } };
const tables = () => programTables({ weeks: [[1, 1, 'written'], [1, 2, 'outline']] }, ['programming', 'ai_chat']);
const open = (functions: Record<string, unknown>, t = tables()) =>
  openPage({ data: { userId: USER, tables: t, functions }, path: '/day/m1w1d1', route: '/day/:workoutId', element: (s) => <DayPage session={s} /> });

describe('program day: the save carries what was entered, and the page shows the answer', () => {
  it('a strength block: each set says what was tapped; no Rx flag or effort is worked out by the page', async () => {
    const sent: Body[] = [];
    const t = tables();
    const page = await open({
      'save-workout-block': (body: Body) => {
        sent.push(body);
        // The server's answer: the block is saved and logged.
        const state = dayLogOf({
          ...t,
          workout_logs: [{ id: 'new-log', user_id: USER, source_id: 'm1w1d1', status: 'in_progress', created_at: '2026-12-16T00:00:00Z' }],
          workout_log_blocks: [{ id: 'b', log_id: 'new-log', sort_order: body.block.sort_order, block_type: 'strength', rx: true, rpe: 7, notes: null, score: null, capped: false }],
          workout_log_entries: body.block.entries.map((e, i) => ({ ...e, id: `e${i}`, block_id: 'b', log_id: 'new-log' })),
        } as never, USER, 'm1w1d1');
        return { log_id: 'new-log', block_id: 'b', auto_completed: false, blocks: state.blocks, day: state.day };
      },
    }, t);
    expect(document.querySelector('.day-progress-card')).toBeNull();
    fireEvent.click(page.getAllByRole('button', { name: 'Log block' })[0]);
    fireEvent.click(await waitFor(() => page.getAllByRole('button', { name: 'Rx' })[0]));
    fireEvent.click(page.getAllByRole('button', { name: 'Raise RPE' })[0]);
    fireEvent.click(page.getAllByRole('button', { name: 'Save block' })[0]);
    await waitFor(() => expect(sent.length).toBe(1));
    // The date trained is the server's to work out: the page sends none.
    expect(sent[0]).not.toHaveProperty('workout_date');
    const block = sent[0].block;
    expect(block.type).toBe('strength');
    expect(block.entries.length).toBeGreaterThan(0);
    for (const e of block.entries) expect([e.claim, e.rpe]).toEqual(['rx', 7]);
    for (const figure of ['rx', 'rpe', 'percentile', 'performance_tier', 'median_benchmark', 'excellent_benchmark', 'time_domain', 'cardio_work_seconds']) {
      expect(block, `the page sent its own ${figure}`).not.toHaveProperty(figure);
    }
    // The card is the server's answer, word for word.
    await waitFor(() => expect(document.querySelector('.day-progress-card')?.textContent).toMatch(/1 of 3 blocks logged\. Still to log: Metcon, Metcon\./));
    expectNoCrash(page);
  });

  it('a metcon: the result goes as typed, with no score of the page\'s own', async () => {
    const sent: Body[] = [];
    const page = await open({ 'save-workout-block': (body: Body) => { sent.push(body); return { error: 'not saved in this test' }; } });
    for (const b of page.getAllByRole('button', { name: 'Log block' })) fireEvent.click(b);
    fireEvent.change(await waitFor(() => page.getByPlaceholderText('e.g. 5+18')), { target: { value: '5 + 12' } });
    for (const b of page.getAllByRole('button', { name: 'Save block' }) as HTMLButtonElement[]) if (!b.disabled) fireEvent.click(b);
    await waitFor(() => expect(sent.length).toBe(1));
    const block = sent[0].block;
    expect([block.type, block.score, block.capped]).toEqual(['metcon', '5+12', false]);
    for (const figure of ['percentile', 'performance_tier', 'median_benchmark', 'excellent_benchmark', 'time_domain']) {
      expect(block, `the page sent its own ${figure}`).not.toHaveProperty(figure);
    }
    // The save did not go through: nothing is shown as logged.
    await waitFor(() => expect(page.container.textContent).toMatch(/Couldn't save/));
    expect(document.querySelector('.day-progress-card')).toBeNull();
    expectNoCrash(page);
  });

  it('the day\'s log could not be read: the page says so, logging is off, and Try again reads it', async () => {
    let answers = 0;
    const t = tables();
    const page = await open({ 'day-log': () => (answers++ === 0 ? { error: 'read failed' } : dayLogOf(t as never, USER, 'm1w1d1')) }, t);
    await waitFor(() => expect(page.container.textContent).toMatch(/We couldn't load what you've logged for this day, so logging is off for now\./));
    expect(page.queryAllByRole('button', { name: 'Log block' })).toEqual([]);
    fireEvent.click(page.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(page.getAllByRole('button', { name: 'Log block' }).length).toBeGreaterThan(0));
    expect(page.container.textContent).not.toMatch(/couldn't load what you've logged/);
    expectNoCrash(page);
  });
});
