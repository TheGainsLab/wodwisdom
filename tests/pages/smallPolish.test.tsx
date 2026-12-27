/**
 * A batch of small fixes from user testing (2026-12-11). Each test names the
 * fault it covers.
 * Run: npm run test:pages
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import AthletePage from '../../src/pages/AthletePage';
import ProgramDetailPage from '../../src/pages/ProgramDetailPage';
import EngineDashboardPage from '../../src/pages/EngineDashboardPage';
import EngineLeaderboardPage from '../../src/pages/EngineLeaderboardPage';
import EngineTrainingDayReviewPage from '../../src/pages/EngineTrainingDayReviewPage';
import ProgramsFeaturePage from '../../src/pages/features/ProgramsFeaturePage';
import ErrorBoundary from '../../src/components/ErrorBoundary';
import { EntitlementsProvider } from '../../src/hooks/useEntitlements';
import { fakeSupabase } from './fakeSupabase';
import { engineDashboard } from './engineDayAnswer';
import { holder } from './holder';
import { openPage, expectNoCrash, USER } from './harness';
import { programTables, P } from './fixtures';

const profileTables = (profile: Record<string, unknown> | null, evaluated = false) => {
  const base = programTables({ weeks: [] as never }, ['programming', 'ai_chat', 'nutrition']);
  return {
    ...base, programs: [], program_workouts: [], program_month_skeletons: [], training_evaluations: [],
    profile_evaluations: evaluated ? base.profile_evaluations : [],
    athlete_profiles: profile ? [{ user_id: USER, eval_credits_remaining: 1, equipment: {}, athletic_reviewed_at: null, ...profile }] : [],
  };
};
const openProfile = (profile: Record<string, unknown> | null, evaluated = false) =>
  openPage({ data: { userId: USER, tables: profileTables(profile, evaluated) }, path: '/profile', route: '/profile', element: (s) => <AthletePage session={s} /> });
const note = () => [...document.querySelectorAll('.save-note')].map((n) => n.textContent);

describe('Profile: a save that leaves something the step still needs', () => {
  // P1-02: "Save Basics" with nothing entered did nothing a member could see.
  // 2026-12-15 (founder): gender is asked, never assumed. The section does
  // not save until Male or Female is tapped, and it says so.
  it('Save Basics with no gender tapped: nothing is saved, and it says to tap one', async () => {
    const page = await openProfile(null);
    fireEvent.click(page.getByText('Basics'));
    fireEvent.click(await waitFor(() => page.getByText('Save Basics')));
    await waitFor(() => expect(note()).toEqual(['Tap Male or Female to save this section. Nothing was saved.']));
    // Step 1 stays open: the fields are still on screen.
    expect(page.getByText('Save Basics')).toBeTruthy();
    expectNoCrash(page);
  });

  it('Save Basics with a gender tapped and the rest empty: says it saved, and names what is missing', async () => {
    const page = await openProfile(null);
    fireEvent.click(page.getByText('Basics'));
    fireEvent.click(await waitFor(() => page.getByText('Female')));
    fireEvent.click(page.getByText('Save Basics'));
    await waitFor(() => expect(note()).toEqual(['Saved. Add your age, height and bodyweight to run your free evaluation.']));
    expect(page.getByText('Save Basics')).toBeTruthy();
    expectNoCrash(page);
  });

  // P1-03: after saving Step 1 the member had to scroll past it and open Step 2 themselves.
  it('Save Basics with everything in: Step 1 closes and Step 2 opens', async () => {
    const page = await openProfile(null);
    fireEvent.click(page.getByText('Basics'));
    const boxes = await waitFor(() => { const b = page.container.querySelectorAll('input[type="number"]'); expect(b.length).toBeGreaterThanOrEqual(3); return b; });
    fireEvent.change(boxes[0], { target: { value: '51' } });
    fireEvent.change(boxes[1], { target: { value: '75' } });
    fireEvent.change(boxes[2], { target: { value: '225' } });
    fireEvent.click(page.getByText('Male'));
    fireEvent.click(page.getByText('Save Basics'));
    await waitFor(() => expect(page.getByText(/1RM Lifts/)).toBeTruthy());
    expect(page.queryByText('Save Basics')).toBeNull();
    expect(note()).toEqual([]);
    expectNoCrash(page);
  });

  // P1-06: the MM:SS fields opened the letter keyboard on a phone.
  it('time fields ask the phone for the number pad', async () => {
    const page = await openProfile({ units: 'lbs', age: 51, height: 75, bodyweight: 225, gender: 'male' });
    fireEvent.click(page.getByText('Your Numbers'));
    fireEvent.click(await waitFor(() => page.getByText('Conditioning Benchmarks')));
    const mile = await waitFor(() => page.container.querySelector('[data-number-field="1_mile_run"]') as HTMLInputElement);
    expect(mile.getAttribute('inputmode')).toBe('numeric');
    // Calories are a number field already.
    expect((page.container.querySelector('[data-number-field="1min_bike_cals"]') as HTMLInputElement).getAttribute('inputmode')).toBeNull();
  });
});

describe('Profile, Step 3: a required field left blank', () => {
  // P1-09: with days per week blank, Save did nothing visible; with the goal
  // blank, Save closed the section with no tick and no message.
  const READY = { units: 'lbs', age: 51, height: 75, bodyweight: 225, gender: 'male', athletic_reviewed_at: '2026-11-20T10:00:00.000Z', lifts: {}, skills: {}, conditioning: {}, days_per_week: null, goal: '', t3_intro_seen_at: '2026-11-20T10:00:00.000Z' };
  const openStep3 = async () => {
    const page = await openProfile(READY, true);
    fireEvent.click(page.getByText('AI Programming', { selector: 'h2' }));
    return page;
  };

  // Owner, 2026-12-19: the schedule cannot be saved without days per week.
  it('training days blank: not saved, the section stays open, and the member is told what to enter', async () => {
    const page = await openStep3();
    fireEvent.click(await waitFor(() => page.getByText('Days per week and session length')));
    // The session length is 60 from the start, as a real value.
    expect(page.container.textContent).toMatch(/60 min/);
    const saves = await waitFor(() => { const b = page.getAllByRole('button', { name: 'Save' }); expect(b.length).toBeGreaterThan(0); return b; });
    fireEvent.click(saves[0]);
    await waitFor(() => expect(page.container.textContent).toMatch(/Training days per week: enter a whole number from 2 to 6 before saving your schedule\./));
    expect(page.fake.writes.some((w) => w.table === 'athlete_profiles' && w.op === 'upsert')).toBe(false);
    expect(page.getAllByRole('button', { name: 'Save' }).length).toBeGreaterThan(0);
    expectNoCrash(page);
  });

  it('goal blank: saved, the section stays open, and the line says what to add', async () => {
    const page = await openStep3();
    fireEvent.click(await waitFor(() => page.getByText(/Tell us what you.re working toward/)));
    const saves = await waitFor(() => { const b = page.getAllByRole('button', { name: 'Save' }); expect(b.length).toBeGreaterThan(0); return b; });
    fireEvent.click(saves[saves.length - 1]);
    await waitFor(() => expect(note()).toEqual(['Saved. Add your goal before building a program.']));
    // Still open: the Save button is still there.
    expect(page.getAllByRole('button', { name: 'Save' }).length).toBeGreaterThan(0);
    expectNoCrash(page);
  });
});

describe('Program page: the intro card', () => {
  // The coach makes a change and offers Undo; it no longer waits for approval.
  it('describes how changes work now', async () => {
    const tables = programTables({ weeks: [[1, 1, 'written'], [1, 2, 'outline']] }, ['programming', 'ai_chat']);
    (tables.athlete_profiles[0] as Record<string, unknown>).program_intro_seen_at = null;
    const page = await openPage({ data: { userId: USER, tables }, path: `/programs/${P}`, route: '/programs/:id', element: (s) => <ProgramDetailPage session={s} /> });
    await waitFor(() => expect(page.container.textContent).toMatch(/ask for changes — the coach makes them, and you can undo any of them\./));
    expect(page.container.textContent).not.toMatch(/the coach proposes, you approve/);
    expectNoCrash(page);
  });
});

describe('Engine: small fixes', () => {
  const now = new Date().toISOString();
  const engineTables = {
    profiles: [{ id: USER, role: 'user', full_name: 'Engine Member', email: 'engine@example.com', timezone: 'UTC' }],
    user_entitlements: ['engine', 'ai_chat'].map((feature, i) => ({ id: `e${i}`, user_id: USER, feature, source: 'admin', expires_at: null })),
    athlete_profiles: [{ user_id: USER, engine_program_version: 'main_5day', engine_current_day: 2, engine_months_unlocked: 1, engine_goal: null, engine_ai_sequencing: false, engine_restarts: null, engine_targets_v2: false, units: 'lbs' }],
    engine_program_mapping: [1, 2, 3].map((n) => ({ id: `m${n}`, engine_program_id: 'main_5day', program_sequence_order: n, engine_workout_day_number: n, month: 1, week_number: 1 })),
    engine_workouts: [1, 2, 3].map((n) => ({ id: `w${n}`, program_type: 'main_5day', day_number: n, day_type: 'interval', phase: 1, set_rest_seconds: 180, base_intensity_percent: 85, month: 1, block_count: 1, block_1_params: { rounds: 4, workDuration: 120, restDuration: 60, paceRange: [0.8, 0.9] } })),
    engine_day_types: [{ id: 'interval', name: 'Interval', max_duration_minutes: 40 }],
    engine_user_modality_preferences: [], engine_time_trials: [], engine_user_performance_metrics: [], engine_user_day_overrides: [],
    engine_workout_sessions: [{ id: 's1', user_id: USER, program_version: 'main_5day', completed: true, date: now.slice(0, 10), created_at: now, day_type: 'interval', modality: 'echo_bike', units: 'cal', sequence_position: 1, program_day_number: 1 }],
    engine_programs: [{ id: 'main_5day', name: 'Year of the Engine', days_per_week: 5 }],
  };
  const show = (path: string, route: string, el: (s: never) => React.ReactElement, rpc?: Record<string, unknown>) => {
    holder.fake = fakeSupabase({ userId: USER, tables: engineTables, rpc, functions: { 'engine-dashboard': engineDashboard(engineTables) } });
    let at = path;
    const Where = () => { at = window.location.pathname; return null; };
    void Where;
    return render(
      <MemoryRouter initialEntries={[path]}>
        <EntitlementsProvider userId={USER}>
          <ErrorBoundary>
            <Routes>
              <Route path={route} element={el(holder.fake.session as never)} />
              <Route path="*" element={<div>went elsewhere</div>} />
            </Routes>
          </ErrorBoundary>
        </EntitlementsProvider>
      </MemoryRouter>,
    );
  };

  // P2-09: "0% · 432 days" was the first thing on the dashboard.
  it('the dashboard has no whole-program progress bar, and still counts days trained', async () => {
    const view = show('/engine', '/engine', (s) => <EngineDashboardPage session={s} />);
    await waitFor(() => expect(view.getByText('Days trained')).toBeTruthy(), { timeout: 8000 });
    expect(view.getByText('Current Day')).toBeTruthy();
    expect(view.getByText('Month 1')).toBeTruthy();
    // The server's figures: on day 2, one session logged, one of three days ticked.
    expect([...view.container.querySelectorAll('.engine-stat-value')].map((x) => x.textContent)).toEqual(['2', '1']);
    expect(view.container.textContent).toContain('33% · week 1 of 1');
    expect(view.queryByText('Overall Progress')).toBeNull();
    expect(view.container.textContent).not.toMatch(/\d+% · \d+ days/);
    expect(view.queryByText('Something went wrong')).toBeNull();
  });

  it('the dashboard shows only a warning when it cannot be loaded: no Day 1, no 0 days trained', async () => {
    holder.fake = fakeSupabase({ userId: USER, tables: engineTables });
    const view = render(
      <MemoryRouter initialEntries={['/engine']}>
        <EntitlementsProvider userId={USER}>
          <ErrorBoundary>
            <Routes><Route path="/engine" element={<EngineDashboardPage session={holder.fake.session as never} />} /></Routes>
          </ErrorBoundary>
        </EntitlementsProvider>
      </MemoryRouter>,
    );
    await waitFor(() => expect(view.getByText("We couldn't load your Engine progress.")).toBeTruthy(), { timeout: 8000 });
    expect(view.getByText('Try again')).toBeTruthy();
    expect(view.queryByText('Days trained')).toBeNull();
    expect(view.queryByText('Current Day')).toBeNull();
    expect(view.queryByText(/Start Day/)).toBeNull();
  });

  // P2-10: rows with tied ranks shared a key ("two children with the same key").
  it('the leaderboard shows tied ranks without a duplicate-key error', async () => {
    const errors: string[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { errors.push(a.map(String).join(' ')); });
    const row = (rnk: number, name: string, viewer = false) => ({ rnk, display_name: name, days: 10 - rnk, is_viewer: viewer });
    const view = show('/engine/leaderboard', '/engine/leaderboard', (s) => <EngineLeaderboardPage session={s} />, {
      engine_leaderboard_days: [row(1, 'A'), row(2, 'B'), row(2, 'C'), row(4, 'D'), row(4, 'E', true)],
      engine_leaderboard_tt_buckets: [], engine_leaderboard_tt_improvement_buckets: [],
    });
    await waitFor(() => expect(view.getByText('C')).toBeTruthy(), { timeout: 8000 });
    expect(view.getByText('B')).toBeTruthy();
    await new Promise((r) => setTimeout(r, 50));
    spy.mockRestore();
    expect(errors.filter((e) => /same key/.test(e))).toEqual([]);
    expect(view.queryByText('Something went wrong')).toBeNull();
  });

  // P4-12: the coach view's only back arrow is hidden at phone width.
  it('the coach view has a visible way back to the day', async () => {
    const view = show('/engine/training/2/review', '/engine/training/:dayNumber/review', (s) => <EngineTrainingDayReviewPage session={s} />);
    const back = await waitFor(() => view.getByText('Back to Day 2'), { timeout: 8000 });
    fireEvent.click(back);
    await waitFor(() => expect(view.getByText('went elsewhere')).toBeTruthy());
  });
});

describe('Programming sales page: the coach section', () => {
  // The coach's change is saved at once, with Undo. The page used to promise
  // a review step ("You review it and tap Apply") that no longer exists.
  it('does not say the coach proposes a change for the member to apply', async () => {
    const page = await openPage({ data: { userId: USER, tables: programTables({ weeks: [] as never }, []) }, path: '/features/programs', route: '/features/programs', element: () => <ProgramsFeaturePage signedIn /> });
    await waitFor(() => expect(page.getByText('Coach, every block.')).toBeTruthy());
    expect(document.body.textContent).not.toMatch(/proposes the revised block|tap Apply/);
    expect(page.getByText('Your program updates — and stays your program.')).toBeTruthy();
    expectNoCrash(page);
  });
});
