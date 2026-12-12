/**
 * Four fixes from user testing of the profile and evaluation (2026-12-11).
 * Each test names the fault it covers.
 * Run: npm run test:pages
 */
import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, waitFor } from '@testing-library/react';
import HomePage from '../../src/pages/HomePage';
import ProgramsListPage from '../../src/pages/ProgramsListPage';
import AthletePage from '../../src/pages/AthletePage';
import { openPage, expectNoCrash, USER } from './harness';
import { programTables } from './fixtures';
import { evaluationStillRunning, fieldSitsUnderPill, EVALUATION_RUNNING_WINDOW_MS } from '../../src/lib/profileFormRules';

const FULL = {
  units: 'lbs', age: 51, height: 75, bodyweight: 225, gender: 'male',
  athletic_reviewed_at: '2026-12-01T00:00:00Z', t3_intro_seen_at: '2026-12-01T00:00:00Z',
  lifts: { back_squat: 405 }, skills: {}, conditioning: {},
};
const STEP3 = { days_per_week: 4, goal: 'Get stronger', injuries_constraints: 'None', equipment: { barbell: true } };
const NO_STEP3 = { days_per_week: null, goal: null, injuries_constraints: null, equipment: {} };

/** A Programming member with no program. */
const tables = (profile: Record<string, unknown>, evaluations: Record<string, unknown>[]) => {
  const base = programTables({ weeks: [] as never }, ['programming', 'ai_chat']);
  return {
    ...base, programs: [], program_workouts: [], program_month_skeletons: [], training_evaluations: [],
    profile_evaluations: evaluations,
    athlete_profiles: [{ user_id: USER, eval_credits_remaining: 0, ...FULL, ...profile }],
  };
};
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const done = { id: 'ev1', user_id: USER, status: 'complete', visible: true, month_number: 1, created_at: ago(86400000), analysis: 'ok' };
const failed = { id: 'ev2', user_id: USER, status: 'failed', visible: true, month_number: 1, created_at: ago(3600000), analysis: null };

const openHome = (profile: Record<string, unknown>, evaluations: Record<string, unknown>[]) =>
  openPage({ data: { userId: USER, tables: tables(profile, evaluations) }, path: '/', route: '/', element: (s) => <HomePage session={s} /> });
const openPrograms = (profile: Record<string, unknown>, evaluations: Record<string, unknown>[]) =>
  openPage({ data: { userId: USER, tables: tables(profile, evaluations) }, path: '/programs', route: '/programs', element: (s) => <ProgramsListPage session={s} /> });
const openProfile = (profile: Record<string, unknown>, evaluations: Record<string, unknown>[], functions?: Record<string, unknown>) =>
  openPage({ data: { userId: USER, tables: tables(profile, evaluations), functions }, path: '/profile', route: '/profile', element: (s) => <AthletePage session={s} /> });

describe('Home and Programs: only Generate is left (P1-12)', () => {
  it('Home, Steps 1-3 done and evaluated: says the profile is ready, not "tell us about your schedule"', async () => {
    const page = await openHome(STEP3, [done]);
    await waitFor(() => expect(page.getByText('Your profile is ready')).toBeTruthy());
    expect(page.getByText('One step left: hit Generate.')).toBeTruthy();
    expect(page.getByText(/Generate my program/)).toBeTruthy();
    expect(page.queryByText(/tell us about your schedule/)).toBeNull();
    expectNoCrash(page);
  });

  it('Home, Step 3 not filled in: the old wording stays', async () => {
    const page = await openHome(NO_STEP3, [done]);
    await waitFor(() => expect(page.getByText("Let's build it")).toBeTruthy());
    expect(page.getByText(/tell us about your schedule/)).toBeTruthy();
    expect(page.queryByText('Your profile is ready')).toBeNull();
    expectNoCrash(page);
  });

  it('Programs page: the same two wordings', async () => {
    const ready = await openPrograms(STEP3, [done]);
    await waitFor(() => expect(ready.getByText('Your profile is ready')).toBeTruthy());
    expect(ready.getByText(/Generate my program/)).toBeTruthy();
    expectNoCrash(ready);
    ready.unmount();
    const notYet = await openPrograms(NO_STEP3, [done]);
    await waitFor(() => expect(notYet.getByText("Let's build it")).toBeTruthy());
    expectNoCrash(notYet);
  });

  // Found while reading the code: a failed evaluation counted as an evaluation
  // on Home and Programs, though not on the profile page.
  it('an evaluation that failed is not an evaluation: neither page offers to build', async () => {
    const home = await openHome(STEP3, [failed]);
    expect(home.queryByText("Let's build it")).toBeNull();
    expect(home.queryByText('Your profile is ready')).toBeNull();
    expect(home.getByText(/Run my evaluation/)).toBeTruthy();
    expectNoCrash(home);
    home.unmount();
    const programs = await openPrograms(STEP3, [failed]);
    expect(programs.queryByText('Your profile is ready')).toBeNull();
    expect(programs.getByText('Go to Evaluation')).toBeTruthy();
    expectNoCrash(programs);
  });
});

