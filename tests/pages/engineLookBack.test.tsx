/**
 * Engine Analytics for an athlete whose Engine access has lapsed (founder,
 * 2026-12-13): they can look back at their own sessions, read-only, with a way
 * back in. With no Engine history they get the subscribe screen, as before.
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { waitFor } from '@testing-library/react';
import EngineAnalyticsPage from '../../src/pages/EngineAnalyticsPage';
import { openPage, expectNoCrash, USER } from './harness';

type Row = Record<string, unknown>;

const session = (n: number): Row => ({
  id: `s${n}`, user_id: USER, date: `2026-11-${String(n).padStart(2, '0')}`, completed: true,
  program_day: n, program_day_number: n, sequence_position: n, day_type: 'endurance', modality: 'c2_row_erg', units: 'meters',
  target_pace: 250, actual_pace: 255, total_output: 2550, performance_ratio: 1.02, average_heart_rate: 150, peak_heart_rate: 170,
  perceived_exertion: 6, program_version: 'main_5day', created_at: `2026-11-${String(n).padStart(2, '0')}T12:00:00Z`, workout_data: {},
});

const open = (features: string[], sessions: Row[]) =>
  openPage({
    data: {
      userId: USER,
      tables: {
        profiles: [{ id: USER, role: 'user', timezone: 'UTC' }],
        user_entitlements: features.map((feature, i) => ({ id: `e${i}`, user_id: USER, feature, source: 'admin', expires_at: null })),
        athlete_profiles: [{ user_id: USER, units: 'lbs' }],
        engine_workout_sessions: sessions,
        engine_time_trials: [],
      },
    },
    path: '/engine/analytics',
    route: '/engine/analytics',
    element: (s) => <EngineAnalyticsPage session={s} />,
  });

describe('Engine Analytics after Engine lapses', () => {
  it('a lapsed athlete with Engine sessions sees their history and a way back in, not the paywall', async () => {
    const page = await open(['programming'], [session(1), session(2), session(3)]);
    await waitFor(() => expect(page.container.textContent).toContain('Your Engine history.'), { timeout: 8000 });
    expectNoCrash(page);
    expect(page.container.textContent).toContain('Pick Engine back up');
    expect(page.container.textContent).toContain('My History');
    expect(page.container.textContent).not.toContain('Dashboard');
  });

  it('a lapsed athlete with no Engine sessions gets the subscribe screen', async () => {
    const page = await open(['programming'], []);
    await waitFor(() => expect(page.container.textContent).toContain('Year of the Engine'), { timeout: 8000 });
    expect(page.container.textContent).not.toContain('Your Engine history.');
    expect(page.container.textContent).not.toContain('My History');
  });

  it('a subscriber sees the usual menu with the Dashboard link and no look-back note', async () => {
    const page = await open(['engine'], [session(1)]);
    await waitFor(() => expect(page.container.textContent).toContain('My History'), { timeout: 8000 });
    expect(page.container.textContent).toContain('Dashboard');
    expect(page.container.textContent).not.toContain('Your Engine history.');
  });
});
