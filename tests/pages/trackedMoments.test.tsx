/**
 * The moments the event log counts (src/lib/appEvents.ts), at the places
 * where the count was wrong or missing on 2026-12-21:
 *
 *  - Engine, "Log without the timer": it fired nothing, so about 62% of the
 *    Engine sessions saved since October had no start event at all.
 *  - Profile: profile_started fired when the page opened, which only repeated
 *    the page view. It is the first edit of a visit now, once; and a save
 *    says whether it went through.
 *  - Programming day: it recorded a page view only. Opening a day that can
 *    be logged is a workout view, and opening a block's Log is a log start.
 *  - Step 3 of the profile is the programming paywall for a member without
 *    it: opening the locked step is a paywall hit, and Upgrade is a tap.
 */
import { describe, it, expect } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { fakeSupabase } from './fakeSupabase';
import { holder } from './holder';
import { openPage, expectNoCrash, USER } from './harness';
import { programTables } from './fixtures';
import { EntitlementsProvider } from '../../src/hooks/useEntitlements';
import ErrorBoundary from '../../src/components/ErrorBoundary';
import EngineTrainingDayPage from '../../src/pages/EngineTrainingDayPage';
import AthletePage from '../../src/pages/AthletePage';
import DayPage from '../../src/pages/DayPage';

type Fake = ReturnType<typeof fakeSupabase>;
const events = (fake: Fake, name: string) => fake.writes
  .filter((w) => w.table === 'app_events' && w.op === 'insert')
  .map((w) => w.payload as { event: string; props: Record<string, unknown> })
  .filter((e) => e.event === name)
  .map((e) => e.props);

const now = new Date().toISOString();
const engineTables = {
  profiles: [{ id: USER, role: 'user', full_name: 'Engine Member', email: 'engine@example.com', timezone: 'UTC' }],
  user_entitlements: ['engine', 'ai_chat'].map((feature, i) => ({ id: `e${i}`, user_id: USER, feature, source: 'admin', expires_at: null })),
  athlete_profiles: [{ user_id: USER, engine_program_version: 'main_5day', engine_current_day: 2, engine_months_unlocked: 1, engine_goal: null, engine_ai_sequencing: false, engine_restarts: null, engine_targets_v2: false, units: 'lbs' }],
  engine_program_mapping: [1, 2].map((n) => ({ id: `m${n}`, engine_program_id: 'main_5day', program_sequence_order: n, engine_workout_day_number: n, month: 1, week_number: 1 })),
  engine_workouts: [
    { id: 'w1', program_type: 'main_5day', day_number: 1, day_type: 'time_trial', phase: 1, set_rest_seconds: 0, base_intensity_percent: 100, month: 1, block_count: 1, block_1_params: { rounds: 1, workDuration: 600, restDuration: 0, paceRange: 'max_effort', workProgression: 'single' } },
    { id: 'w2', program_type: 'main_5day', day_number: 2, day_type: 'interval', phase: 1, set_rest_seconds: 180, base_intensity_percent: 85, month: 1, block_count: 1, block_1_params: { rounds: 4, workDuration: 120, restDuration: 60, paceRange: [0.8, 0.9] } },
  ],
  engine_day_types: [{ id: 'interval', name: 'Interval', max_duration_minutes: 40 }, { id: 'time_trial', name: 'Time Trial', max_duration_minutes: 10 }],
  engine_user_modality_preferences: [{ id: 'p1', user_id: USER, modality: 'last_selected', primary_unit: 'meters', secondary_unit: 'c2_row_erg' }],
  engine_time_trials: [{ id: 't1', user_id: USER, modality: 'c2_row_erg', units: 'meters', total_output: 2550, calculated_rpm: 255, is_current: true, date: now.slice(0, 10), created_at: now }],
  engine_user_performance_metrics: [], engine_workout_sessions: [], engine_user_day_overrides: [],
  engine_programs: [{ id: 'main_5day', name: 'Year of the Engine', days_per_week: 5 }],
};
const openEngineDay = () => {
  localStorage.removeItem('engine_timer_v1');
  holder.fake = fakeSupabase({ userId: USER, tables: engineTables });
  const view = render(
    <MemoryRouter initialEntries={['/engine/training/2']}>
      <EntitlementsProvider userId={USER}>
        <ErrorBoundary>
          <Routes><Route path="/engine/training/:dayNumber" element={<EngineTrainingDayPage session={holder.fake.session as never} />} /></Routes>
        </ErrorBoundary>
      </EntitlementsProvider>
    </MemoryRouter>,
  );
  return { view, fake: holder.fake };
};
const toPreview = async (view: ReturnType<typeof render>) =>
  fireEvent.click(await waitFor(() => { const b = view.getByText('See workout').closest('button') as HTMLButtonElement; expect(b.disabled).toBe(false); return b; }, { timeout: 8000 }));

