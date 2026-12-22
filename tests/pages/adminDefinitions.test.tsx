/**
 * One rule for each word the admin pages use (2026-12-22, member_facts() in
 * the database). What the pages do with the answers:
 *  - an admin account is not a member: left out of the list and its counts
 *    unless asked for;
 *  - 'emailed' is no longer a stage: it is Evaluated with the follow-up sent,
 *    also for a list that still says 'emailed' (before the migration runs);
 *  - a stage opens into its sub-groups;
 *  - "Lifts, No Eval" and "Eval, No Program" are the server's counts, not one
 *    total minus another;
 *  - Outreach sorts people by the profile's own steps;
 *  - the feed says what happened to a subscription and which answers a
 *    profile change touched.
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import AdminPage from '../../src/pages/AdminPage';
import AdminOutreachPage from '../../src/pages/AdminOutreachPage';
import { eventTitle, eventDetail, TIMELINE_GROUPS } from '../../src/components/admin/timelineEvents';
import { openPage, expectNoCrash, USER } from './harness';

const row = (id: string, name: string, stage: string | null, group: string | null, extra: Record<string, unknown> = {}) => ({
  id, email: `${id}@example.com`, full_name: name, role: 'user', signup_date: '2026-12-01T00:00:00Z', last_active: null,
  entitlements: [], question_count: 0, total_tokens: 0, engine_day: null, engine_sessions_count: 0, nutrition_days_logged: 0,
  workouts_logged: 0, programs_count: 0, has_profile: true, email_count: 0, last_email_at: null, is_paid_subscriber: false,
  competition_linked: false, competition_athlete_label: null, email_confirmed: true, has_lifts: false, has_evaluation: false,
  has_generated_program: false, pipeline_stage: stage, stage_group: group, past_user: false, ...extra,
});
const LIST = [
  row('a1', 'Ada Admin', null, null, { role: 'admin' }),
  row('m1', 'Sam Quiet', 'subscriber', 'quiet'),
  row('m2', 'Sam Active', 'subscriber', 'active'),
  row('m3', 'Eve Sent', 'evaluated', 'emailed'),
  row('m4', 'Old Shape', 'emailed', undefined as unknown as null), // the list before the migration
  row('m5', 'Pat Ready', 'profile_started', 'eval_ready'),
];
const STATS = {
  active_today: 1, active_7d: 2, active_30d: 3, total_users: 5, new_signups_7d: 0, new_signups_30d: 0,
  users_with_entitlements: 0, entitled_users: [], profiles_with_lifts: 269, profiles_with_evaluation: 177, profiles_with_program: 60,
};
const openAdmin = (path: string, stats: unknown = STATS) => openPage({
  data: { userId: USER, tables: { profiles: [{ id: USER, role: 'admin' }] }, rpc: { admin_overview_stats: stats, admin_continuum_population: null, admin_user_list_v2: LIST } },
  path, route: '/admin', element: (s) => <AdminPage session={s} />,
});
const chip = (page: Awaited<ReturnType<typeof openAdmin>>, label: string) =>
  Array.from(page.container.querySelectorAll('button.source-btn')).find((b) => (b.textContent ?? '').startsWith(label)) as HTMLElement | undefined;

describe('Admin: members, stages and sub-groups', () => {
  it('leaves the admin account out of the list and the counts until asked', async () => {
    const page = await openAdmin('/admin?tab=users');
    await waitFor(() => expect(page.getByText('Sam Quiet')).toBeTruthy());
    expectNoCrash(page);
    expect(page.queryByText('Ada Admin')).toBeNull();
    expect(chip(page, 'All')?.textContent).toBe('All 5');

    fireEvent.click(chip(page, 'More filters')!);
    fireEvent.click(page.getByText('Show admin accounts'));
    expect(page.getByText('Ada Admin')).toBeTruthy();
    expect(chip(page, 'All')?.textContent).toBe('All 6');
  });

  it('has no Emailed stage: a follow-up sent is Evaluated, also for a list that still says emailed', async () => {
    const page = await openAdmin('/admin?tab=users');
    await waitFor(() => expect(page.getByText('Sam Quiet')).toBeTruthy());
    expect(chip(page, 'Emailed')).toBeUndefined();
    expect(chip(page, 'Evaluated')?.textContent).toBe('Evaluated 2');
  });

  it('opens a stage into its sub-groups, each with its count, and filters by one', async () => {
    const page = await openAdmin('/admin?tab=users');
    await waitFor(() => expect(page.getByText('Sam Quiet')).toBeTruthy());
    expect(chip(page, 'quiet 14+ days')).toBeUndefined(); // no stage chosen yet

    fireEvent.click(chip(page, 'Subscriber')!);
    expect(chip(page, 'not started')?.textContent).toBe('not started 0');
    expect(chip(page, 'active')?.textContent).toBe('active 1');
    expect(chip(page, 'quiet 14+ days')?.textContent).toBe('quiet 14+ days 1');

    fireEvent.click(chip(page, 'quiet 14+ days')!);
    expect(page.getByText('Sam Quiet')).toBeTruthy();
    expect(page.queryByText('Sam Active')).toBeNull();
    // Each row says its sub-group beside its stage.
    expect(page.getAllByText(/· quiet 14\+ days/).length).toBeGreaterThan(0);
  });

  it('shows the server\'s count of who stalled, not one total minus another', async () => {
    const page = await openAdmin('/admin?tab=overview', { ...STATS, lifts_no_eval: 100, eval_no_program: 117 });
    await waitFor(() => expect(page.getByText('Lifts, No Eval')).toBeTruthy());
    const tile = (label: string) => page.getByText(label).parentElement!.textContent;
    expect(tile('Lifts, No Eval')).toContain('100'); // 269 - 177 would be 92
    expect(tile('Eval, No Program')).toContain('117');
  });

  it('shows a dash for those two until the server sends them', async () => {
    const page = await openAdmin('/admin?tab=overview');
    await waitFor(() => expect(page.getByText('Lifts, No Eval')).toBeTruthy());
    expect(page.getByText('Lifts, No Eval').parentElement!.textContent).toContain('—');
    expect(page.getByText('Lifts, No Eval').parentElement!.textContent).not.toContain('92');
  });
});

describe('Admin: Outreach sub-groups are the profile\'s own steps', () => {
  const person = (n: number, stage: string) => ({
    user_id: `u${n}`, email: `u${n}@example.com`, full_name: `Person ${n}`, signup_date: '2026-12-01T00:00:00Z', email_confirmed: true,
    stage, last_email_at: null, handled: false, handled_at: null, past_user: false, past_user_unsubscribed: false,
  });
  const open = (rows: unknown[]) => openPage({
    data: { userId: USER, tables: { profiles: [{ id: USER, role: 'admin' }] }, rpc: { admin_outreach_list: rows } },
    path: '/admin/outreach', route: '/admin/outreach', element: (s) => <AdminOutreachPage session={s} />,
  });

  it('offers "athletic data not saved", and no "needs lifts" or "needs conditioning"', async () => {
    const page = await open([person(1, 'needs_athletic'), person(2, 'eval_ready'), person(3, 'eval_ready')]);
    await waitFor(() => expect(page.getByText('Person 1')).toBeTruthy());
    expectNoCrash(page);
    expect(page.getByText('athletic data not saved · 1')).toBeTruthy();
    expect(page.getByText('eval ready · 2')).toBeTruthy();
    expect(page.queryByText(/needs lifts ·/)).toBeNull();
    expect(page.queryByText(/needs conditioning ·/)).toBeNull();
  });

  it('still names the old sub-groups for a list sent before the migration runs', async () => {
    const page = await open([person(1, 'needs_conditioning')]);
    await waitFor(() => expect(page.getByText('Person 1')).toBeTruthy());
    expect(page.getByText('needs conditioning · 1')).toBeTruthy();
  });
});

describe('Admin: what a feed row says', () => {
  const ev = (type: string, detail: Record<string, unknown>) => ({ event_at: '2026-12-22T00:00:00Z', type, detail });

  it('names what happened to a subscription, and after how long', () => {
    expect(eventTitle(ev('billing', { event: 'cancel_scheduled', plan: 'engine', tenure_days: 40 }))).toBe('Scheduled a cancellation: engine');
    expect(eventDetail(ev('billing', { event: 'cancel_scheduled', plan: 'engine', tenure_days: 40 }))).toBe('after 40 days');
    expect(eventTitle(ev('billing', { event: 'payment_failed', plan: null, tenure_days: null }))).toBe('Payment failed');
    expect(eventDetail(ev('billing', { event: 'payment_failed', plan: null, tenure_days: null }))).toBe('');
    expect(TIMELINE_GROUPS.find((g) => g.types.includes('billing'))?.key).toBe('checkout');
  });

  it('says which answers a profile change touched, and nothing for a row without them', () => {
    expect(eventDetail(ev('profile_update', { op: 'UPDATE', fields: ['lifts', 'goal', 'session_length_minutes'] }))).toBe('lifts, goal, session length');
    expect(eventDetail(ev('profile_update', { op: 'UPDATE' }))).toBe('');
  });
});
