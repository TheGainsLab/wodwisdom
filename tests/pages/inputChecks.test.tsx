/**
 * What a member types is checked where they type it (2026-12-11).
 *
 * Found by walking the app as a new member:
 *  - a mile time typed as "775" showed "Saved ✓" and was thrown away;
 *  - an AMRAP result of "abc" was saved as the score;
 *  - an Engine session saved with an empty output, or with a digit missing.
 * Each is now refused, or asked about, on the screen, and nothing is written.
 * Run: npm run test:pages
 */
import { engineSessionSave } from './engineDayAnswer';
import { describe, it, expect } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import AthletePage from '../../src/pages/AthletePage';
import DayPage from '../../src/pages/DayPage';
import EngineTrainingDayPage from '../../src/pages/EngineTrainingDayPage';
import ErrorBoundary from '../../src/components/ErrorBoundary';
import { EntitlementsProvider } from '../../src/hooks/useEntitlements';
import { fakeSupabase } from './fakeSupabase';
import { holder } from './holder';
import { openPage, expectNoCrash, USER } from './harness';
import { programTables } from './fixtures';

const tick = (ms = 60) => new Promise((r) => setTimeout(r, ms));

describe('Profile: a conditioning time that cannot be read', () => {
  const open = async () => {
    const base = programTables({ weeks: [] as never }, ['programming', 'ai_chat', 'nutrition']);
    const page = await openPage({
      data: { userId: USER, tables: {
        ...base, programs: [], program_workouts: [], program_month_skeletons: [], profile_evaluations: [], training_evaluations: [],
        athlete_profiles: [{ user_id: USER, eval_credits_remaining: 1, equipment: {}, athletic_reviewed_at: null, units: 'lbs', age: 51, height: 75, bodyweight: 225, gender: 'male',
          lifts: { back_squat: 405, deadlift: 535, bench_press: 245, snatch: 245, clean_and_jerk: 315 }, conditioning: { '2k_row': '6:13', '1_mile_run': '7:00' }, skills: {} }],
      } },
      path: '/profile', route: '/profile', element: (s) => <AthletePage session={s} />,
    });
    fireEvent.click(page.getByText('Your Numbers'));
    await waitFor(() => expect(page.getByText(/1RM Lifts/)).toBeTruthy());
    if (!page.queryByDisplayValue('7:00')) fireEvent.click(page.getByText('Conditioning Benchmarks'));
    const mile = await waitFor(() => page.getByDisplayValue('7:00')) as HTMLInputElement;
    return { page, mile };
  };
  const saves = (page: Awaited<ReturnType<typeof open>>['page']) => page.fake.writes.filter((w) => w.table === 'athlete_profiles' && w.op === 'upsert').map((w) => w.payload as { conditioning?: Record<string, string> });

  it('is named on the screen and the save is refused', async () => {
    const { page, mile } = await open();
    fireEvent.change(mile, { target: { value: '775' } });
    fireEvent.blur(mile);
    await waitFor(() => expect(page.getByText('Use minutes:seconds, e.g. 7:10')).toBeTruthy());
    expect(mile.value).toBe('775');
    fireEvent.click(page.getByText(/Finish Step 2 — unlock my evaluation/));
    await waitFor(() => expect(page.container.textContent).toMatch(/1 Mile Run: Use minutes:seconds, e\.g\. 7:10\. Fix it under Conditioning Benchmarks/));
    await tick();
    expect(saves(page)).toEqual([]);
    expectNoCrash(page);
  });

  it('typed without its colon becomes the time that was meant, and is saved', async () => {
    const { page, mile } = await open();
    fireEvent.change(mile, { target: { value: '710' } });
    fireEvent.blur(mile);
    await waitFor(() => expect(mile.value).toBe('7:10'));
    fireEvent.click(page.getByText(/Finish Step 2 — unlock my evaluation/));
    await waitFor(() => expect(saves(page).length).toBe(1));
    expect(saves(page)[0].conditioning?.['1_mile_run']).toBe('7:10');
    expectNoCrash(page);
  });
});

