/**
 * The Engine day page: the rows on the screen are the server's rows, and the
 * AI Coach is given the same rows by the server.
 *
 * Founder, 2026-12-16: every figure about a member is worked out once, on the
 * server. The day page asks engine-day-targets for the day and draws the rows
 * it returns; it works no target out itself. The three ways into the coach
 * hand over only the machine and unit picked, and the chat works the day's
 * targets out from them with the same function.
 *
 * 2026-11-26: the coach was sent one averaged pace and told it was the number
 * on the athlete's screen. A member reported the coach's pacing disagreeing
 * with Workout Details. Until 2026-12-16 the page sent its own rows instead.
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import EngineTrainingDayPage from '../../src/pages/EngineTrainingDayPage';
import ErrorBoundary from '../../src/components/ErrorBoundary';
import { EntitlementsProvider } from '../../src/hooks/useEntitlements';
import { fakeSupabase } from './fakeSupabase';
import { holder } from './holder';
import { USER } from './ids';
import { engineDayAnswer } from './engineDayAnswer';
import { rowLines } from '../../supabase/functions/_shared/engine-day-rows.ts';

const today = new Date().toISOString().slice(0, 10);

/** An Engine member on day 1 of the 5-day program, Echo bike in calories, baseline 20 cal/min. */
function tables(blocks: Record<string, unknown>) {
  return {
    profiles: [{ id: USER, role: 'user', full_name: 'Engine Member', email: 'engine@example.com', timezone: 'UTC' }],
    user_entitlements: ['engine', 'ai_chat', 'nutrition'].map((feature, i) => ({ id: `e${i}`, user_id: USER, feature, source: 'admin', expires_at: null })),
    athlete_profiles: [{ user_id: USER, engine_program_version: 'main_5day', engine_current_day: 1, engine_months_unlocked: 1, engine_goal: null, engine_ai_sequencing: false, engine_restarts: null, engine_targets_v2: false, units: 'lbs' }],
    engine_program_mapping: [{ id: 'm1', engine_program_id: 'main_5day', program_sequence_order: 1, engine_workout_day_number: 1, month: 1, week_number: 1 }],
    engine_workouts: [{ id: 'w1', program_type: 'main_5day', day_number: 1, day_type: 'interval', phase: 1, block_count: 2, set_rest_seconds: 180, base_intensity_percent: 85, month: 1, ...blocks }],
    engine_day_types: [{ id: 'interval', name: 'Interval', max_duration_minutes: 40 }],
    engine_user_modality_preferences: [{ id: 'p1', user_id: USER, modality: 'last_selected', primary_unit: 'cal', secondary_unit: 'echo_bike' }],
    engine_time_trials: [{ id: 't1', user_id: USER, modality: 'echo_bike', units: 'cal', total_output: 200, calculated_rpm: 20, is_current: true, date: today, created_at: new Date().toISOString() }],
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

/** What the server would answer for this day: its own code, run on the same rows. */
function answerFor(blocks: Record<string, unknown>) {
  const t = tables(blocks);
  return engineDayAnswer(t.engine_workouts[0], t.engine_time_trials);
}

async function openDay(blocks: Record<string, unknown>, opts: { answer?: unknown; waitForTarget?: boolean } = {}) {
  const answer = 'answer' in opts ? opts.answer : answerFor(blocks);
  holder.fake = fakeSupabase({ userId: USER, tables: tables(blocks), functions: answer ? { 'engine-day-targets': answer } : {} });
  handedOver = null;
  const view = render(
    <MemoryRouter initialEntries={['/engine/training/1']}>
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
  fireEvent.click(await waitFor(() => view.getByText('Workout Details')));
  await waitFor(() => expect(view.container.querySelectorAll('.engine-breakdown-row').length).toBeGreaterThan(0));
  // The server's answer arrives a moment after the day opens: wait for a target.
  if (opts.waitForTarget !== false) await waitFor(() => expect(view.container.querySelector('.engine-breakdown-goal .goal-inline')).toBeTruthy(), { timeout: 4000 });
  return view;
}

/** Every Workout Details row as the athlete reads it: "LABEL duration: target". */
function rowsOnScreen(view: ReturnType<typeof render>): string[] {
  const out: string[] = [];
  const blocks = [...view.container.querySelectorAll('.engine-breakdown > div')];
  for (const block of blocks) {
    const header = block.querySelector('.engine-breakdown-block-header span')?.textContent ?? '';
    for (const row of block.querySelectorAll('.engine-breakdown-row')) {
      const label = row.querySelector('.engine-breakdown-label')?.textContent ?? '';
      const dur = row.querySelector('.engine-breakdown-dur')?.textContent ?? '';
      const goalCell = row.querySelector('.engine-breakdown-goal');
      const goal = goalCell ? (goalCell.querySelector('.goal-inline')?.textContent ?? goalCell.textContent ?? '') : null;
      if (label === 'BLOCK REST') { out.push(`BLOCK REST ${dur}`); continue; }
      const where = header && blocks.length > 1 ? `${header} ` : '';
      out.push(goal == null ? `${where}${label} ${dur}` : `${where}${label} ${dur}: ${goal}`);
    }
  }
  return out;
}

const SESSIONS: Array<[string, Record<string, unknown>]> = [
  ['rising rounds, then a max-effort block', {
    block_1_params: { rounds: 3, workDuration: 120, restDuration: 60, paceRange: [0.7, 0.9], paceProgression: 'increasing' },
    block_2_params: { rounds: 2, workDuration: 30, restDuration: 120, paceRange: 'max_effort' },
  }],
  ['base and flux parts at different paces', {
    block_count: 1,
    block_1_params: { rounds: 1, workProgression: 'alternating_paces', workDuration: 720, baseDuration: 300, fluxDuration: 60, paceRange: [0.7, 0.75], basePace: [0.65, 0.7], fluxPaceRange: [0.9, 0.95] },
  }],
  ['flux stages, each stepping up', {
    block_count: 1,
    block_1_params: { rounds: 1, workProgression: 'progressive_flux_intensity', workDuration: 720, baseDuration: 300, fluxDuration: 60, paceRange: [0.7, 0.7], fluxStartIntensity: 0.8, fluxIncrement: 0.1 },
  }],
  ['base with max-effort bursts', {
    block_count: 1,
    block_1_params: { rounds: 1, workProgression: 'continuous_with_bursts', workDuration: 660, burstTiming: 'every_5_minutes', burstDuration: 30, paceRange: [0.7, 0.7] },
  }],
];

describe('Engine day: the screen shows the server\'s rows, and the coach is handed only the machine', () => {
  for (const [name, blocks] of SESSIONS) {
    it(name, async () => {
      const view = await openDay(blocks);
      const shown = rowsOnScreen(view);
      expect(shown.length).toBeGreaterThan(1);
      if (process.env.SHOW_PAGES) console.log('SCREEN>>', JSON.stringify(shown));
      // The session has parts with DIFFERENT targets or a part with none: the case one average cannot describe.
      const targets = new Set(shown.filter((l) => l.includes(': ')).map((l) => l.split(': ')[1]));
      expect(targets.size, 'this session should show more than one distinct target').toBeGreaterThan(1);

      // The screen, row for row, is the text the server gives the Coach for this machine.
      const answer = answerFor(blocks);
      const bike = answer.machines.find((m) => m.modality === 'echo_bike' && m.units === 'cal')!;
      expect(shown).toEqual(rowLines(bike.rows, answer.day.block_rest_seconds));

      for (const button of ['AI Coach', 'Pace this', 'Warm-up']) {
        fireEvent.click(view.getByText(button));
        await waitFor(() => expect(view.getByText('coach screen')).toBeTruthy());
        expect(handedOver?.modality, `"${button}" did not hand over the machine`).toBe('echo_bike');
        expect(handedOver?.units).toBe('cal');
        // No target and no rows travel with the question: the server works them out.
        expect(handedOver && 'screenTargets' in handedOver, `"${button}" still hands over the page's rows`).toBe(false);
        expect(handedOver && 'targetPace' in handedOver, `"${button}" still hands over a pace`).toBe(false);
        // back to the day for the next button
        view.unmount();
        if (button !== 'Warm-up') Object.assign(view, await openDay(blocks));
      }
      expect(view.queryByText('Something went wrong')).toBeNull();
    });
  }

  it('with no answer from the server the page shows no target of its own, and says the details could not be loaded', async () => {
    const view = await openDay(SESSIONS[0][1], { answer: null, waitForTarget: false });
    await waitFor(() => expect(view.container.textContent).toContain('The workout details could not be loaded.'), { timeout: 4000 });
    // The member has a time trial on this machine; the old page would have shown its own sums here.
    expect(view.container.querySelector('.engine-breakdown-goal .goal-inline')).toBeNull();
    expect(view.container.textContent).not.toMatch(/~\d+ cal/);
    expect(view.getByText('Try again')).toBeTruthy();
    expect(view.queryByText('Something went wrong')).toBeNull();
  });
});
