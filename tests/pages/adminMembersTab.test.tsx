/**
 * The Members tab (2026-12-22): the member list, worked by stage.
 *  - it is the tab the admin page opens on;
 *  - a chosen stage says what its people need, and is a list to get through:
 *    the ones you have not written to yourself first, the ones you have
 *    folded away below. An automatic email does not count as yours;
 *  - product (what the member holds) is a filter; the Subscribers row is
 *    gone, since the stage bar says it;
 *  - the filters used now and then sit behind "More filters".
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import AdminPage from '../../src/pages/AdminPage';
import { openPage, expectNoCrash, USER } from './harness';

const row = (id: string, name: string, stage: string, group: string, extra: Record<string, unknown> = {}) => ({
  id, email: `${id}@example.com`, full_name: name, role: 'user', signup_date: '2026-12-01T00:00:00Z', last_active: '2026-12-20T00:00:00Z',
  entitlements: [], question_count: 0, total_tokens: 0, engine_day: null, engine_sessions_count: 0, nutrition_days_logged: 0,
  workouts_logged: 0, programs_count: 0, has_profile: true, email_count: 2, last_email_at: '2026-12-10T00:00:00Z', is_paid_subscriber: false,
  competition_linked: false, competition_athlete_label: null, email_confirmed: true, has_lifts: false, has_evaluation: false,
  has_generated_program: false, pipeline_stage: stage, stage_group: group, past_user: false,
  personal_email_count: 0, last_personal_email_at: null, ...extra,
});
const LIST = [
  row('p1', 'Pat Ready', 'profile_started', 'eval_ready'),
  row('p2', 'Quinn Ready', 'profile_started', 'eval_ready'),
  row('p3', 'Rae Written', 'profile_started', 'eval_ready', { personal_email_count: 1, last_personal_email_at: '2026-12-12T00:00:00Z' }),
  row('p4', 'Basil Basics', 'profile_started', 'basics_missing'),
  row('s1', 'Sam Engine', 'subscriber', 'active', { entitlements: ['engine', 'ai_chat'], is_paid_subscriber: true }),
  row('s2', 'Sky Program', 'subscriber', 'quiet', { entitlements: ['programming', 'ai_chat'], is_paid_subscriber: true }),
];
const OUTCOMES = [{ stage: 'profile_started', emailed: 40, moved_on: 6, subscribed: 2 }];
const SIGNALS = [
  { user_id: 'p2', kind: 'paywall', last_at: '2026-12-20T10:00:00Z', times: 3, detail: 'engine' },
  { user_id: 'p2', kind: 'checkout', last_at: '2026-12-19T10:00:00Z', times: 1, detail: 'all_access' },
  { user_id: 'p2', kind: 'buying_intent', last_at: '2026-12-18T10:00:00Z', times: 1, detail: null },
  { user_id: 's2', kind: 'billing_portal', last_at: '2026-12-21T10:00:00Z', times: 1, detail: null },
];
const open = (path = '/admin', list: unknown[] = LIST, outcomes: unknown = OUTCOMES, signals: unknown = SIGNALS) => openPage({
  data: { userId: USER, tables: { profiles: [{ id: USER, role: 'admin' }] }, rpc: { admin_user_list_v2: list, admin_overview_stats: {}, admin_continuum_population: null, admin_stage_outcomes: outcomes, admin_member_signals: signals } },
  path, route: '/admin', element: (s) => <AdminPage session={s} />,
});
type Page = Awaited<ReturnType<typeof open>>;
const chip = (page: Page, label: string) =>
  Array.from(page.container.querySelectorAll('button.source-btn')).find((b) => (b.textContent ?? '').startsWith(label)) as HTMLElement | undefined;
const ready = async (page: Page) => { await waitFor(() => expect(page.getByText('Pat Ready')).toBeTruthy()); expectNoCrash(page); };

describe('Admin: the Members tab', () => {
  it('is the tab the admin page opens on, named Members', async () => {
    const page = await open('/admin');
    await ready(page);
    expect(chip(page, 'Members')?.className).toContain('active');
    expect(chip(page, 'Trends')).toBeTruthy();
    expect(chip(page, 'Overview')).toBeUndefined();
  });

  it('a chosen stage says what its people need and splits them: to go first, the ones you emailed folded away', async () => {
    const page = await open();
    await ready(page);
    expect(page.queryByText(/to go ·/)).toBeNull(); // no stage chosen: one plain list

    fireEvent.click(chip(page, 'Profile')!);
    fireEvent.click(chip(page, 'ready to evaluate')!);
    expect(page.getByText('Can run their free evaluation now and have not.')).toBeTruthy();
    expect(page.getByText('2 to go · 1 emailed by you')).toBeTruthy();
    expect(page.getByText('Pat Ready')).toBeTruthy();
    expect(page.getByText('Quinn Ready')).toBeTruthy();
    expect(page.queryByText('Rae Written')).toBeNull();
    expect(page.queryByText('Basil Basics')).toBeNull();

    fireEvent.click(page.getByText(/Show the 1 you have emailed/));
    expect(page.getByText('Rae Written')).toBeTruthy();
    // An automatic email (everyone here has two) is not one of yours.
    expect(page.getAllByText('not emailed by you').length).toBe(2);
    expect(page.getAllByText(/^you emailed /).length).toBe(1);
    // One statement of contact per row, and it is yours: no badge counting the automatic ones.
    expect(page.queryByText('no contact')).toBeNull();
    expect(page.queryByText(/competition-linked/)).toBeNull();
    expect(page.getByText(/^3 members/)).toBeTruthy();
  });

  it('does not split a stage for a list that cannot say who you emailed (before the migration runs)', async () => {
    const old = LIST.map(({ personal_email_count: _c, last_personal_email_at: _l, ...r }) => r);
    const page = await open('/admin', old);
    await ready(page);
    fireEvent.click(chip(page, 'Profile')!);
    expect(page.getByText('Started a profile and have not run their free evaluation.')).toBeTruthy();
    expect(page.queryByText(/to go ·/)).toBeNull();
    expect(page.getByText('Rae Written')).toBeTruthy();
    expect(page.queryByText('not emailed by you')).toBeNull();
  });

  it('says what followed your emails at a stage, and nothing where there is no figure', async () => {
    const page = await open();
    await ready(page);
    expect(page.queryByText(/later moved on/)).toBeNull(); // no stage chosen
    fireEvent.click(chip(page, 'Profile')!);
    expect(page.getByText('Of 40 people you emailed at this stage, 6 later moved on (15%) · 2 went on to pay')).toBeTruthy();
    fireEvent.click(chip(page, 'ready to evaluate')!);
    expect(page.getByText(/emailed at this stage \(all sub-groups\), 6 later moved on/)).toBeTruthy();
    fireEvent.click(chip(page, 'Subscriber')!);
    expect(page.queryByText(/later moved on/)).toBeNull(); // not counted for people already paying
  });

  it('still shows the list when the outcomes are not there (before the migration runs)', async () => {
    const page = await open('/admin', LIST, null);
    await ready(page);
    fireEvent.click(chip(page, 'Profile')!);
    expect(page.getByText(/to go ·/)).toBeTruthy();
    expect(page.queryByText(/later moved on/)).toBeNull();
  });

  it('shows what a member did lately, two at most, and filters to the members who did something', async () => {
    const page = await open();
    await ready(page);
    expect(page.getByText(/^hit a paywall \(engine\) ×3 · /)).toBeTruthy();
    expect(page.getByText(/^opened checkout, did not pay \(all access\) · /)).toBeTruthy();
    expect(page.queryByText(/^asked about buying/)).toBeNull(); // the third is on the hover
    expect(page.getByText('and 1 more')).toBeTruthy();
    expect(page.getByText(/^opened billing · /)).toBeTruthy();

    expect(chip(page, 'Has a signal')?.textContent).toBe('Has a signal 2');
    fireEvent.click(chip(page, 'Has a signal')!);
    expect(page.getByText('Quinn Ready')).toBeTruthy();
    expect(page.getByText('Sky Program')).toBeTruthy();
    expect(page.queryByText('Pat Ready')).toBeNull();
  });

  it('offers no signal filter when there are no signals (before the migration runs)', async () => {
    const page = await open('/admin', LIST, OUTCOMES, null);
    await ready(page);
    expect(chip(page, 'Has a signal')).toBeUndefined();
    expect(page.queryByText(/hit a paywall/)).toBeNull();
  });

  it('carries what Outreach and Subscriber health had: the unsubscribed warning, sign-in, install, and a non-Stripe source', async () => {
    const list = [
      row('p1', 'Pat Ready', 'profile_started', 'eval_ready', { past_user: true, past_user_unsubscribed: true, last_sign_in_at: null, pwa_installed: false, entitlement_sources: null }),
      row('s1', 'Sam Engine', 'subscriber', 'active', { entitlements: ['engine'], last_sign_in_at: '2026-12-19T00:00:00Z', pwa_installed: true, entitlement_sources: ['stripe'] }),
      row('s2', 'Sky Program', 'subscriber', 'quiet', { entitlements: ['programming'], last_sign_in_at: null, pwa_installed: false, entitlement_sources: ['backfill'] }),
    ];
    const page = await open('/admin', list);
    await ready(page);
    expect(page.getByText('past user · unsubscribed')).toBeTruthy();
    // Sign-in and install are said only for someone holding a product.
    expect(page.getAllByText(/^signed in /).length).toBe(1);
    expect(page.getAllByText('never signed in').length).toBe(1);
    expect(page.getAllByText('app installed').length).toBe(1);
    expect(page.getAllByText('app not installed').length).toBe(1);
    expect(page.getAllByText('not a Stripe subscription').length).toBe(1);
  });

  it('filters by product, with a count on each, and has no Subscribers row', async () => {
    const page = await open();
    await ready(page);
    expect(chip(page, 'Subscribers')).toBeUndefined();
    expect(chip(page, 'Non-subscribers')).toBeUndefined();
    expect(chip(page, 'Engine')?.textContent).toBe('Engine 1');
    expect(chip(page, 'AI Coach')?.textContent).toBe('AI Coach 2');

    fireEvent.click(chip(page, 'Programming')!);
    expect(page.getByText('Sky Program')).toBeTruthy();
    expect(page.queryByText('Sam Engine')).toBeNull();
    expect(page.queryByText('Pat Ready')).toBeNull();
  });

  it('keeps the now-and-then filters behind "More filters"', async () => {
    const page = await open();
    await ready(page);
    expect(page.queryByText('Duplicate names only')).toBeNull();
    expect(page.queryByText('Competition linked')).toBeNull();
    fireEvent.click(chip(page, 'More filters')!);
    expect(page.getByText('Duplicate names only')).toBeTruthy();
    expect(page.getByText('Competition linked')).toBeTruthy();
    expect(page.getByText('Show admin accounts')).toBeTruthy();
  });
});
