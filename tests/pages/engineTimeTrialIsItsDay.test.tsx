/**
 * A time trial is its own day, done again: never a session with no day.
 *
 * 2026-12-09: on a machine with no baseline the day page turned TODAY's day
 * into a time trial and saved it with no position and today's day number.
 * The dashboard then ticked the day it replaced. Now the button opens the
 * month's time-trial day, and the dashboard ticks a day only when a session
 * was logged at its position.
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import EngineTrainingDayPage from '../../src/pages/EngineTrainingDayPage';
import EngineDashboardPage from '../../src/pages/EngineDashboardPage';
import ErrorBoundary from '../../src/components/ErrorBoundary';
import { EntitlementsProvider } from '../../src/hooks/useEntitlements';
import { fakeSupabase } from './fakeSupabase';
import { engineDashboard, engineDayTargets } from './engineDayAnswer';
import { holder } from './holder';
import { USER } from './ids';

const now = new Date().toISOString();
const today = now.slice(0, 10);
const work = { block_count: 1, block_1_params: { rounds: 4, workDuration: 120, restDuration: 60, paceRange: [0.8, 0.9] } };

/** An Engine member on day 3 of a month whose day 1 is the time trial. They
 *  have a time trial on the Echo bike and none on the rower, and the rower is
 *  the machine they last chose. */
function tables(sessions: Array<Record<string, unknown>>) {
  return {
    profiles: [{ id: USER, role: 'user', full_name: 'Engine Member', email: 'engine@example.com', timezone: 'UTC' }],
    user_entitlements: ['engine', 'ai_chat', 'nutrition'].map((feature, i) => ({ id: `e${i}`, user_id: USER, feature, source: 'admin', expires_at: null })),
    athlete_profiles: [{ user_id: USER, engine_program_version: 'main_5day', engine_current_day: 3, engine_months_unlocked: 1, engine_goal: null, engine_ai_sequencing: false, engine_restarts: null, engine_targets_v2: false, units: 'lbs' }],
    engine_program_mapping: [1, 2, 3].map((n) => ({ id: `m${n}`, engine_program_id: 'main_5day', program_sequence_order: n, engine_workout_day_number: n, month: 1, week_number: 1 })),
    engine_workouts: [
      { id: 'w1', program_type: 'main_5day', day_number: 1, day_type: 'time_trial', phase: 1, set_rest_seconds: 0, base_intensity_percent: 100, month: 1, block_count: 1, block_1_params: { rounds: 1, workDuration: 600, restDuration: 0, paceRange: 'max_effort', workProgression: 'single' } },
      { id: 'w2', program_type: 'main_5day', day_number: 2, day_type: 'interval', phase: 1, set_rest_seconds: 180, base_intensity_percent: 85, month: 1, ...work },
      { id: 'w3', program_type: 'main_5day', day_number: 3, day_type: 'interval', phase: 1, set_rest_seconds: 180, base_intensity_percent: 85, month: 1, ...work },
    ],
    engine_day_types: [{ id: 'interval', name: 'Interval', max_duration_minutes: 40 }, { id: 'time_trial', name: 'Time Trial', max_duration_minutes: 10 }],
    engine_user_modality_preferences: [{ id: 'p1', user_id: USER, modality: 'last_selected', primary_unit: 'cal', secondary_unit: 'c2_row_erg' }],
    engine_time_trials: [{ id: 't1', user_id: USER, modality: 'echo_bike', units: 'cal', total_output: 200, calculated_rpm: 20, is_current: true, date: today, created_at: now }],
    engine_user_performance_metrics: [],
    engine_workout_sessions: sessions,
    engine_user_day_overrides: [],
    engine_programs: [{ id: 'main_5day', name: 'Year of the Engine', days_per_week: 5 }],
  };
}

let at = '';
function Where() {
  at = useLocation().pathname;
  return null;
}