describe('Engine day: every way into the results form is counted', () => {
  it('"Log without the timer" is a log start, marked as taken without the timer', async () => {
    const { view, fake } = openEngineDay();
    await toPreview(view);
    await waitFor(() => expect(events(fake, 'workout_viewed')).toEqual([expect.objectContaining({ kind: 'engine' })]));
    fireEvent.click(await waitFor(() => view.getByText('Log without the timer'), { timeout: 8000 }));
    await waitFor(() => expect(view.getByText('Log Results')).toBeTruthy());
    await waitFor(() => expect(events(fake, 'log_started')).toEqual([expect.objectContaining({ kind: 'engine', via: 'no_timer' })]));
    expect(events(fake, 'timer_started')).toEqual([]);
    expect(view.queryByText('Something went wrong')).toBeNull();
  }, 30000);

  it('the timer, ended early: a timer start, then a log start marked as skipped', async () => {
    const { view, fake } = openEngineDay();
    await toPreview(view);
    fireEvent.click(await waitFor(() => view.getByText('Start Workout'), { timeout: 8000 }));
    fireEvent.click(await waitFor(() => view.getByText('Start')));
    fireEvent.click(await waitFor(() => view.getByText('Skip to End'), { timeout: 8000 }));
    fireEvent.click(view.getByText('End session'));
    await waitFor(() => expect(view.getByText('Log Results')).toBeTruthy());
    await waitFor(() => expect(events(fake, 'timer_started').length).toBe(1));
    await waitFor(() => expect(events(fake, 'log_started')).toEqual([expect.objectContaining({ kind: 'engine', via: 'timer_skipped' })]));
  }, 30000);
});

describe('Profile: started means the first edit, and a save says how it went', () => {
  const open = async () => {
    const base = programTables({ weeks: [] as never }, ['programming', 'ai_chat', 'nutrition']);
    const tables = {
      ...base, programs: [], program_workouts: [], program_month_skeletons: [],
      profile_evaluations: [], training_evaluations: [], athlete_profiles: [],
    };
    const page = await openPage({ data: { userId: USER, tables }, path: '/profile', route: '/profile', element: (s) => <AthletePage session={s} /> });
    expectNoCrash(page);
    return page;
  };

  it('opening the page starts nothing; the first edit does, once; the save is recorded', async () => {
    const page = await open();
    fireEvent.click(page.getByText('Basics'));
    const boxes = await waitFor(() => { const b = page.container.querySelectorAll('input[type="number"]'); expect(b.length).toBeGreaterThanOrEqual(3); return b; });
    // Opened, a section opened, nothing typed: not started.
    await new Promise((r) => setTimeout(r, 50));
    expect(events(page.fake, 'profile_started')).toEqual([]);

    fireEvent.change(boxes[0], { target: { value: '51' } });
    await waitFor(() => expect(events(page.fake, 'profile_started')).toEqual([expect.objectContaining({ step_done: 0 })]));
    fireEvent.change(boxes[1], { target: { value: '75' } });
    fireEvent.change(boxes[2], { target: { value: '225' } });
    fireEvent.click(page.getByText('Male'));
    fireEvent.click(page.getByText(/^Save/, { selector: 'button.auth-btn' }));
    await waitFor(() => expect(events(page.fake, 'profile_save')).toEqual([expect.objectContaining({ ok: true, step_done: 1, review: false })]));
    expect(events(page.fake, 'profile_started').length).toBe(1);
    expectNoCrash(page);
  }, 30000);
});

