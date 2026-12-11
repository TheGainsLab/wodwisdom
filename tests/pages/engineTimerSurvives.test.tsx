/**
 * The Engine session timer survives leaving the page.
 *
 * 2026-12-11: one stray tap on the tab bar mid-session left the page and the
 * timer was gone, with no warning. Now the tab bar is hidden while the timer
 * counts down or runs, and the timer is kept on the device: coming back to the
 * day picks it up where the real clock says it is.
 */
import { describe, it, expect } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { fakeSupabase } from './fakeSupabase';
import { holder } from './holder';
import { USER } from './ids';
import { EntitlementsProvider } from '../../src/hooks/useEntitlements';
import ErrorBoundary from '../../src/components/ErrorBoundary';
import EngineTrainingDayPage from '../../src/pages/EngineTrainingDayPage';
import { TIMER_KEEP_MS } from '../../src/lib/engineTimerStore';

const KEY = 'engine_timer_v1';
const now = new Date().toISOString();
const tables = {
  profiles: [{ id: USER, role: 'user', full_name: 'Engine Member', email: 'engine@example.com', timezone: 'UTC' }],
  user_entitlements: ['engine', 'ai_chat'].map((feature, i) => ({ id: `e${i}`, user_id: USER, feature, source: 'admin', expires_at: null })),
  athlete_profiles: [{ user_id: USER, engine_program_version: 'main_5day', engine_current_day: 2, engine_months_unlocked: 1, engine_goal: null, engine_ai_sequencing: false, engine_restarts: null, engine_targets_v2: false, units: 'lbs' }],
  engine_program_mapping: [1, 2].map((n) => ({ id: `m${n}`, engine_program_id: 'main_5day', program_sequence_order: n, engine_workout_day_number: n, month: 1, week_number: 1 })),
  engine_workouts: [
    { id: 'w1', program_type: 'main_5day', day_number: 1, day_type: 'time_trial', phase: 1, set_rest_seconds: 0, total_duration_minutes: 10, base_intensity_percent: 100, month: 1, block_count: 1, block_1_params: { rounds: 1, workDuration: 600, restDuration: 0, paceRange: 'max_effort', workProgression: 'single' } },
    { id: 'w2', program_type: 'main_5day', day_number: 2, day_type: 'interval', phase: 1, set_rest_seconds: 180, total_duration_minutes: 30, base_intensity_percent: 85, month: 1, block_count: 1, block_1_params: { rounds: 4, workDuration: 120, restDuration: 60, paceRange: [0.8, 0.9] } },
  ],
  engine_day_types: [{ id: 'interval', name: 'Interval', max_duration_minutes: 40 }, { id: 'time_trial', name: 'Time Trial', max_duration_minutes: 10 }],
  engine_user_modality_preferences: [{ id: 'p1', user_id: USER, modality: 'last_selected', primary_unit: 'meters', secondary_unit: 'c2_row_erg' }],
  engine_time_trials: [{ id: 't1', user_id: USER, modality: 'c2_row_erg', units: 'meters', total_output: 2550, calculated_rpm: 255, is_current: true, date: now.slice(0, 10), created_at: now }],
  engine_user_performance_metrics: [], engine_workout_sessions: [], engine_user_day_overrides: [],
  engine_programs: [{ id: 'main_5day', name: 'Year of the Engine', days_per_week: 5 }],
};

const openDay = (day: number) => {
  holder.fake = fakeSupabase({ userId: USER, tables });
  return render(
    <MemoryRouter initialEntries={[`/engine/training/${day}`]}>
      <EntitlementsProvider userId={USER}>
        <ErrorBoundary>
          <Routes><Route path="/engine/training/:dayNumber" element={<EngineTrainingDayPage session={holder.fake.session as never} />} /></Routes>
        </ErrorBoundary>
      </EntitlementsProvider>
    </MemoryRouter>,
  );
};
const stored = () => JSON.parse(localStorage.getItem(KEY) ?? 'null');
// Day 2 is 4 rounds of 2:00 on, 1:00 off; the timer drops the last rest.
const DAY2_SECONDS = 4 * 120 + 3 * 60;
const leave = (t: Record<string, unknown>) => localStorage.setItem(KEY, JSON.stringify({
  userId: USER, dayNumber: 2, workoutId: 'w2', modality: 'c2_row_erg', unit: 'meters',
  startedAt: Date.now(), pausedAccum: 0, pausedAt: null, totalSeconds: DAY2_SECONDS, dayTargets: null, ...t,
}));
const fresh = (view: ReturnType<typeof openDay>) => waitFor(() => expect(view.getByText('See workout')).toBeTruthy(), { timeout: 8000 });

