/**
 * The Trends tab of the admin page (2026-12-23): the business as a whole, in
 * one place. It holds what was on Overview, on the Reports page and in the
 * usage half of Engagement.
 *  - an old ?tab=overview link opens it;
 *  - the tiles that repeated the Members tab are gone (entitlements, the
 *    profile-to-program funnel, the two "stalled" tiles);
 *  - Engagement keeps the coach chat sections only, without token counts.
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { waitFor } from '@testing-library/react';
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
const INSIGHTS = { total_classified: 10, unclassified: 0, topics: [], intents: [], review_worthy_n: 0, buying_intent_n: 0, feature_requests: [], review_queue: [] };
const open = (path: string) => openPage({
  data: { userId: USER, tables: { profiles: [{ id: USER, role: 'admin' }] }, rpc: {
    admin_overview_stats: STATS, admin_feature_usage: USAGE, admin_chat_insights: INSIGHTS, admin_user_list_v2: [],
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
});

describe('Admin: the Engagement tab', () => {
  it('keeps the coach chat sections only', async () => {
    const page = await open('/admin?tab=engagement');
    await waitFor(() => expect(page.getByText('AI Chat Insights')).toBeTruthy());
    expectNoCrash(page);
    expect(page.getByText('View Chat Ratings →')).toBeTruthy();
    for (const gone of ['Input Tokens', 'Output Tokens', 'Feature usage', 'Programs & Workouts', 'Evaluations Run']) expect(page.queryByText(gone)).toBeNull();
  });
});
