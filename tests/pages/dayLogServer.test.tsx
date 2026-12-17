/**
 * The day page collects; the server works out (stage 4b-1, 2026-12-16).
 *
 * A save carries what the member typed and tapped and no figure of the
 * page's own: no sets built from the plan (an Rx tap is sent as a tap, and
 * the save builds the sets; 2026-12-17), no percentile, tier, benchmark or time domain, no block Rx flag
 * or effort worked out from the sets. What the page then shows is the save's
 * answer. And logging is off until the day's log has been read.
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import DayPage from '../../src/pages/DayPage';
import { openPage, expectNoCrash, USER } from './harness';
import { programTables } from './fixtures';
import { dayLogOf, setsOf } from './dayLog';

type Body = { block: Record<string, unknown> & { sort_order: number; movements: Array<Record<string, unknown>> } };
const tables = () => programTables({ weeks: [[1, 1, 'written'], [1, 2, 'outline']] }, ['programming', 'ai_chat']);
const open = (functions: Record<string, unknown>, t = tables()) =>
  openPage({ data: { userId: USER, tables: t, functions }, path: '/day/m1w1d1', route: '/day/:workoutId', element: (s) => <DayPage session={s} /> });

describe('program day: the save carries what was entered, and the page shows the answer', () => {
  it('a strength block: the page sends the tap, not sets; no Rx flag or effort is worked out by the page', async () => {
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
          workout_log_entries: setsOf(t as never, 'm1w1d1', body.block as never).map((e, i) => ({ ...e, id: `e${i}`, block_id: 'b', log_id: 'new-log' })),
        } as never, USER, 'm1w1d1');
        return { log_id: 'new-log', block_id: 'b', auto_completed: false, blocks: state.blocks, forms: state.forms, ticks: state.ticks, day: state.day };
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
    // The day's text and the block's label, text, scheme and cap are read
    // from the written day by the save: the page sends none.
    for (const built of ['workout_text', 'workout_type']) expect(sent[0], `the page sent its own ${built}`).not.toHaveProperty(built);
    for (const built of ['label', 'text', 'block_scheme', 'time_cap_seconds']) expect(sent[0].block, `the page sent its own ${built}`).not.toHaveProperty(built);
    const block = sent[0].block;
    expect(block.type).toBe('strength');
    // The tap for each written movement, by its id. No sets: the save builds them.
    expect(block.movements.length).toBeGreaterThan(0);
    for (const m of block.movements) {
      expect([typeof m.movement_id, m.claim, m.rpe, m.rows]).toEqual(['string', 'rx', 7, null]);
      for (const worked of ['movement', 'reps', 'weight', 'set_number', 'prescribed_reps']) expect(m, `the page sent its own ${worked}`).not.toHaveProperty(worked);
    }
    for (const figure of ['entries', 'rx', 'rpe', 'percentile', 'performance_tier', 'median_benchmark', 'excellent_benchmark', 'time_domain', 'cardio_work_seconds']) {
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
    for (const figure of ['entries', 'rx', 'percentile', 'performance_tier', 'median_benchmark', 'excellent_benchmark', 'time_domain']) {
      expect(block, `the page sent its own ${figure}`).not.toHaveProperty(figure);
    }
    // No tap was made, so none is sent; each movement goes by its id.
    expect(block.claim).toBeNull();
    for (const m of block.movements) expect(typeof m.movement_id).toBe('string');
    // The save did not go through: nothing is shown as logged.
    await waitFor(() => expect(page.container.textContent).toMatch(/Couldn't save/));
    expect(document.querySelector('.day-progress-card')).toBeNull();
    expectNoCrash(page);
  });

  it('a saved block reopens as the server\'s form says, not by the page comparing sets with the plan', async () => {
    const t = tables();
    const strength = (t.program_blocks_v2 as Array<Record<string, unknown>>).find((b) => b.program_workout_id === 'm1w1d1' && b.block_type === 'strength')!;
    const sets = setsOf(t as never, 'm1w1d1', {
      sort_order: strength.sort_order as number,
      movements: (t.program_movements_v2 as Array<Record<string, unknown>>).filter((m) => m.block_id === strength.id).map((m) => ({ movement_id: m.id as string, claim: 'rx' })),
    });
    expect(sets.length).toBeGreaterThan(0);
    // Saved equal to the plan, and stored as Modify: the stored tap is shown.
    const saved = {
      ...t,
      workout_logs: [{ id: 'log', user_id: USER, source_id: 'm1w1d1', status: 'in_progress', created_at: '2026-12-16T00:00:00Z' }],
      workout_log_blocks: [{ id: 'b', log_id: 'log', sort_order: strength.sort_order, block_type: 'strength', rx: false, rpe: null, notes: null, score: null, capped: false }],
      workout_log_entries: sets.map((e, i) => ({ ...e, claim: 'mod', id: `e${i}`, block_id: 'b', log_id: 'log' })),
    };
    const sent: Body[] = [];
    const page = await open({ 'save-workout-block': (body: Body) => { sent.push(body); return { error: 'This block has changed', code: 'BLOCK_CHANGED' }; } }, saved as never);
    fireEvent.click(await waitFor(() => page.getByRole('button', { name: /Show logged Strength block/i })));
    fireEvent.click(await waitFor(() => page.getByRole('button', { name: 'Edit log' })));
    fireEvent.click(page.getAllByRole('button', { name: 'Save block' })[0]);
    await waitFor(() => expect(sent.length).toBe(1));
    for (const m of sent[0].block.movements) expect(m.claim).toBe('mod');
    // The save refused a block that is no longer written as shown: the page says which.
    await waitFor(() => expect(page.container.textContent).toMatch(/This block has changed since the page loaded\. Reload the page and log it again\./));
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
