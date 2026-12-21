/**
 * Getting to today's workout (2026-12-11).
 *
 * Found by walking the app as a new member: Home said "Pick up your program"
 * and opened the list of programs, five taps from the day; the program page
 * opened with every week closed and nothing marking where they were; and
 * "No — I'm ready" closed its card without starting the build.
 *
 * The next day is the first written day with no training logged (founder).
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import HomePage from '../../src/pages/HomePage';
import ProgramDetailPage from '../../src/pages/ProgramDetailPage';
import AthletePage from '../../src/pages/AthletePage';
import ErrorBoundary from '../../src/components/ErrorBoundary';
import { EntitlementsProvider } from '../../src/hooks/useEntitlements';
import { fakeSupabase } from './fakeSupabase';
import { holder } from './holder';
import { openPage, expectNoCrash, USER } from './harness';
import { programTables, P, type ProgramShape } from './fixtures';
import { programPosition } from './programPosition';
import { accountStatusWithSteps } from './profileSteps';

let at = '';
function Where() { at = useLocation().pathname; return null; }

async function home(shape: ProgramShape) {
  const tables = programTables(shape, ['programming', 'ai_chat', 'nutrition']);
  holder.fake = fakeSupabase({ userId: USER, tables, functions: { 'program-position': programPosition(tables, USER), 'account-status': accountStatusWithSteps(tables, USER, undefined) } });
  const view = render(
    <MemoryRouter initialEntries={['/']}>
      <EntitlementsProvider userId={USER}>
        <ErrorBoundary>
          <Where />
          <Routes>
            <Route path="/" element={<HomePage session={holder.fake.session as never} />} />
            <Route path="*" element={<div>navigated away</div>} />
          </Routes>
        </ErrorBoundary>
      </EntitlementsProvider>
    </MemoryRouter>,
  );
  await waitFor(() => expect(view.container.textContent).toMatch(/Next up:|You're up to date/), { timeout: 8000 });
  return view;
}

describe('Home: the next program day, one tap away', () => {
  it('a new program: Week 1 Day 1, what is in it, and the button opens the day', async () => {
    const view = await home({ weeks: [[1, 1, 'written'], [1, 2, 'outline']] });
    expect(view.getByText('Next up: Week 1 · Day 1')).toBeTruthy();
    expect(view.getByText('Back Squat · 4 rounds: 5:00 on / 1:15 off')).toBeTruthy();
    expect(view.queryByText(/Pick up your program/)).toBeNull();
    fireEvent.click(view.getByText('Open the workout'));
    await waitFor(() => expect(at).toBe('/day/m1w1d1'));
  });

  it('a day with anything logged is behind them: finished or part-logged, the next one is up', async () => {
    const view = await home({ weeks: [[1, 1, 'written'], [1, 2, 'outline']], loggedDays: [1], inProgressDay: 2 });
    expect(view.getByText('Next up: Week 1 · Day 3')).toBeTruthy();
    fireEvent.click(view.getByText('See the whole program'));
    await waitFor(() => expect(at).toBe(`/programs/${P}`));
  });

  it('every written day trained: says so and opens the program, not a day', async () => {
    const view = await home({ weeks: [[1, 1, 'written'], [1, 2, 'outline']], loggedDays: [1, 2, 3, 4] });
    expect(view.getByText("You're up to date")).toBeTruthy();
    expect(view.queryByText(/Next up:/)).toBeNull();
    fireEvent.click(view.getByText('Open my program'));
    await waitFor(() => expect(at).toBe(`/programs/${P}`));
  });
});

describe('Program page: where they are', () => {
  const open = (shape: ProgramShape, profile: Record<string, unknown> = {}) => {
    const tables = programTables(shape, ['programming', 'ai_chat', 'nutrition']);
    tables.athlete_profiles = tables.athlete_profiles.map((p) => ({ ...p, ...profile }));
    return openPage({ data: { userId: USER, tables }, path: `/programs/${P}`, route: '/programs/:id', element: (s) => <ProgramDetailPage session={s} /> });
  };

  it('the week holding the next day opens by itself and the day is marked Next', async () => {
    const page = await open({ weeks: [[1, 1, 'written'], [1, 2, 'written'], [1, 3, 'outline']], loggedDays: [1, 2, 3, 4] }, { program_intro_seen_at: new Date().toISOString() });
    await waitFor(() => expect(page.container.querySelectorAll('.program-next-badge').length).toBe(1), { timeout: 8000 });
    const row = page.container.querySelector('.program-next-badge')!.closest('.program-day-row')!;
    expect(row.id).toBe('day-m1w2d1');
    // Week 2 is open (its days are on the page); week 1, all trained, stayed closed.
    expect(page.container.querySelector('#day-m1w2d4')).toBeTruthy();
    expect(page.container.querySelector('#day-m1w1d1')).toBeNull();
    expectNoCrash(page);
  });
});

describe('Profile: "No — I\'m ready" starts the build', () => {
  it('one tap on it sends the request; the member is not left to find Generate again', async () => {
    const base = programTables({ weeks: [] as never }, ['programming', 'ai_chat', 'nutrition']);
    const page = await openPage({
      data: { userId: USER, tables: {
        ...base, programs: [], program_workouts: [], program_month_skeletons: [],
        // All three steps complete and an evaluation on file: ready to generate.
        athlete_profiles: base.athlete_profiles.map((p) => ({ ...p, units: 'lbs', age: 34, height: 70, bodyweight: 185, gender: 'male', athletic_reviewed_at: new Date().toISOString(), equipment: { barbell: true, rower: true } })),
      } },
      path: '/profile', route: '/profile', element: (s) => <AthletePage session={s} />,
    });
    const sent: string[] = [];
    page.fake.client.functions.invoke = ((name: string) => { sent.push(name); return Promise.resolve({ data: { job_id: 'j1' }, error: null }); }) as never;
    const generate = await waitFor(() => page.getByText(/^Generate Program/).closest('button') as HTMLButtonElement, { timeout: 8000 });
    expect(generate.disabled, 'this member should be ready to generate').toBe(false);
    fireEvent.click(generate);
    await waitFor(() => expect(page.getByText('Anything else you want to tell us?')).toBeTruthy());
    expect(sent.filter((n) => n === 'generate-program-v3')).toEqual([]);
    fireEvent.click(page.getByText(/No — I.m ready/));
    await waitFor(() => expect(sent.filter((n) => n === 'generate-program-v3').length).toBe(1), { timeout: 4000 });
    expect(page.queryByText('Anything else you want to tell us?')).toBeNull();
  });
});
