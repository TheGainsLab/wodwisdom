/**
 * The admin's Athlete Profile page (2026-12-06).
 *
 * The "Avoidance Confirmation" row is gone: it reported on a list an AI made
 * from the injury note, which members were once asked to confirm. That list
 * was retired on 2026-12-01 and its columns are no longer read. The injury
 * note itself is still shown, as the member wrote it.
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import AdminAthleteProfilePage from '../../src/pages/AdminAthleteProfilePage';
import { openPage, expectNoCrash, USER } from './harness';

const PROFILE = {
  age: 40, gender: 'male', height: 70, bodyweight: 180, units: 'lbs',
  goal: 'Get stronger', days_per_week: 4,
  injuries_constraints: 'Left knee: no running.',
  lifts: { back_squat: 300 }, skills: {}, conditioning: {}, equipment: { rower: false },
};

const open = (athleteProfile: unknown) => openPage({
  data: {
    userId: USER,
    tables: { profiles: [{ id: USER, role: 'admin' }] },
    rpc: { admin_get_athlete_profile: { athlete_profile: athleteProfile } },
  },
  path: '/admin/users/member-1/profile', route: '/admin/users/:id/profile',
  element: (s) => <AdminAthleteProfilePage session={s} />,
});

describe('Admin: Athlete Profile', () => {
  it('shows the injury note as written, and no avoidance confirmation', async () => {
    const page = await open(PROFILE);
    expectNoCrash(page);
    expect(page.getByText('Left knee: no running.')).toBeTruthy();
    expect(page.queryByText(/Avoidance Confirmation/)).toBeNull();
  });

  it('a profile that still carries the old columns shows nothing from them', async () => {
    const page = await open({
      ...PROFILE,
      injuries_structured: { summary: 'OLD AI SUMMARY', do_not_program: ['OLD-AI-MOVEMENT'], suggested_subs: [] },
      injuries_constraints_hash: 'h',
      injuries_avoidance_confirmed: { do_not_program: ['OLD-CONFIRMED'], confirmed_at: 'x', confirmed_against_hash: 'h' },
    });
    expectNoCrash(page);
    expect(page.queryByText(/Avoidance Confirmation/)).toBeNull();
    expect(page.queryByText(/OLD AI SUMMARY|OLD-AI-MOVEMENT|OLD-CONFIRMED|Recorded/)).toBeNull();
  });

  it('a member with no profile shows the empty state', async () => {
    const page = await open(null);
    expectNoCrash(page);
    expect(page.getByText(/No athlete profile created yet/)).toBeTruthy();
  });
});
