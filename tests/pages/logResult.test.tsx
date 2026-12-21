/**
 * A logged competition result is saved whole by the server (stage 6b). The
 * form makes one call, shows the server's answer, and writes nothing itself.
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import { openPage, expectNoCrash, access, USER } from './harness';
import LogResultForm from '../../src/components/competitionHistory/LogResultForm';

const WORKOUT = { competition_workout_id: 'w-men', label: '2018 Open 18.1', scoring_unit: 'reps' as const, is_dual_scoring: false, time_cap_seconds: null };
const STATUS = { signed_in: true, plans: [], limits: {}, day: { timezone: 'America/Los_Angeles', timezone_on_file: true, date: '2026-12-17', starts_at: '', ends_at: '' } };

const open = async (log: (body: unknown) => unknown) => {
  const calls: Array<{ name: string; body: unknown }> = [];
  const logged: string[] = [];
  const view = await openPage({
    data: {
      userId: USER,
      tables: { athlete_profiles: [{ user_id: USER }], user_entitlements: access('programming'), competition_workout_results: [] },
      functions: {
        'account-status': () => STATUS,
        'competition-catalog': () => ({ workouts: [] }),
        'competition-placement': (body: unknown) => { calls.push({ name: 'competition-placement', body }); return null; },
        'log-throwback': (body: unknown) => { calls.push({ name: 'log-throwback', body }); return log(body); },
      },
    },
    path: '/', route: '/',
    element: () => <LogResultForm workout={WORKOUT} onLogged={(id) => logged.push(id)} onClose={() => {}} />,
  });
  return { view, calls, logged };
};

describe('logging a competition result: the server saves it whole', () => {
  it('one call, no date worked out here, nothing written by the page, and the placement shown is the server\'s', async () => {
    const { view, calls, logged } = await open(() => ({
      result: { id: 'r1', avg_power_watts: null, avg_w_per_kg: null },
      placement: { field_size: 168287, worldwide_percentile: 61.4, worldwide_rank: 64958 },
    }));
    // The date shown is the member's own date, from the server.
    await waitFor(() => expect((view.container.querySelector('input[type="date"]') as HTMLInputElement).value).toBe('2026-12-17'));
    fireEvent.change(view.getByPlaceholderText('reps'), { target: { value: '300' } });
    fireEvent.click(view.getByText('Log result'));
    await waitFor(() => expect(view.container.textContent).toContain('61.4th'));
    expect(calls).toEqual([{ name: 'log-throwback', body: { competition_workout_id: 'w-men', score_type: 'reps', score_value: 300, finished: null, performed_at: '2026-12-17', notes: null } }]);
    expect(logged).toEqual(['w-men']);
    expect(view.fake.writes.filter((w) => w.table === 'competition_workout_results')).toEqual([]);
    expectNoCrash(view);
  });

  it('a result against the other field: the refusal is shown in the server\'s words and nothing is marked logged', async () => {
    const reason = "This is the men's entry for this workout and your profile says women. Log your result against the women's entry.";
    const { view, logged } = await open(() => ({ error: reason, code: 'OTHER_FIELD_MEN' }));
    fireEvent.change(view.getByPlaceholderText('reps'), { target: { value: '300' } });
    fireEvent.click(view.getByText('Log result'));
    await waitFor(() => expect(view.container.textContent).toContain(reason));
    expect(logged).toEqual([]);
    expect(view.getByText('Log result')).toBeTruthy();
    expectNoCrash(view);
  });

  it('saved but the placement could not be had: the result shows, with no percentile', async () => {
    const { view, logged } = await open(() => ({ result: { id: 'r1', score_value: 300, avg_power_watts: null, avg_w_per_kg: null }, placement: null }));
    fireEvent.change(view.getByPlaceholderText('reps'), { target: { value: '300' } });
    fireEvent.click(view.getByText('Log result'));
    await waitFor(() => expect(view.container.textContent).toContain('300 reps'));
    expect(logged).toEqual(['w-men']);
    expect(view.container.textContent).not.toContain('percentile');
    expectNoCrash(view);
  });
});
