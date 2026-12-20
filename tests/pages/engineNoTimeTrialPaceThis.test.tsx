/**
 * The Engine day page: "Pace this" with no time trial.
 *
 * A target is the member's time-trial pace scaled to the day. Two new members
 * pressed "Pace this" on Day 3 with no time trial on record, and the coach
 * paced the day as if a target existed (found 2026-12-14). They are given the
 * app's own fixed answer, which says no time trial is recorded, encourages
 * one and gives the day's effort by feel. The AI is not asked.
 *
 * Since 2026-12-19 the SERVER decides which case the member is in and writes
 * the answer (engine-pace-without-trial.ts; its cases and words are checked
 * in supabase/functions/_shared/coach-inputs_test.ts). The day page hands
 * over the question and the machine and unit picked, the same in every case.
 * The coach screen shows what the server sends back, with its two choices.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import EngineTrainingDayPage from '../../src/pages/EngineTrainingDayPage';
import EngineTrainingDayReviewPage from '../../src/pages/EngineTrainingDayReviewPage';
import ErrorBoundary from '../../src/components/ErrorBoundary';
import { EntitlementsProvider } from '../../src/hooks/useEntitlements';
import { fakeSupabase } from './fakeSupabase';
import { holder } from './holder';
import { USER } from './ids';
import { CHAT_ENDPOINT } from '../../src/lib/supabase';

const today = new Date().toISOString().slice(0, 10);
const trial = (modality: string, units: string) => ({ id: `t-${modality}`, user_id: USER, modality, units, total_output: 200, calculated_rpm: 20, is_current: true, date: today, created_at: new Date().toISOString() });

/** An Engine member on Day 2 (an Interval day) with the Echo Bike in calories picked. Day 1 is the month's time trial. */
function tables(trials: unknown[]) {
  return {
    profiles: [{ id: USER, role: 'user', full_name: 'Engine Member', email: 'engine@example.com', timezone: 'UTC' }],
    user_entitlements: ['engine', 'ai_chat', 'nutrition'].map((feature, i) => ({ id: `e${i}`, user_id: USER, feature, source: 'admin', expires_at: null })),
    athlete_profiles: [{ user_id: USER, engine_program_version: 'main_5day', engine_current_day: 2, engine_months_unlocked: 1, engine_goal: null, engine_ai_sequencing: false, engine_restarts: null, engine_targets_v2: false, units: 'lbs' }],
    engine_program_mapping: [1, 2].map((n) => ({ id: `m${n}`, engine_program_id: 'main_5day', program_sequence_order: n, engine_workout_day_number: n, month: 1, week_number: 1 })),
    engine_workouts: [
      { id: 'w1', program_type: 'main_5day', day_number: 1, day_type: 'time_trial', phase: 1, set_rest_seconds: 0, base_intensity_percent: 100, month: 1, block_count: 1, block_1_params: { rounds: 1, workDuration: 600, restDuration: 0, paceRange: 'max_effort', workProgression: 'single' } },
      { id: 'w2', program_type: 'main_5day', day_number: 2, day_type: 'interval', phase: 1, set_rest_seconds: 180, base_intensity_percent: 85, month: 1, block_count: 1, block_1_params: { rounds: 4, workDuration: 120, restDuration: 60, paceRange: [0.8, 0.9] } },
    ],
    engine_day_types: [{ id: 'interval', name: 'Interval', max_duration_minutes: 40 }, { id: 'time_trial', name: 'Time Trial', max_duration_minutes: 10 }],
    engine_user_modality_preferences: [{ id: 'p1', user_id: USER, modality: 'last_selected', primary_unit: 'cal', secondary_unit: 'echo_bike' }],
    engine_time_trials: trials,
    engine_user_performance_metrics: [],
    engine_workout_sessions: [],
    engine_user_day_overrides: [],
    engine_programs: [{ id: 'main_5day', name: 'Year of the Engine', days_per_week: 5 }],
  };
}

let handedOver: Record<string, unknown> | null = null;
function Review() {
  handedOver = (useLocation().state ?? null) as Record<string, unknown> | null;
  return <div>coach screen</div>;
}

