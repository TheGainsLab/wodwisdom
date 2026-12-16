/**
 * Where a member stands in a program comes from the server (stage 4a).
 *
 * The program page, the day page and Home used to work out, each for itself,
 * which days are trained, the next day, the week numbers, "x/N logged", the
 * in-progress badges and when the next week arrives. The server's
 * program-position function works them out once and the pages draw it. Every
 * page shows the one running week number: month 2's first week is week 5.
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import ProgramDetailPage from '../../src/pages/ProgramDetailPage';
import DayPage from '../../src/pages/DayPage';
import HomePage from '../../src/pages/HomePage';
import { openPage, expectNoCrash, USER } from './harness';
import { programTables, P, type ProgramShape } from './fixtures';
import { programPosition } from './programPosition';

const FEATURES = ['programming', 'ai_chat', 'nutrition'];
const MONTH_TWO: ProgramShape = {
  weeks: [[1, 1, 'written'], [1, 2, 'written'], [1, 3, 'written'], [1, 4, 'written'], [2, 1, 'written'], [2, 2, 'outline'], [2, 3, 'outline'], [2, 4, 'outline']],
  loggedDays: [1, 2], inProgressDay: 3,
};
const programPage = (tables: ReturnType<typeof programTables>, functions?: Record<string, unknown>) =>
  openPage({ data: { userId: USER, tables, functions }, path: `/programs/${P}`, route: '/programs/:id', element: (s) => <ProgramDetailPage session={s} /> });

describe('Program position, from the server', () => {
  it('the program page draws what the server sent, not its own count of the logs', async () => {
    const tables = programTables(MONTH_TWO, FEATURES);
    // The server's answer for these rows, with its figures changed: the page must show the changed ones.
    const answer = programPosition(tables, USER)({ program_id: P }).position;
    answer.days_trained = 41;
    answer.months[0].logged_line = '9/16 logged';
    answer.weeks[0].status_line = '7/4 logged';
    answer.days.m1w1d3.in_progress = { log_id: 'log-ip', badge: '5/9 blocks' };
    const page = await programPage(tables, { 'program-position': { position: answer } });
    expectNoCrash(page);
    expect(page.container.querySelector('.program-progress-count')?.textContent).toBe('41');
    // Month 1 and week 1 opened by themselves: they hold the next day.
    expect(page.container.textContent).toContain('9/16 logged');
    expect(page.container.textContent).toContain('7/4 logged');
    expect(page.container.querySelector('.program-in-progress-badge')?.textContent).toBe('5/9 blocks');
  });

  it('the program page: counts, badges, the next day and the arrival sentence, for real rows', async () => {
    const page = await programPage(programTables(MONTH_TWO, FEATURES));
    expectNoCrash(page);
    // Days 1 and 2 have sets logged; day 3 is in progress with a set logged, so it is trained too.
    expect(page.container.querySelector('.program-progress-count')?.textContent).toBe('3');
    // The week holding the next day (week 1, day 4) opened by itself.
    const next = page.container.querySelector('.program-next-badge')!.closest('.program-day-row')!;
    expect(next.id).toBe('day-m1w1d4');
    expect(page.container.querySelectorAll('.program-completed-badge').length).toBe(3);
    expect(page.container.textContent).toContain('3/4 logged');
    expect(page.container.textContent).toContain('3/16 logged');
    // Month 2's weeks carry the running number; the unwritten ones say when they arrive.
    fireEvent.click(page.getByText('Month 2'));
    expect(page.getByText('Week 5')).toBeTruthy();
    fireEvent.click(page.getByText('Week 6'));
    expect(page.container.textContent).toMatch(/Tentative\. Written when you've logged every day of week 5, or on \w+ \d+ at the latest\./);
  });

  it('the program page says so when the position could not be read, and shows no figures of its own', async () => {
    const page = await programPage(programTables(MONTH_TWO, FEATURES), { 'program-position': null });
    expectNoCrash(page);
    expect(page.getByText("We couldn't load your program.")).toBeTruthy();
    expect(page.container.textContent).not.toContain('Days trained');
    expect(page.container.textContent).not.toContain('logged');
  });

  it('the day page is titled with the running week: month 2, week 1 is week 5', async () => {
    const page = await openPage({
      data: { userId: USER, tables: programTables(MONTH_TWO, FEATURES) },
      path: '/day/m2w1d2', route: '/day/:workoutId', element: (s) => <DayPage session={s} />,
    });
    expectNoCrash(page);
    await waitFor(() => expect(page.container.querySelector('.page-header h1')?.textContent).toMatch(/ · Mo 2 Wk 5 Day 2$/));
  });

  it('Home names the next day with the running week', async () => {
    const shape: ProgramShape = { weeks: [[2, 1, 'written'], [2, 2, 'outline']] };
    const tables = programTables(shape, FEATURES);
    // Month 1 exists and is behind them: the program spans two months.
    tables.programs = tables.programs.map((p) => ({ ...p, generated_months: 2 }));
    const page = await openPage({ data: { userId: USER, tables }, path: '/', route: '/', element: (s) => <HomePage session={s} /> });
    await waitFor(() => expect(page.getByText('Next up: Month 2 · Week 5 · Day 1')).toBeTruthy(), { timeout: 8000 });
    expectNoCrash(page);
  });
});