describe('Program day: a metcon result that cannot be read', () => {
  it('is refused with the reason and nothing is sent', async () => {
    const page = await openPage({
      data: { userId: USER, tables: programTables({ weeks: [[1, 1, 'written'], [1, 2, 'outline']] }, ['programming', 'ai_chat', 'nutrition']) },
      path: '/day/m1w1d1', route: '/day/:workoutId', element: (s) => <DayPage session={s} />,
    });
    const sent: string[] = [];
    page.fake.client.functions.invoke = ((name: string) => { sent.push(name); return Promise.resolve({ data: null, error: null }); }) as never;
    for (const b of page.getAllByRole('button', { name: 'Log block' })) fireEvent.click(b);
    const result = await waitFor(() => page.getByPlaceholderText('e.g. 5+18')) as HTMLInputElement;
    const saveIt = () => { for (const b of page.getAllByRole('button', { name: 'Save block' }) as HTMLButtonElement[]) if (!b.disabled) fireEvent.click(b); };
    for (const typed of ['abc', '5']) {
      fireEvent.change(result, { target: { value: typed } });
      saveIt();
      await waitFor(() => expect(page.getByText('Enter rounds+reps, e.g. 5+18. For exactly 5 rounds, enter 5+0.')).toBeTruthy());
      await tick();
      expect(sent.filter((n) => n === 'save-workout-block')).toEqual([]);
    }
    // The message goes as soon as the result is retyped.
    fireEvent.change(result, { target: { value: '5+12' } });
    await waitFor(() => expect(page.queryByText(/Enter rounds\+reps/)).toBeNull());
    expectNoCrash(page);
  });
});