async function pressPaceThis(trials: unknown[]) {
  holder.fake = fakeSupabase({ userId: USER, tables: tables(trials) });
  handedOver = null;
  const view = render(
    <MemoryRouter initialEntries={['/engine/training/2']}>
      <EntitlementsProvider userId={USER}>
        <ErrorBoundary>
          <Routes>
            <Route path="/engine/training/:dayNumber" element={<EngineTrainingDayPage session={holder.fake.session as never} />} />
            <Route path="/engine/training/:dayNumber/review" element={<Review />} />
            <Route path="*" element={<div>navigated away</div>} />
          </Routes>
        </ErrorBoundary>
      </EntitlementsProvider>
    </MemoryRouter>,
  );
  fireEvent.click(await waitFor(() => view.getByText(/See workout/), { timeout: 8000 }));
  // The time trials load a moment after the machine is chosen.
  await new Promise((r) => setTimeout(r, 400));
  fireEvent.click(await waitFor(() => view.getByText('Pace this')));
  await waitFor(() => expect(view.getByText('coach screen')).toBeTruthy(), { timeout: 4000 });
  expect(view.queryByText('Something went wrong')).toBeNull();
  view.unmount();
  return handedOver as { autoQuestion?: string; modality?: string; units?: string; paceWithoutTrial?: unknown } | null;
}

describe('Engine day: "Pace this" hands the question to the server, whatever is on record', () => {
  for (const [name, trials] of [
    ['no time trial at all', []],
    ['a time trial on another machine', [trial('c2_row_erg', 'cal')]],
    ['a time trial on this machine and unit', [trial('echo_bike', 'cal')]],
  ] as const) {
    it(`${name}: the question and the machine and unit picked, and no answer of the page's own`, async () => {
      const sent = await pressPaceThis([...trials]);
      expect(sent?.autoQuestion).toBe('How should I pace this?');
      expect([sent?.modality, sent?.units]).toEqual(['echo_bike', 'cal']);
      expect(sent?.paceWithoutTrial).toBeUndefined();
    });
  }
});

describe('Engine day coach screen: the server\'s fixed answer and its two choices', () => {
  it('asks the server once, shows its answer, with "Do the time trial (Day 1)" and "Pace today by feel"', async () => {
    holder.fake = fakeSupabase({ userId: USER, tables: tables([]) });
    const answer = "You haven't recorded a time trial yet. A time trial lets us give you a personalized target for every session.";
    const asked: Array<Record<string, unknown>> = [];
    const sse = [{ type: 'sources', sources: [] }, { type: 'delta', text: answer }, { type: 'done', message_id: 'm1', pace_without_trial: { trial_day: 1 } }]
      .map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');
    globalThis.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
      if (String(url) !== CHAT_ENDPOINT) return new Response('{}', { status: 200 });
      asked.push(JSON.parse(String(init?.body)));
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }) as unknown as typeof fetch;
    const view = render(
      <MemoryRouter initialEntries={[{ pathname: '/engine/training/2/review', state: { autoQuestion: 'How should I pace this?', modality: 'echo_bike', units: 'cal' } }]}>
        <EntitlementsProvider userId={USER}>
          <ErrorBoundary>
            <Routes>
              <Route path="/engine/training/:dayNumber/review" element={<EngineTrainingDayReviewPage session={holder.fake.session as never} />} />
              <Route path="/engine/training/:dayNumber" element={<div>the time-trial day</div>} />
            </Routes>
          </ErrorBoundary>
        </EntitlementsProvider>
      </MemoryRouter>,
    );
    await waitFor(() => expect(view.getByText(/You haven't recorded a time trial yet\./)).toBeTruthy(), { timeout: 8000 });
    expect(view.getByText('How should I pace this?')).toBeTruthy();
    expect(view.getByText('Pace today by feel')).toBeTruthy();
    // What went to the server: the question, the day, the machine and unit, and no conversation.
    expect(asked).toEqual([{ question: 'How should I pace this?', first_on_screen: true, engine_sequence_position: 2, engine_modality: 'echo_bike', engine_units: 'cal' }]);
    // The first choice opens the month's time-trial day, as the server named it.
    fireEvent.click(view.getByText('Do the time trial (Day 1)'));
    await waitFor(() => expect(view.getByText('the time-trial day')).toBeTruthy());
    expect(view.queryByText('Something went wrong')).toBeNull();
  });
});
