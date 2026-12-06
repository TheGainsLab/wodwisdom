/**
 * The admin's Athlete Model inspector (2026-12-06).
 *
 * No coach state has been made since 2026-12-03, so the page no longer shows
 * one, nor the "decisions" comparison of two of them. The button that used to
 * be labelled "Run CoachState" writes a fresh evaluation for the member; it
 * now says so, and says it replaces what the member sees.
 * Run: npm run test:pages
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import AdminAthleteModelPage from '../../src/pages/AdminAthleteModelPage';
import { openPage, expectNoCrash, USER } from './harness';

const MEMBER = 'member-1';
const model = (version: number) => ({
  version, as_of: '2026-12-01T00:00:00Z',
  capabilities: { back_squat: { value: 300, source: 'declared' } },
  strength_ratios: {}, recovery_class: 'standard',
});

/** What athlete-model-inspect answers. `extra` is how an older deployment of
 *  the function answered, with the coach state still in it. */
const inspect = (extra: Record<string, unknown> = {}) => ({
  user_id: MEMBER,
  builder: { thresholds_version: 'v2', model_builder_version: 'v1.8' },
  profile_exists: true,
  competition_linked: false,
  live: { model: model(0), profile_static: {} },
  diffs: {
    training: { lift_changes: [{ lift: 'back_squat', from_est_1rm: 290, to_est_1rm: 300, from_sessions: 2, to_sessions: 3 }], new_movements: [], sessions_logged_from: 4, sessions_logged_to: 5 },
    belief: { capability_changes: [], position_changes: [] },
  },
  persisted: {
    latest: { model: model(2) },
    versions: [{ version: 2, profile_version: 1, created_at: '2026-12-01T00:00:00Z', model_hash: 'h' }],
    full_models: [{ version: 2, model: model(2), model_hash: 'h', created_at: '2026-12-01T00:00:00Z' }],
  },
  ...extra,
});

const open = (answer: unknown) => openPage({
  data: {
    userId: USER,
    tables: { profiles: [{ id: USER, role: 'admin' }] },
    functions: { 'athlete-model-inspect': answer },
  },
  path: `/admin/users/${MEMBER}/model`, route: '/admin/users/:id/model',
  element: (s) => <AdminAthleteModelPage session={s} />,
});

describe('Admin: Athlete Model inspector', () => {
  it('shows the fact sheet and what changed, and no coach state', async () => {
    const page = await open(inspect());
    expectNoCrash(page);
    expect(page.getByText('What changed (training → belief)')).toBeTruthy();
    expect(page.getByText(/What you did \(training\)/)).toBeTruthy();
    expect(page.queryByText(/CoachState/)).toBeNull();
    expect(page.queryByText(/decisions/i)).toBeNull();
  });

  it('ignores a coach state an older deployment of the function still sends', async () => {
    const page = await open(inspect({
      coach_state: { version: 8, athlete_model_version: 1, coach_state_builder_version: 'v1.20', created_at: '2026-12-02T00:00:00Z', coach_state: { version: 8, athlete_model_version: 1, headline: 'OLD HEADLINE', priorities: [] } },
    }));
    expectNoCrash(page);
    expect(page.queryByText('OLD HEADLINE')).toBeNull();
    expect(page.queryByText(/CoachState/)).toBeNull();
  });

  it('the button says it re-runs the evaluation, calls the evaluation function for that member, and reports it', async () => {
    const page = await open(inspect());
    expect(page.getByText(/replaces the evaluation they see on their profile/)).toBeTruthy();
    const invoke = vi.spyOn(page.fake.client.functions, 'invoke');
    fireEvent.click(page.getByText('Re-run evaluation ▸'));
    await waitFor(() => expect(page.getByText('A new evaluation was saved for this member.')).toBeTruthy());
    expect(invoke.mock.calls[0]).toEqual(['profile-analysis-v2', { body: { user_id: MEMBER } }]);
  });

  it('a member with no profile shows the empty state', async () => {
    const page = await open({ ...inspect(), profile_exists: false });
    expectNoCrash(page);
    expect(page.getByText(/No athlete profile yet/)).toBeTruthy();
    expect(page.queryByText('Re-run evaluation ▸')).toBeNull();
  });
});