describe('Engine day: the output a member types', () => {
  const now = new Date().toISOString();
  const tables = {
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
  const openLog = async (day: number, down = false) => {
    // The server scores and saves: the stand-in is the server's own scoring over these tables.
    const save = engineSessionSave(tables);
    const sent: Record<string, unknown>[] = [];
    holder.fake = fakeSupabase({ userId: USER, tables, functions: { 'engine-session-save': (body: unknown) => { sent.push(body as Record<string, unknown>); return down ? { error: 'The session could not be saved.' } : save.answer(body); } } });
    const view = render(
      <MemoryRouter initialEntries={[`/engine/training/${day}`]}>
        <EntitlementsProvider userId={USER}>
          <ErrorBoundary>
            <Routes><Route path="/engine/training/:dayNumber" element={<EngineTrainingDayPage session={holder.fake.session as never} />} /></Routes>
          </ErrorBoundary>
        </EntitlementsProvider>
      </MemoryRouter>,
    );
    fireEvent.click(await waitFor(() => { const b = view.getByText('See workout').closest('button') as HTMLButtonElement; expect(b.disabled).toBe(false); return b; }, { timeout: 8000 }));
    fireEvent.click(await waitFor(() => view.getByText('Log without the timer'), { timeout: 8000 }));
    const output = await waitFor(() => view.getByPlaceholderText('e.g. 150')) as HTMLInputElement;
    // Nothing is written by the page itself, and nothing has been saved by the server.
    const sessions = () => [...holder.fake.writes.filter((w) => w.table === 'engine_workout_sessions' || w.table === 'engine_time_trials'), ...save.saved];
    return { view, output, sessions, sent, save };
  };

  it('a training day: empty is refused, and a number far from the target is asked about first', async () => {
    const { view, output, sessions } = await openLog(2);
    fireEvent.click(view.getByText('Save Session'));
    await waitFor(() => expect(view.getByText('Enter your meters for this session.')).toBeTruthy());
    fireEvent.change(output, { target: { value: '25' } });
    await waitFor(() => expect(view.queryByText('Enter your meters for this session.')).toBeNull());
    fireEvent.click(view.getByText('Save Session'));
    await waitFor(() => expect(view.getByText(/^That is \d+% of your target\. Check the number/)).toBeTruthy());
    expect(view.getByText('Save anyway')).toBeTruthy();
    // Retyping withdraws the question; a number near the target is not asked about.
    fireEvent.change(output, { target: { value: '1700' } });
    await waitFor(() => expect(view.queryByText(/of your target/)).toBeNull());
    expect(view.getByText('Save Session')).toBeTruthy();
    await tick();
    expect(sessions()).toEqual([]);
    expect(view.queryByText('Something went wrong')).toBeNull();
  });

  it('a time trial: the result is spelled out before it becomes the baseline', async () => {
    const { view, output, sessions } = await openLog(1);
    fireEvent.change(output, { target: { value: '255' } });
    fireEvent.click(view.getByText('Save Baseline'));
    await waitFor(() => expect(view.getByText(/^255 meters in 10:00: 25\.5 meters\/min · 19:36\/500m\. Every later target is set from this\. Save it as your baseline\?$/)).toBeTruthy());
    expect(view.getByText('Yes, save my baseline')).toBeTruthy();
    await tick();
    expect(sessions()).toEqual([]);
    expect(view.queryByText('Something went wrong')).toBeNull();
  });
  // 2026-12-16: the server scores and saves the session; the page sends what was typed.
  it('saving sends what was typed and no figure of the page\'s own; effort only when a number was tapped', async () => {
    const { view, output, sent, save } = await openLog(2);
    fireEvent.change(output, { target: { value: '1700' } });
    // The pace line is the server's words, once typing pauses.
    await waitFor(() => expect(view.getByText(/^Pace: 212\.5 meters\/min · 2:21\/500m$/)).toBeTruthy(), { timeout: 4000 });
    fireEvent.click(view.getByText('Save Session'));
    await waitFor(() => expect(view.getByText('Workout Complete')).toBeTruthy(), { timeout: 8000 });
    const body = sent.filter((b) => b.check !== true).at(-1)!;
    expect(body.total_output).toBe(1700);
    expect(body.perceived_exertion).toBeNull(); // the scale was not touched: nothing is saved for it
    for (const worked of ['target_pace', 'actual_pace', 'performance_ratio', 'calculated_rpm', 'workout_data', 'program_day']) expect(worked in body, worked).toBe(false);
    expect(save.saved.length).toBe(1);
    expect(holder.fake.writes.filter((w) => /^engine_|athlete_profiles/.test(w.table) && w.table !== 'engine_user_modality_preferences')).toEqual([]);
  }, 20000);

  it('a tapped effort is sent as tapped', async () => {
    const { view, output, sent } = await openLog(2);
    fireEvent.change(output, { target: { value: '1700' } });
    fireEvent.click(view.getByRole('button', { name: '7' }));
    fireEvent.click(view.getByText('Save Session'));
    await waitFor(() => expect(view.getByText('Workout Complete')).toBeTruthy(), { timeout: 8000 });
    expect(sent.filter((b) => b.check !== true).at(-1)!.perceived_exertion).toBe(7);
  }, 20000);

  it('a save that fails is said, and the session is not shown as complete', async () => {
    const { view, output } = await openLog(2, true);
    fireEvent.change(output, { target: { value: '1700' } });
    fireEvent.click(view.getByText('Save Session'));
    await waitFor(() => expect(view.getByText('The session could not be saved.')).toBeTruthy());
    expect(view.queryByText('Workout Complete')).toBeNull();
    expect(view.getByText('Save Session')).toBeTruthy();
  }, 20000);

  // 2026-12-11: one tap on Skip to End, beside Pause, ended the session.
  it('the timer: Skip to End asks first, and the session goes on if they keep going', async () => {
    holder.fake = fakeSupabase({ userId: USER, tables });
    const view = render(
      <MemoryRouter initialEntries={['/engine/training/2']}>
        <EntitlementsProvider userId={USER}>
          <ErrorBoundary>
            <Routes><Route path="/engine/training/:dayNumber" element={<EngineTrainingDayPage session={holder.fake.session as never} />} /></Routes>
          </ErrorBoundary>
        </EntitlementsProvider>
      </MemoryRouter>,
    );
    fireEvent.click(await waitFor(() => { const b = view.getByText('See workout').closest('button') as HTMLButtonElement; expect(b.disabled).toBe(false); return b; }, { timeout: 8000 }));
    fireEvent.click(await waitFor(() => view.getByText('Start Workout'), { timeout: 8000 }));
    fireEvent.click(await waitFor(() => view.getByText('Start')));
    fireEvent.click(await waitFor(() => view.getByText('Skip to End'), { timeout: 8000 }));
    // Asked, not ended: the results form is not open.
    expect(view.getByText(/End this session now and log your result\?/)).toBeTruthy();
    expect(view.queryByText('Log Results')).toBeNull();
    fireEvent.click(view.getByText('Keep going'));
    await waitFor(() => expect(view.queryByText(/End this session now/)).toBeNull());
    expect(view.getByText('Skip to End')).toBeTruthy();
    expect(view.queryByText('Log Results')).toBeNull();
    // The second tap ends it.
    fireEvent.click(view.getByText('Skip to End'));
    fireEvent.click(view.getByText('End session'));
    await waitFor(() => expect(view.getByText('Log Results')).toBeTruthy());
    expect(view.queryByText('Something went wrong')).toBeNull();
  }, 20000);
});
