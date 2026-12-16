/**
 * The program page's Done badges and "x/N logged" headers follow the
 * day-trained rule, like "Days trained" (founder, 2026-12-13): a day counts
 * when work was logged in it, finished or not. A day finished with nothing
 * logged is not done; a day in progress with a metcon result is.
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import ProgramDetailPage from '../../src/pages/ProgramDetailPage';
import { openPage, expectNoCrash, USER } from './harness';
import { programTables, P } from './fixtures';

type Row = Record<string, unknown>;

const open = (tables: Record<string, Row[]>) =>
  openPage({
    data: { userId: USER, tables },
    path: `/programs/${P}`,
    route: '/programs/:id',
    element: (session) => <ProgramDetailPage session={session} />,
  });

const badge = (c: HTMLElement, day: number) => c.querySelector(`#day-m1w1d${day} .program-completed-badge`);

describe('program page: a day is done when work was logged', () => {
  it('v3: Done and the week count follow the logged work, not the log status', async () => {
    const tables = programTables({ weeks: [[1, 1, 'written']], loggedDays: [1, 2], inProgressDay: 3 }, ['programming']) as unknown as Record<string, Row[]>;
    tables.workout_log_blocks = tables.workout_log_blocks.map((b) => {
      // Day 1, finished: its strength block has three logged sets.
      if (b.id === 'lb-d1-1') return { ...b, workout_log_entries: [{ count: 3 }] };
      // Day 3, in progress: a metcon with a result.
      if (b.id === 'lb-ip') return { ...b, block_type: 'metcon', score: '7:45', workout_log_entries: [{ count: 0 }] };
      // Day 2, finished with nothing logged: no sets, and its metcons have
      // no result, no Rx tap and no effort.
      return { ...b, rx: false, rpe: null, workout_log_entries: [{ count: 0 }] };
    });
    const page = await open(tables);
    expectNoCrash(page);
    const text = page.container.textContent ?? '';
    expect(text).toMatch(/Days trained\s*2/);
    expect(text).toMatch(/2\/4 logged/);
    expect(badge(page.container, 1)).not.toBeNull();
    expect(badge(page.container, 2)).toBeNull();
    expect(badge(page.container, 3)).not.toBeNull();
    // Next is the first day with no training logged: the day marked finished
    // with nothing in it (founder, 2026-12-13).
    expect(page.container.querySelectorAll('.program-next-badge').length).toBe(1);
    expect(page.container.querySelector('#day-m1w1d2 .program-next-badge')).not.toBeNull();
  });

  it('an older program keeps no block total: a day in progress reads "In progress", never "1/0 blocks"', async () => {
    const tables = programTables({ weeks: [[1, 1, 'written']], inProgressDay: 2 }, ['programming']) as unknown as Record<string, Row[]>;
    tables.programs = tables.programs.map((p) => ({ ...p, program_version: 'v2' }));
    // One block saved, nothing in it yet.
    tables.workout_log_blocks = tables.workout_log_blocks.map((b) => ({ ...b, workout_log_entries: [{ count: 0 }] }));
    const page = await open(tables);
    expectNoCrash(page);
    await page.findAllByText(/Week 1/);
    const text = page.container.textContent ?? '';
    expect(text).not.toMatch(/\d+\/0 blocks/);
    expect(page.container.querySelector('#day-m1w1d2 .program-in-progress-badge')?.textContent).toBe('In progress');
  });

  it('a finished prose day (no saved blocks) on an older program is done', async () => {
    const tables = programTables({ weeks: [[1, 1, 'written']], loggedDays: [1] }, ['programming']) as unknown as Record<string, Row[]>;
    tables.programs = tables.programs.map((p) => ({ ...p, program_version: 'v2' }));
    tables.workout_log_blocks = [];
    const page = await open(tables);
    expectNoCrash(page);
    const text = page.container.textContent ?? '';
    expect(text).toMatch(/Days trained\s*1/);
    expect(text).toMatch(/1\/4 logged/);
  });
});
