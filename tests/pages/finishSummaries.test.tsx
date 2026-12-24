/**
 * What a member sees when a session ends.
 *
 * 2026-12-11: finishing a program day ended without a word ("Done" went back
 * to the week list), and the Engine finish screen gave a verdict without the
 * numbers, or nothing at all on a day with no target.
 * Run: npm run test:pages
 */
import { engineSessionSave } from './engineDayAnswer';
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import DayPage from '../../src/pages/DayPage';
import EngineTrainingDayPage from '../../src/pages/EngineTrainingDayPage';
import ErrorBoundary from '../../src/components/ErrorBoundary';
import { EntitlementsProvider } from '../../src/hooks/useEntitlements';
import { fakeSupabase } from './fakeSupabase';
import { holder } from './holder';
import { openPage, expectNoCrash, USER } from './harness';
import { programTables } from './fixtures';
import { CHAT_ENDPOINT } from '../../src/lib/supabase';

const entry = (block: string, movement: string, o: Record<string, unknown>) => ({
  id: `${block}-${movement}-${o.set_number ?? 0}`, log_id: 'log-d1', block_id: block, movement, set_number: null, reps: null, hold_seconds: null,
  distance: null, weight: null, rpe: null, calories: null, faults_observed: null, completed: true, skip_reason: null, ...o,
});
const BLOCKS = [
  { id: 'lb1', log_id: 'log-d1', sort_order: 1, block_type: 'strength', rx: false, rpe: 7, notes: null, score: null, capped: false },
  { id: 'lb2', log_id: 'log-d1', sort_order: 2, block_type: 'metcon', rx: true, rpe: 8, notes: null, score: null, capped: false },
  { id: 'lb3', log_id: 'log-d1', sort_order: 3, block_type: 'metcon', rx: true, rpe: 9, notes: null, score: '6+4', capped: false, percentile: 61, median_benchmark: '5+10', excellent_benchmark: '7+0' },
];
const ENTRIES = [
  ...[1, 2, 3, 4, 5].map((n) => entry('lb1', 'Back Squat', { set_number: n, reps: 5, weight: 100 })),
  entry('lb2', 'Kettlebell Swing', { reps: 60, weight: 24 }),
  entry('lb3', 'Wall Ball', { reps: 124, weight: 9 }),
];
/** Day 1 of a written week, with the first `logged` of its three loggable blocks logged. */
const openDay = (logged: number) => {
  const tables = programTables({ weeks: [[1, 1, 'written'], [1, 2, 'outline']], ...(logged > 0 ? { loggedDays: [1] } : {}) }, ['programming', 'ai_chat']);
  if (logged > 0) {
    const kept = BLOCKS.slice(0, logged);
    tables.workout_log_blocks = kept as never;
    tables.workout_log_entries = ENTRIES.filter((e) => kept.some((b) => b.id === e.block_id)) as never;
    if (logged < 3) (tables.workout_logs as Array<{ status: string }>)[0].status = 'in_progress';
  }
  return openPage({ data: { userId: USER, tables }, path: '/day/m1w1d1', route: '/day/:workoutId', element: (s) => <DayPage session={s} /> });
};
const card = () => document.querySelector('.day-progress-card');