describe('Install offer: a card on Home, nowhere else (P1-01)', () => {
  const offerInstall = () => act(() => { window.dispatchEvent(new Event('beforeinstallprompt')); });

  it('Home shows it inside the page, and the X removes it', async () => {
    localStorage.removeItem('pwa-install-dismissed');
    const page = await openHome(STEP3, [done]);
    offerInstall();
    const card = await waitFor(() => { const c = document.querySelector('.install-prompt'); expect(c).toBeTruthy(); return c!; });
    expect(card.textContent).toContain('Install GAINS');
    // In the page's own column, so it scrolls with the page and covers nothing.
    expect(card.closest('.page-body')).toBeTruthy();
    fireEvent.click(card.querySelector('.install-prompt-dismiss')!);
    expect(document.querySelector('.install-prompt')).toBeNull();
    localStorage.removeItem('pwa-install-dismissed');
    expectNoCrash(page);
  });

  it('the profile page does not show it', async () => {
    localStorage.removeItem('pwa-install-dismissed');
    const page = await openProfile(STEP3, [done]);
    offerInstall();
    await new Promise((r) => setTimeout(r, 50));
    expect(document.querySelector('.install-prompt')).toBeNull();
    expectNoCrash(page);
  });
});

describe('Profile: a field under the save pill is lifted clear (P1-05)', () => {
  it('the rule: only the bottom strip of the screen counts', () => {
    expect(fieldSitsUnderPill(800, 844)).toBe(true);
    expect(fieldSitsUnderPill(705, 844)).toBe(true);
    expect(fieldSitsUnderPill(700, 844)).toBe(false);
    expect(fieldSitsUnderPill(300, 844)).toBe(false);
  });

  it('tapping a field in that strip scrolls it to mid-screen; one higher up is left alone', async () => {
    const page = await openProfile(NO_STEP3, []);
    fireEvent.click(page.getByText('Basics'));
    const boxes = await waitFor(() => { const b = page.container.querySelectorAll<HTMLInputElement>('input[type="number"]'); expect(b.length).toBeGreaterThanOrEqual(2); return b; });
    const low = boxes[0]; const high = boxes[1];
    const scrolled = vi.fn();
    low.scrollIntoView = scrolled; high.scrollIntoView = scrolled;
    low.getBoundingClientRect = () => ({ bottom: window.innerHeight - 20 }) as DOMRect;
    high.getBoundingClientRect = () => ({ bottom: 200 }) as DOMRect;
    fireEvent.focus(high);
    expect(scrolled).not.toHaveBeenCalled();
    fireEvent.focus(low);
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(scrolled).toHaveBeenCalledWith({ block: 'center' });
    expectNoCrash(page);
  });
});

describe('Profile: an evaluation still being written (P1-07)', () => {
  it('the rule: unfinished and started in the last ten minutes', () => {
    const now = Date.parse('2026-12-11T12:00:00Z');
    expect(evaluationStillRunning('pending', '2026-12-11T11:59:30Z', now)).toBe(true);
    expect(evaluationStillRunning('processing', '2026-12-11T11:51:00Z', now)).toBe(true);
    expect(evaluationStillRunning('pending', new Date(now - EVALUATION_RUNNING_WINDOW_MS).toISOString(), now)).toBe(false);
    expect(evaluationStillRunning('complete', '2026-12-11T11:59:30Z', now)).toBe(false);
    expect(evaluationStillRunning('failed', '2026-12-11T11:59:30Z', now)).toBe(false);
    expect(evaluationStillRunning('pending', null, now)).toBe(false);
  });

  // The member tapped Run, left for 25 seconds and came back: the credit is
  // spent, nothing is finished, and the page said "You've used your free evaluation".
  it('coming back mid-run: the page says it is running, not "used", and Step 3 says when it opens', async () => {
    const running = { id: 'ev3', user_id: USER, status: 'processing', visible: true, month_number: 1, created_at: ago(25000), analysis: null };
    const page = await openProfile(NO_STEP3, [running], { 'profile-analysis-status': { status: 'processing', evaluation_id: 'ev3' } });
    await waitFor(() => expect(page.getByText('Running your evaluation…')).toBeTruthy());
    expect(page.queryByText("You've used your free evaluation")).toBeNull();
    expect(page.getByText('Opens when your evaluation is ready.')).toBeTruthy();
    expect(page.queryByText(/Run your evaluation first/)).toBeNull();
    expectNoCrash(page);
  }, 20000);

  it('a run that never finished, twenty minutes old: not shown as running', async () => {
    const dead = { id: 'ev4', user_id: USER, status: 'pending', visible: true, month_number: 1, created_at: ago(20 * 60000), analysis: null };
    const page = await openProfile(NO_STEP3, [dead]);
    expect(page.queryByText('Running your evaluation…')).toBeNull();
    expect(page.getByText("You've used your free evaluation")).toBeTruthy();
    expectNoCrash(page);
  });

  it('no unfinished run: the page opens as before', async () => {
    const page = await openProfile(STEP3, [done]);
    expect(page.queryByText('Running your evaluation…')).toBeNull();
    expect(page.getByText('Your evaluation is ready')).toBeTruthy();
    expectNoCrash(page);
  });
});