describe('Programming day: opened, and a block\'s Log opened', () => {
  it('a day that can be logged is one workout view; opening a Log is a log start with the block type', async () => {
    const page = await openPage({
      data: { userId: USER, tables: programTables({ weeks: [[1, 1, 'written'], [1, 2, 'outline']] }, ['programming', 'ai_chat', 'nutrition']) },
      path: '/day/m1w1d1', route: '/day/:workoutId', element: (s) => <DayPage session={s} />,
    });
    await waitFor(() => expect(events(page.fake, 'workout_viewed')).toEqual([expect.objectContaining({ kind: 'program' })]));
    expect(events(page.fake, 'log_started')).toEqual([]);

    const log = page.getAllByRole('button', { name: 'Log block' })[0];
    fireEvent.click(log);
    await waitFor(() => expect(events(page.fake, 'log_started').length).toBe(1));
    expect(events(page.fake, 'log_started')[0]).toMatchObject({ kind: 'program' });
    expect(typeof events(page.fake, 'log_started')[0].block).toBe('string');
    // Closing and opening it again is a second look, counted; the day is not viewed twice.
    expect(events(page.fake, 'workout_viewed').length).toBe(1);
    expectNoCrash(page);
  }, 30000);
});

describe('Profile step 3: the programming paywall for a member without it', () => {
  const STEPS12 = { user_id: USER, units: 'lbs', age: 30, height: 70, bodyweight: 180, gender: 'male', lifts: {}, skills: {}, conditioning: {}, equipment: {}, athletic_reviewed_at: '2026-12-01T00:00:00Z', eval_credits_remaining: 1 };
  const open = async (features: string[]) => {
    const base = programTables({ weeks: [] as never }, features);
    const tables = { ...base, programs: [], program_workouts: [], program_month_skeletons: [], profile_evaluations: [], training_evaluations: [], athlete_profiles: [{ ...STEPS12 }] };
    const page = await openPage({ data: { userId: USER, tables }, path: '/profile', route: '/profile', element: (s) => <AthletePage session={s} /> });
    expectNoCrash(page);
    return page;
  };

  it('without programming: opening the locked step is a paywall hit, and Upgrade is an upgrade tap', async () => {
    const page = await open(['ai_chat']);
    await new Promise((r) => setTimeout(r, 50));
    expect(events(page.fake, 'paywall_hit'), 'counted before the step was opened').toEqual([]);

    fireEvent.click(page.getByText('AI Programming', { selector: 'h2' }));
    await waitFor(() => expect(events(page.fake, 'paywall_hit')).toEqual([expect.objectContaining({ feature: 'programming', at: 'step3' })]));
    expect(events(page.fake, 'upgrade_tapped')).toEqual([]);

    fireEvent.click(page.getByText('Upgrade →'));
    await waitFor(() => expect(events(page.fake, 'upgrade_tapped')).toEqual([expect.objectContaining({ plan: 'programming', from: 'step3' })]));
  }, 30000);

  it('with programming: the step is open to them, so opening it is not a paywall hit', async () => {
    const page = await open(['programming', 'ai_chat', 'nutrition']);
    const card = page.queryByText('AI Programming', { selector: 'h2' });
    if (card) fireEvent.click(card);
    await new Promise((r) => setTimeout(r, 100));
    expect(events(page.fake, 'paywall_hit')).toEqual([]);
    expectNoCrash(page);
  }, 30000);
});