describe('program day: what the day page says about where the day stands', () => {
  it('every block logged: "Day complete", a line per block, and the next day one tap away', async () => {
    const page = await openDay(3);
    await waitFor(() => expect(card()?.textContent).toMatch(/Day complete · Week 1 · Day 1/));
    const text = () => card()?.textContent ?? '';
    expect(text()).toMatch(/Strength5×5 at 100 kg · RPE 7/);
    expect(text()).toMatch(/Metcon60 reps at 24 kg · RPE 8/);
    expect(text()).toMatch(/Metcon6\+4 · Rx · RPE 9/);
    expect(text()).not.toMatch(/percentile/);
    await waitFor(() => expect(text()).toMatch(/Next up: Week 1 · Day 2/));
    fireEvent.click(page.getByText('Open it →'));
    // Day 2 has nothing logged: its page opens, with no card.
    await waitFor(() => expect(page.container.textContent).toMatch(/Day 2/));
    await waitFor(() => expect(card()).toBeNull());
    expectNoCrash(page);
  });

  it('"Review this session" asks the coach for the member, once per tap, and only on a finished day', async () => {
    const asked: string[] = [];
    const sse = [{ type: 'delta', text: 'Solid day: every squat set held at 100 kg.' }, { type: 'done', message_id: 'm1' }].map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
      if (String(url) === CHAT_ENDPOINT) { asked.push(JSON.parse(String(init?.body)).question); return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }); }
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    try {
      const page = await openDay(3);
      await waitFor(() => expect(card()?.textContent).toMatch(/Day complete/));
      fireEvent.click(page.getByText('Review this session'));
      await waitFor(() => expect(page.container.textContent).toContain('Solid day: every squat set held at 100 kg.'), { timeout: 4000 });
      // The question is shown as the member's own, and went to the coach once.
      expect(page.container.textContent).toContain('Review this session: how did I do today?');
      expect(asked).toEqual(['Review this session: how did I do today?']);
      fireEvent.click(page.getByText('Review this session'));
      await waitFor(() => expect(asked.length).toBe(2), { timeout: 4000 });
      expectNoCrash(page);
    } finally { globalThis.fetch = realFetch; }
  });

  it('a day not finished has no review button', async () => {
    const page = await openDay(2);
    await waitFor(() => expect(card()?.textContent).toMatch(/2 of 3 blocks logged/));
    expect(page.queryByText('Review this session')).toBeNull();
  });

  it('a hidden block is not shown, does not hold the day open, and one line says it is hidden', async () => {
    const tables = programTables({ weeks: [[1, 1, 'written'], [1, 2, 'outline']], loggedDays: [1] }, ['programming', 'ai_chat']);
    // The member logged the first two blocks and had the coach hide the third.
    const kept = BLOCKS.slice(0, 2);
    tables.workout_log_blocks = kept as never;
    tables.workout_log_entries = ENTRIES.filter((e) => kept.some((b) => b.id === e.block_id)) as never;
    (tables.program_blocks_v2 as Array<Record<string, unknown>>).find((b) => b.id === 'm1w1d1-b3')!.hidden = true;
    const page = await openPage({ data: { userId: USER, tables }, path: '/day/m1w1d1', route: '/day/:workoutId', element: (s) => <DayPage session={s} /> });
    await waitFor(() => expect(card()?.textContent).toMatch(/Day complete/));
    expect(document.querySelector('.day-hidden-line')?.textContent).toBe('Metcon block hidden. Ask the coach to show it.');
    // The hidden block's own text is nowhere on the page.
    expect(page.container.textContent).not.toContain('AMRAP 12');
    expectNoCrash(page);
  });

  it('some blocks logged: how many, and which are left', async () => {
    const page = await openDay(1);
    await waitFor(() => expect(card()?.textContent).toMatch(/1 of 3 blocks logged\. Still to log: Metcon, Metcon\./));
    expect(card()?.textContent).not.toMatch(/Day complete/);
    expect(card()?.textContent).not.toMatch(/Next up/);
    expectNoCrash(page);
  });

  it('nothing logged: no card', async () => {
    const page = await openDay(0);
    await waitFor(() => expect(page.getAllByRole('button', { name: 'Log block' }).length).toBeGreaterThanOrEqual(3));
    expect(card()).toBeNull();
    expectNoCrash(page);
  });

  it('the first tap on RPE lands on 7', async () => {
    const page = await openDay(0);
    fireEvent.click((await waitFor(() => page.getAllByRole('button', { name: 'Log block' })))[0]);
    fireEvent.click((await waitFor(() => page.getAllByRole('button', { name: 'Raise RPE' })))[0]);
    await waitFor(() => expect(page.getAllByRole('button', { name: 'Raise RPE' })[0].previousElementSibling?.textContent).toBe('7'));
    expectNoCrash(page);
  });
});

describe('program day: a weight edited by hand', () => {
  // 2026-12-11: the snatch edited to 115 lb still read "(72%)", the share of
  // 1RM worked out for the weight it replaced.
  it('drops the percentage that belonged to the old weight', async () => {
    const tables = programTables({ weeks: [[1, 1, 'written'], [1, 2, 'outline']] }, ['programming', 'ai_chat']);
    (tables.program_movements_v2 as Array<Record<string, unknown>>).find((m) => m.id === 'm1w1d1-m1')!.target_pct_1rm = 72;
    // The server saves a hand edit (program-edit); the page writes nothing itself.
    const sent: Array<{ action: string; patch?: unknown }> = [];
    const functions = { 'program-edit': (body: unknown) => { sent.push(body as { action: string; patch?: unknown }); return { ok: true, saved: { weight: 90, target_pct_1rm: null } }; } };
    const page = await openPage({ data: { userId: USER, tables, functions }, path: '/day/m1w1d1', route: '/day/:workoutId', element: (s) => <DayPage session={s} /> });
    await waitFor(() => expect(page.container.textContent).toMatch(/\(72%\)/));
    fireEvent.click(page.getAllByRole('button', { name: 'Edit block' })[0]);
    const weight = await waitFor(() => page.getByDisplayValue('100')) as HTMLInputElement;
    fireEvent.change(weight, { target: { value: '90' } });
    fireEvent.blur(weight);
    await waitFor(() => {
      expect(sent.find((x) => x.action === 'movement_update')?.patch).toEqual({ weight: 90 }); // the server clears the percentage (program-edit.ts) and says what it saved
    });
    fireEvent.click(page.getByRole('button', { name: 'Done editing block' }));
    await waitFor(() => expect(page.container.textContent).not.toMatch(/\(72%\)/));
    expectNoCrash(page);
  });
});

