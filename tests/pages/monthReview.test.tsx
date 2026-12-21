/**
 * The month in review (2026-12-08): code only, what the member logged in one
 * finished month. Every list starts closed, shows its first six and offers
 * the rest; what was not logged is not shown.
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { fireEvent } from '@testing-library/react';
import MonthReviewPage from '../../src/pages/MonthReviewPage';
import AthletePage from '../../src/pages/AthletePage';
import { openPage, expectNoCrash, USER, access } from './harness';
import type { EngineReview, ProgramReview } from '../../src/lib/monthReview';

const lift = (name: string, n: number) => ({
  name, total: null,
  sessions: Array.from({ length: n }, (_, i) => ({ date: `2026-11-0${i + 2}`, lines: [{ what: '5×5', weight: '225 lbs', pct: '76% of max' }], effort: 7, note: i === 0 ? 'Lost brace' : null })),
});

const PROGRAM: ProgramReview = {
  month: 1, from: '2026-11-02', to: '2026-11-29',
  attendance: { trained: 3, written: 4, weeks: [{ week: 1, days: [{ day: 1, trained: true }, { day: 2, trained: true }] }, { week: 2, days: [{ day: 1, trained: true }, { day: 2, trained: false }] }] },
  strength: {
    items: ['Back Squat', 'Snatch', 'Clean', 'Jerk', 'Deadlift', 'Bench Press', 'Push Press', 'Front Squat'].map((n, i) => lift(n, i === 0 ? 2 : 1)),
    notes: [{ date: '2026-11-08', movements: ['Snatch', 'Snatch Balance'], note: 'Balance felt easy' }],
  },
  accessory: { items: [], notes: [] },
  skills: { items: [{ name: 'Double Under', total: '230 reps', sessions: [{ date: '2026-11-02', lines: [{ what: '3×50', weight: '', pct: '' }], effort: null, note: null }] }], notes: [] },
  metcons: [{ date: '2026-11-03', format: 'AMRAP 8', lines: ['Ski Erg — 12 cal', 'Burpee — 8 reps'], result: '4+2', capped: false, effort: 8, rx: true, note: 'Paced it' }],
  outside: [],
  // The server's counts (build 20): the page shows these, it counts nothing.
  counts: {
    weeks: { '1': 2, '2': 1 },
    strength: { items: 8, notes: 1, sessions: { 'Back Squat': 2, Snatch: 1, Clean: 1, Jerk: 1, Deadlift: 1, 'Bench Press': 1, 'Push Press': 1, 'Front Squat': 1 } },
    accessory: { items: 0, notes: 0, sessions: {} },
    skills: { items: 1, notes: 0, sessions: { 'Double Under': 1 } },
    metcons: 1, outside: 0,
  },
};

const ENGINE: EngineReview = {
  month: 1, from: '2026-11-02', to: '2026-11-29',
  attendance: { completed: 2, days: 3, weeks: [{ week: 1, days: [{ position: 1, done: true }, { position: 2, done: true }, { position: 3, done: false }] }] },
  machines: [{ name: 'Echo Bike', sessions: 2 }],
  timeTrials: [{ date: '2026-11-02', machine: 'Echo Bike', structure: '10 min', output: '92 cal', pace: '9.2 cal/min', target: '', intervals: [], effort: 9, heartRate: '' }],
  types: [{ name: 'Max Aerobic Power', sessions: [{ date: '2026-11-03', machine: 'Echo Bike', structure: '5 × 3:00 on, 3:00 rest', output: '145 cal', pace: '9.7 cal/min', target: 'target 8.7 · 111% of target', intervals: ['30', '29'], effort: 7, heartRate: 'avg 150 / peak 171' }] }],
  counts: { weeks: { '1': 2 }, machines: 1, time_trials: 1, sessions: 1, types: { 'Max Aerobic Power': 1 } },
};

const open = (path: string, answer: unknown) => openPage({
  data: { userId: USER, tables: { user_entitlements: access('programming', 'engine') }, functions: { 'month-in-review': answer } },
  path, route: '/review/:kind/:month', element: (s) => <MonthReviewPage session={s} />,
});

describe('Month in review', () => {
  it('shows a program month closed, with what was logged and nothing for what was not', async () => {
    const page = await open('/review/program/1', { review: PROGRAM });
    expectNoCrash(page);
    expect(page.getByText('Month 1 in review')).toBeTruthy();
    expect(page.getByText('Nov 2 to Nov 29 · from your own logs')).toBeTruthy();
    expect(page.getByText('days trained')).toBeTruthy();
    expect(page.container.textContent).not.toMatch(/of \d+ days/);
    expect(page.getByText('8 lifts')).toBeTruthy();
    expect(page.getByText('230 reps')).toBeTruthy();
    expect(page.getByText('1 logged')).toBeTruthy();
    // Nothing logged, nothing shown: no accessory block, no outside block.
    expect(page.queryByText('Accessory')).toBeNull();
    expect(page.queryByText('Outside the program')).toBeNull();
    // Closed until tapped.
    expect(page.queryByText('76% of max')).toBeNull();
    expect(page.queryByText('4+2')).toBeNull();
  });

  it('opens a lift, a metcon and the notes on a tap, and the rest of a long list', async () => {
    const page = await open('/review/program/1', { review: PROGRAM });
    fireEvent.click(page.getByText('Back Squat'));
    expect(page.getAllByText('76% of max').length).toBe(2);
    expect(page.getByText('“Lost brace”')).toBeTruthy();
    fireEvent.click(page.getByText('AMRAP 8'));
    expect(page.getByText('Burpee — 8 reps')).toBeTruthy();
    expect(page.getByText('4+2')).toBeTruthy();
    expect(page.getByText('Rx')).toBeTruthy();
    fireEvent.click(page.getByText('Notes'));
    expect(page.getByText('Snatch, Snatch Balance')).toBeTruthy();
    // The first six lifts, then the rest.
    expect(page.queryByText('Front Squat')).toBeNull();
    fireEvent.click(page.getByText('+ 2 more'));
    expect(page.getByText('Front Squat')).toBeTruthy();
  });

  it('shows an Engine month: attendance, machines, time trials and sessions by type of day', async () => {
    const page = await open('/review/engine/1', { review: ENGINE });
    expectNoCrash(page);
    expect(page.getByText('Engine: month 1 in review')).toBeTruthy();
    expect(page.getByText('days completed')).toBeTruthy();
    expect(page.container.textContent).not.toMatch(/of \d+ days/);
    expect(page.getByText('92 cal')).toBeTruthy();
    expect(page.queryByText('145 cal')).toBeNull();
    fireEvent.click(page.getByText('Max Aerobic Power'));
    expect(page.getByText('145 cal')).toBeTruthy();
    expect(page.getByText('9.7 cal/min · target 8.7 · 111% of target')).toBeTruthy();
    expect(page.getByText('Intervals: 30 · 29')).toBeTruthy();
    expect(page.getByText('Effort 7 · HR avg 150 / peak 171')).toBeTruthy();
  });

  it('says so when the month has no review', async () => {
    const page = await open('/review/program/9', null);
    expectNoCrash(page);
    expect(page.getByText('There is no review for that month.')).toBeTruthy();
  });
});

describe('Profile: the Month in review list', () => {
  const profile = (answer: unknown) => openPage({
    data: { userId: USER, tables: { user_entitlements: access('programming', 'engine') }, functions: { 'month-in-review': answer } },
    path: '/profile', route: '/profile', element: (s) => <AthletePage session={s} />,
  });

  it('lists each finished month', async () => {
    const page = await profile({ program: [{ month: 1, from: '2026-11-02', to: '2026-11-29', trained: 20 }], engine: [{ month: 1, from: '2026-11-02', to: '2026-11-29', completed: 20 }] });
    expectNoCrash(page);
    fireEvent.click(page.getByText('Month in review'));
    expect(page.getByText('Program · Month 1')).toBeTruthy();
    expect(page.getByText('Engine · Month 1')).toBeTruthy();
  });

  it('is absent when no month is finished', async () => {
    const page = await profile({ program: [], engine: [] });
    expectNoCrash(page);
    expect(page.queryByText('Month in review')).toBeNull();
  });
});