describe('Engine day: the timer survives leaving the page', () => {
  it('started, left, and opened again: the timer is still running, and the tab bar is hidden while it runs', async () => {
    const first = openDay(2);
    fireEvent.click(await waitFor(() => { const b = first.getByText('See workout').closest('button') as HTMLButtonElement; expect(b.disabled).toBe(false); return b; }, { timeout: 8000 }));
    fireEvent.click(await waitFor(() => first.getByText('Start Workout'), { timeout: 8000 }));
    expect(document.body.classList.contains('engine-timer-live')).toBe(false);
    fireEvent.click(await waitFor(() => first.getByText('Start')));
    await waitFor(() => expect(document.body.classList.contains('engine-timer-live')).toBe(true));
    await waitFor(() => first.getByText('Skip to End'), { timeout: 8000 });
    expect(stored()).toMatchObject({ userId: USER, dayNumber: 2, workoutId: 'w2', modality: 'c2_row_erg', unit: 'meters', pausedAt: null, totalSeconds: DAY2_SECONDS });

    // Leave the page: the tab bar is back, the timer is kept.
    first.unmount();
    expect(document.body.classList.contains('engine-timer-live')).toBe(false);
    expect(stored()).not.toBeNull();

    // Open the day again: straight to the running timer, no Start to press.
    const back = openDay(2);
    await waitFor(() => expect(back.getByText('Skip to End')).toBeTruthy(), { timeout: 8000 });
    expect(back.getByText('Pause')).toBeTruthy();
    expect(back.queryByText('See workout')).toBeNull();
    expect(document.body.classList.contains('engine-timer-live')).toBe(true);

    // Ended: on the results form the tab bar is back and nothing is kept.
    fireEvent.click(back.getByText('Skip to End'));
    fireEvent.click(back.getByText('End session'));
    await waitFor(() => expect(back.getByText('Log Results')).toBeTruthy());
    await waitFor(() => expect(stored()).toBeNull());
    expect(document.body.classList.contains('engine-timer-live')).toBe(false);
    expect(back.queryByText('Something went wrong')).toBeNull();
  }, 30000);

  it('comes back at the place the real clock says: 2:30 away is half a minute into the first rest', async () => {
    leave({ startedAt: Date.now() - 150_000 });
    const view = openDay(2);
    await waitFor(() => expect(view.getByText('Skip to End')).toBeTruthy(), { timeout: 8000 });
    // 150 s in: the 2:00 of work is done and 30 s of the 1:00 rest are gone.
    await waitFor(() => expect(view.container.textContent).toMatch(/0:(30|29|28)/));
    expect(view.queryByText('Something went wrong')).toBeNull();
  }, 15000);

  it('a paused session comes back paused, at the second it was paused', async () => {
    // Started 5 minutes ago, paused 4 minutes ago: 60 s in, and it stays there.
    leave({ startedAt: Date.now() - 300_000, pausedAt: Date.now() - 240_000 });
    const view = openDay(2);
    await waitFor(() => expect(view.getByText('Resume')).toBeTruthy(), { timeout: 8000 });
    expect(view.container.textContent).toMatch(/1:00/);
    // Resuming keeps the saved copy in step.
    fireEvent.click(view.getByText('Resume'));
    await waitFor(() => expect(stored().pausedAt).toBeNull());
    expect(stored().pausedAccum).toBeGreaterThanOrEqual(240_000);
    expect(view.queryByText('Something went wrong')).toBeNull();
  }, 15000);

  it('back after the session ran out: straight to "Session complete"', async () => {
    leave({ startedAt: Date.now() - DAY2_SECONDS * 1000 - 10 * 60_000 });
    const view = openDay(2);
    await waitFor(() => expect(view.getByText('Session complete')).toBeTruthy(), { timeout: 8000 });
    expect(view.getByText(/Log your result/)).toBeTruthy();
    expect(view.queryByText('Something went wrong')).toBeNull();
  }, 15000);

  it('dropped 30 minutes after the planned finish, and 30 minutes after a pause', async () => {
    leave({ startedAt: Date.now() - DAY2_SECONDS * 1000 - TIMER_KEEP_MS - 60_000 });
    await fresh(openDay(2));
    expect(stored()).toBeNull();

    leave({ startedAt: Date.now() - TIMER_KEEP_MS - 120_000, pausedAt: Date.now() - TIMER_KEEP_MS - 60_000 });
    const view = openDay(2);
    await fresh(view);
    expect(stored()).toBeNull();
    expect(view.queryByText('Something went wrong')).toBeNull();
  }, 20000);

  it('another member on this device does not get the timer', async () => {
    leave({ userId: 'someone-else' });
    await fresh(openDay(2));
  }, 15000);

  it('one timer at a time: another day says a session is running, and starting there replaces it', async () => {
    leave({ startedAt: Date.now() - 30_000 });
    const view = openDay(1);
    await fresh(view);
    expect(view.getByText('You have a session running on Day 2. Starting this one ends it.')).toBeTruthy();
    expect(view.getByText('Resume it')).toBeTruthy();
    expect(stored().dayNumber).toBe(2);

    fireEvent.click(await waitFor(() => { const b = view.getByText('See workout').closest('button') as HTMLButtonElement; expect(b.disabled).toBe(false); return b; }, { timeout: 8000 }));
    fireEvent.click(await waitFor(() => view.getByText(/^Start /), { timeout: 8000 }));
    fireEvent.click(await waitFor(() => view.getByText('Start')));
    await waitFor(() => view.getByText('Skip to End'), { timeout: 8000 });
    expect(stored()).toMatchObject({ dayNumber: 1, workoutId: 'w1' });
    expect(view.queryByText(/You have a session running/)).toBeNull();
    expect(view.queryByText('Something went wrong')).toBeNull();
  }, 30000);

  it('"Resume it" opens the running session', async () => {
    leave({ startedAt: Date.now() - 30_000 });
    const view = openDay(1);
    await fresh(view);
    fireEvent.click(view.getByText('Resume it'));
    await waitFor(() => expect(view.getByText('Skip to End')).toBeTruthy(), { timeout: 8000 });
    expect(view.queryByText(/You have a session running/)).toBeNull();
    expect(view.queryByText('Something went wrong')).toBeNull();
  }, 15000);
});