describe('Engine day: the finish screen', () => {
  const now = new Date().toISOString();
  const tables = (sessionsSaved = false) => ({
    profiles: [{ id: USER, role: 'user', full_name: 'Engine Member', email: 'engine@example.com', timezone: 'UTC' }],
    user_entitlements: ['engine', 'ai_chat'].map((feature, i) => ({ id: `e${i}`, user_id: USER, feature, source: 'admin', expires_at: null })),
    athlete_profiles: [{ user_id: USER, engine_program_version: 'main_5day', engine_current_day: 1, engine_months_unlocked: 1, engine_goal: null, engine_ai_sequencing: false, engine_restarts: null, engine_targets_v2: false, units: 'lbs' }],
    engine_program_mapping: [1, 2].map((n) => ({ id: `m${n}`, engine_program_id: 'main_5day', program_sequence_order: n, engine_workout_day_number: n, month: 1, week_number: 1 })),
    engine_workouts: [
      { id: 'w1', program_type: 'main_5day', day_number: 1, day_type: 'interval', phase: 1, set_rest_seconds: 180, base_intensity_percent: 85, month: 1, block_count: 1, block_1_params: { rounds: 4, workDuration: 120, restDuration: 60, paceRange: [0.8, 0.9] } },
      { id: 'w2', program_type: 'main_5day', day_number: 2, day_type: 'max_aerobic_power', phase: 1, set_rest_seconds: 180, base_intensity_percent: 85, month: 1, block_count: 1, block_1_params: { rounds: 4, workDuration: 120, restDuration: 60, paceRange: [0.8, 0.9] } },
    ],
    engine_day_types: [{ id: 'interval', name: 'Interval', max_duration_minutes: 40 }, { id: 'max_aerobic_power', name: 'Max Aerobic Power', max_duration_minutes: 40 }],
    engine_user_modality_preferences: [{ id: 'p1', user_id: USER, modality: 'last_selected', primary_unit: 'meters', secondary_unit: 'c2_row_erg' }],
    engine_time_trials: sessionsSaved ? [] : [{ id: 't1', user_id: USER, modality: 'c2_row_erg', units: 'meters', total_output: 2550, calculated_rpm: 255, is_current: true, date: now.slice(0, 10), created_at: now }],
    engine_user_performance_metrics: [], engine_workout_sessions: [], engine_user_day_overrides: [],
    engine_programs: [{ id: 'main_5day', name: 'Year of the Engine', days_per_week: 5 }],
  });
  const finish = async (day: number, output: string, noBaseline = false) => {
    const t = tables(noBaseline);
    holder.fake = fakeSupabase({ userId: USER, tables: t, functions: { 'engine-session-save': engineSessionSave(t).answer } });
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
    fireEvent.change(await waitFor(() => view.getByPlaceholderText('e.g. 150')), { target: { value: output } });
    fireEvent.click(view.getByText('Save Session'));
    await waitFor(() => expect(view.getByText('Workout Complete')).toBeTruthy(), { timeout: 8000 });
    return view;
  };

  it('with a target: the output, the target and the percentage, and the next day by name', async () => {
    const view = await finish(1, '1700');
    const line = await waitFor(() => view.getByText(/of target$/));
    expect(line.textContent).toMatch(/^1,700 of [\d,]+ meters · \d+% of target$/);
    expect(view.getByText('Next: Day 2 · Max Aerobic Power')).toBeTruthy();
    expect(view.queryByText('Something went wrong')).toBeNull();
  }, 20000);

  it('the program\'s last day offers no next day', async () => {
    const view = await finish(2, '1700');
    expect(view.queryByText(/^Next: Day/)).toBeNull();
    expect(view.getByText('Back to Dashboard')).toBeTruthy();
  }, 20000);

  it('with no time trial on the machine: it says why there is no target', async () => {
    const view = await finish(1, '1700', true);
    expect(view.getByText('No time trial on this machine yet, so there was no target.')).toBeTruthy();
    expect(view.queryByText(/of target$/)).toBeNull();
  }, 20000);
});
