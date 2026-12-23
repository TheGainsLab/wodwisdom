/**
 * The Trends tab of the admin page (2026-12-23): the business as a whole, in
 * one place. It holds what was on Overview, on the Reports page and in the
 * usage half of Engagement.
 *  - an old ?tab=overview link opens it;
 *  - the tiles that repeated the Members tab are gone (entitlements, the
 *    profile-to-program funnel, the two "stalled" tiles);
 *  - token counts are gone.
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import AdminPage from '../../src/pages/AdminPage';
import { openPage, expectNoCrash, USER } from './harness';

const STATS = {
  total_users: 527, active_today: 9, active_7d: 47, active_30d: 98, new_signups_7d: 11, new_signups_30d: 35,
  users_with_entitlements: 70, entitled_users: [{ feature: 'engine', count: 62 }],
  profiles_with_lifts: 269, profiles_with_evaluation: 177, profiles_with_program: 60, lifts_no_eval: 100, eval_no_program: 117,
};
const USAGE = {
  chat_questions: 618, chat_users: 40, total_input_tokens: 123456, total_output_tokens: 654321, chat_by_day: [],
  engine_sessions: 203, engine_users: 31, nutrition_entries: 12, nutrition_users: 3, nutrition_days_logged: 5,
  programs_generated: 8, evaluations_run: 41, workouts_logged: 75, workout_users: 14,
};
// A member-list row, last active the given number of days ago.
const member = (id: string, name: string, daysAgo: number) => ({
  id, email: `${id}@example.com`, full_name: name, role: 'user', signup_date: '2026-06-01T00:00:00Z',
  last_active: new Date(Date.now() - daysAgo * 86400000).toISOString(),
  entitlements: [], question_count: 0, total_tokens: 0, engine_day: null, engine_sessions_count: 0, nutrition_days_logged: 0,
  workouts_logged: 0, programs_count: 0, has_profile: true, email_count: 0, last_email_at: null, is_paid_subscriber: false,
  competition_linked: false, competition_athlete_label: null, email_confirmed: true, has_lifts: false, has_evaluation: false,
  has_generated_program: false, pipeline_stage: 'subscriber', stage_group: 'active', past_user: false,
  personal_email_count: 0, last_personal_email_at: null,
});
const MEMBERS = [member('m1', 'Ria Recent', 2), member('m2', 'Olly Older', 20), member('m3', 'Lee Lapsed', 90)];
const open = (path: string) => openPage({
  data: { userId: USER, tables: { profiles: [{ id: USER, role: 'admin' }] }, rpc: {
    admin_overview_stats: STATS, admin_feature_usage: USAGE, admin_user_list_v2: MEMBERS,
    admin_report_digest_history: [], admin_report_cohorts: [], admin_report_monthly_revenue: null, admin_report_behavior: null,
  } },
  path, route: '/admin', element: (s) => <AdminPage session={s} />,
});

describe('Admin: the Trends tab', () => {
  it('holds the totals, the reports and feature usage, and opens for an old Overview link', async () => {
    const page = await open('/admin?tab=overview');
    await waitFor(() => expect(page.getByText('Active Members')).toBeTruthy());
    expectNoCrash(page);
    expect(page.getByText('Active Members').nextElementSibling!.textContent).toContain('47');
    // From the Reports page.
    await waitFor(() => expect(page.getByText('Weekly trend')).toBeTruthy());
    expect(page.getByText('Cohort funnel')).toBeTruthy();
    // From Engagement.
    expect(page.getByText('Feature usage')).toBeTruthy();
    expect(page.getByText('Programs & Workouts')).toBeTruthy();
    expect(page.getByText('Evaluations Run').parentElement!.textContent).toContain('41');
  });

  it('no longer repeats what the Members tab says, or counts tokens', async () => {
    const page = await open('/admin?tab=trends');
    await waitFor(() => expect(page.getByText('Active Members')).toBeTruthy());
    for (const gone of ['Entitlements', 'Profile → Program Funnel', 'Lifts, No Eval', 'Eval, No Program', 'Input Tokens', 'Output Tokens', 'Subscriber health'])
      expect(page.queryByText(gone)).toBeNull();
  });

  it('opens the members behind an Active Members tile', async () => {
    const page = await open('/admin?tab=trends');
    await waitFor(() => expect(page.getByText('Active Members')).toBeTruthy());
    const tile = (label: string) =>
      Array.from(page.getByText('Active Members').nextElementSibling!.children).find((el) => el.textContent?.includes(label)) as HTMLElement;
    fireEvent.click(tile('7 Days'));
    await waitFor(() => expect(page.getByText('Active in the last 7 days — 1 user')).toBeTruthy());
    expect(page.getByText('Ria Recent')).toBeTruthy();
    expect(page.queryByText('Olly Older')).toBeNull();
    // 30 days takes in the second member, and not the third.
    fireEvent.click(page.getByText('Trends'));
    await waitFor(() => expect(page.getByText('Active Members')).toBeTruthy());
    fireEvent.click(tile('30 Days'));
    await waitFor(() => expect(page.getByText('Active in the last 30 days — 2 users')).toBeTruthy());
    expect(page.queryByText('Lee Lapsed')).toBeNull();
    // All Members clears the filter.
    fireEvent.click(page.getByText('Trends'));
    await waitFor(() => expect(page.getByText('Active Members')).toBeTruthy());
    fireEvent.click(tile('All Members'));
    await waitFor(() => expect(page.getByText('Lee Lapsed')).toBeTruthy());
    expect(page.queryByText(/Active in the last/)).toBeNull();
  });
});