describe('Engine: a time trial on a new machine is the time-trial day done again', () => {
  it('the day page still warns there is no time trial on this machine, and the button opens the month\'s time-trial day', async () => {
    // Whether there is a time trial on the machine picked is the server's answer.
    const rows = tables([]);
    holder.fake = fakeSupabase({ userId: USER, tables: rows, functions: { 'engine-day-targets': engineDayTargets(rows) } });
    const view = render(
      <MemoryRouter initialEntries={['/engine/training/3']}>
        <EntitlementsProvider userId={USER}>
          <ErrorBoundary>
            <Where />
            <Routes>
              <Route path="/engine/training/:dayNumber" element={<EngineTrainingDayPage session={holder.fake.session as never} />} />
              <Route path="*" element={<div>navigated away</div>} />
            </Routes>
          </ErrorBoundary>
        </EntitlementsProvider>
      </MemoryRouter>,
    );
    await waitFor(() => expect(view.getByText(/No time trial baseline for/)).toBeTruthy(), { timeout: 8000 });
    const button = view.getByText('Do the time trial on this machine (Day 1)');
    expect(view.getByText("Today's session stays next up for when you come back.")).toBeTruthy();
    expect(at).toBe('/engine/training/3');
    fireEvent.click(button);
    await waitFor(() => expect(at).toBe('/engine/training/1'));
    // The time-trial day is open, on the machine they chose, and makes no such offer itself.
    await waitFor(() => expect(view.queryByText(/No time trial baseline for/)).toBeNull(), { timeout: 8000 });
    expect(view.queryByText(/Do the time trial on this machine/)).toBeNull();
    expect(view.queryByText('Something went wrong')).toBeNull();
    // Nothing is left of the trial that was run in place of a day.
    const src = (await import('node:fs')).readFileSync('src/pages/EngineTrainingDayPage.tsx', 'utf8');
    expect(src.includes('position: dayNumber,')).toBe(true);
    const fn = (await import('node:fs')).readFileSync('supabase/functions/engine-session-save/index.ts', 'utf8');
    expect(fn.includes('sequence_position: position,')).toBe(true);
    expect(/calibrationTrial/.test(src)).toBe(false);
  });

  it('the dashboard ticks a day only when a session was logged at its position', async () => {
    const session = (over: Record<string, unknown>) => ({ user_id: USER, program_version: 'main_5day', completed: true, date: today, created_at: now, day_type: 'interval', modality: 'echo_bike', units: 'cal', ...over });
    const rows = tables([
      session({ id: 's1', sequence_position: 1, program_day_number: 1, day_type: 'time_trial' }),
      // An old in-place trial: no position, saved with day 2's number.
      session({ id: 's2', sequence_position: null, program_day_number: 2, day_type: 'time_trial' }),
    ]);
    // The dashboard draws the server's answer: the ticks are worked out there.
    holder.fake = fakeSupabase({ userId: USER, tables: rows, functions: { 'engine-dashboard': engineDashboard(rows) } });
    const view = render(
      <MemoryRouter initialEntries={['/engine']}>
        <EntitlementsProvider userId={USER}>
          <ErrorBoundary>
            <Routes><Route path="/engine" element={<EngineDashboardPage session={holder.fake.session as never} />} /></Routes>
          </ErrorBoundary>
        </EntitlementsProvider>
      </MemoryRouter>,
    );
    fireEvent.click(await waitFor(() => view.getByText('Month 1'), { timeout: 8000 }));
    await waitFor(() => expect(view.container.querySelectorAll('button.engine-exercise').length).toBe(3));
    // The status box of each day: a tick (no text) when done, its number when not.
    const boxes = [...view.container.querySelectorAll('button.engine-exercise')].map((b) => (b.querySelector('span')?.textContent ?? '').trim());
    expect(boxes).toEqual(['', '2', '3']);
    expect(view.queryByText('Something went wrong')).toBeNull();
  });
});
