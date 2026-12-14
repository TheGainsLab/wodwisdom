/**
 * Calendar & Analytics after programming lapses (founder, 2026-12-13): an
 * athlete with logged workouts keeps the Analytics section (Overview and the
 * Strength/Skills/Accessory/Metcons tabs), whatever they subscribe to now. An
 * Engine-only athlete who never logged a workout has the Calendar only.
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { waitFor } from '@testing-library/react';
import TrainingLogPage from '../../src/pages/TrainingLogPage';
import { openPage, expectNoCrash, USER } from './harness';

type Row = Record<string, unknown>;

const open = (features: string[], logs: Row[]) =>
  openPage({
    data: {
      userId: USER,
      tables: {
        profiles: [{ id: USER, role: 'user', timezone: 'UTC' }],
        user_entitlements: features.map((feature, i) => ({ id: `e${i}`, user_id: USER, feature, source: 'admin', expires_at: null })),
        athlete_profiles: [{ user_id: USER, units: 'lbs', lifts: {}, skills: {} }],
        workout_logs: logs,
        workout_log_blocks: [],
        workout_log_entries: [],
        engine_workout_sessions: [],
      },
      rpc: { my_training_counts: { days_trained_total: 1, days_trained_30d: 1, program_days_total: 1, program_days_30d: 1, engine_days_total: 0, engine_days_30d: 0, programs: [] } },
    },
    path: '/training-log?view=analytics',
    route: '/training-log',
    element: (s) => <TrainingLogPage session={s} />,
  });

const log: Row = { id: 'l1', user_id: USER, workout_date: '2026-11-02', workout_text: 'Back squat 5x5', workout_type: 'program', created_at: '2026-11-02T10:00:00Z', status: 'completed', source_id: null };

describe('Calendar & Analytics after programming lapses', () => {
  it('Engine only now, with logged workouts: the Analytics section stays', async () => {
    const page = await open(['engine'], [log]);
    await waitFor(() => expect(page.container.textContent).toContain('Total days trained'), { timeout: 8000 });
    expectNoCrash(page);
    expect(page.getByRole('tab', { name: 'Analytics' })).toBeTruthy();
    expect(page.container.textContent).toContain('Calendar & Analytics');
  });

  it('Engine only, never logged a workout: Calendar only', async () => {
    const page = await open(['engine'], []);
    await waitFor(() => expect(page.container.querySelector('.wc-legend, .wc-stats, .workout-calendar')).not.toBeNull(), { timeout: 8000 });
    expectNoCrash(page);
    expect(page.queryByRole('tab', { name: 'Analytics' })).toBeNull();
    expect(page.container.textContent).not.toContain('Total days trained');
  });
});
