/**
 * The Activity tab of the admin page (2026-12-23): the cross-member feed.
 *  - it is a tab of /admin, not a page of its own;
 *  - one member's events close together read as one visit, under their name
 *    and their stage; a gap of 30 minutes starts a new visit;
 *  - it can be narrowed to a stage and to one member;
 *  - what members did in the app is worded, and where they went (page views)
 *    has its own Navigation chip and is not in the total.
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import AdminPage from '../../src/pages/AdminPage';
import { groupIntoVisits, type FeedEvent } from '../../src/components/admin/feedVisits';
import { eventTitle, eventDetail } from '../../src/components/admin/timelineEvents';
import { openPage, expectNoCrash, USER } from './harness';

const ev = (user: string | null, name: string | null, at: string, type: string, detail: Record<string, unknown> = {}, stage: string | null = 'subscriber', group: string | null = 'active'): FeedEvent =>
  ({ user_id: user, user_name: name, user_email: user ? `${user}@example.com` : null, event_at: at, type, detail, stage, stage_group: group });

// Newest first, as the server sends them.
const EVENTS: FeedEvent[] = [
  ev('a', 'Ana Lift', '2026-12-22T15:20:00Z', 'engine_session', { sequence_position: 4 }),
  ev('b', 'Ben Row', '2026-12-22T15:10:00Z', 'app_event', { event: 'paywall_hit', feature: 'engine' }, 'evaluated', 'emailed'),
  ev('a', 'Ana Lift', '2026-12-22T15:05:00Z', 'app_event', { event: 'timer_started', kind: 'engine' }),
  ev('a', 'Ana Lift', '2026-12-22T14:50:00Z', 'chat_question', { question: 'How hard should this feel?' }),
  ev(null, null, '2026-12-22T13:00:00Z', 'checkout', { plan: 'engine', status: 'started' }, null, null),
  ev('a', 'Ana Lift', '2026-12-22T09:00:00Z', 'workout_log', {}),
];
const FEED = { days: 3, counts: { engine_session: 1, app_event: 2, chat_question: 1, checkout: 1, workout_log: 1, page_view: 40 }, active_users: 2, has_more: false, events: EVENTS };

const open = () => openPage({
  data: { userId: USER, tables: { profiles: [{ id: USER, role: 'admin' }] }, rpc: { admin_user_list_v2: [], admin_activity_feed: FEED } },
  path: '/admin?tab=activity', route: '/admin', element: (s) => <AdminPage session={s} />,
});

describe('Admin: the Activity tab', () => {
  it('groups one member\'s events into visits, a new one after a 30-minute gap', () => {
    const visits = groupIntoVisits(EVENTS);
    expect(visits.map((v) => [v.who, v.events.length])).toEqual([['Ana Lift', 3], ['Ben Row', 1], ['No account', 1], ['Ana Lift', 1]]);
    // 15:20, 15:05 and 14:50 are each within 30 minutes of the one before; 09:00 is not.
    expect(visits[0].events.map((e) => e.type)).toEqual(['engine_session', 'app_event', 'chat_question']);
    expect(visits[1].stage).toBe('evaluated');
  });

  it('is a tab of the admin page, with each visit under the member and their stage', async () => {
    const page = await open();
    await waitFor(() => expect(page.getAllByText('Ana Lift').length).toBe(2));
    expectNoCrash(page);
    expect(page.container.querySelectorAll('[data-visit]').length).toBe(4);
    expect(page.getByText('Ben Row')).toBeTruthy();
    expect(page.getByText('No account')).toBeTruthy();
    // The stage now, with its sub-group, beside the name.
    expect(page.getAllByText(/· active/).length).toBe(2);
    expect(page.getByText(/· follow-up sent/)).toBeTruthy();
    // In the app, in words.
    expect(page.getByText('Hit a paywall')).toBeTruthy();
    expect(page.getByText('feature: engine')).toBeTruthy();
    expect(page.getByText('Started a timer')).toBeTruthy();
  });

  it('counts navigation on its own chip, not in the total, and offers stage and member filters', async () => {
    const page = await open();
    await waitFor(() => expect(page.getByText('Ben Row')).toBeTruthy());
    expect(page.getByText('All (6)')).toBeTruthy();
    expect(page.getByText('6 events · 2 members')).toBeTruthy();
    expect(page.getByText('Navigation (40)')).toBeTruthy();
    expect(page.getByText('In the app (2)')).toBeTruthy();
    expect(page.getByText('Any stage')).toBeTruthy();
    expect(page.getByText('Churned')).toBeTruthy();

    fireEvent.click(page.getAllByText('only this member')[1]);
    await waitFor(() => expect(page.getByText('Only Ben Row ✕')).toBeTruthy());
    expect(page.queryByText('only this member')).toBeNull();
  });
});

describe('Admin: what an in-app row says', () => {
  const row = (type: string, detail: Record<string, unknown>) => ({ event_at: '2026-12-22T10:00:00Z', type, detail });
  it('words what the member did and adds what the event carried', () => {
    expect(eventTitle(row('app_event', { event: 'upgrade_tapped', plan: 'all_access', from: 'evaluation' }))).toBe('Tapped upgrade');
    expect(eventDetail(row('app_event', { event: 'upgrade_tapped', plan: 'all_access', from: 'evaluation' }))).toBe('plan: all access · from: evaluation');
    expect(eventTitle(row('app_event', { event: 'profile_save', ok: false, why: 'network' }))).toBe('A profile save failed');
    expect(eventTitle(row('app_event', { event: 'billing_portal_opened' }))).toBe('Opened billing');
    expect(eventDetail(row('app_event', { event: 'billing_portal_opened' }))).toBe('');
    expect(eventTitle(row('app_event', { event: 'something_new' }))).toBe('something new');
  });
  it('says where a page view went', () => {
    expect(eventTitle(row('page_view', { event: 'page_view', path: '/engine' }))).toBe('Opened /engine');
    expect(eventDetail(row('page_view', { event: 'page_view', path: '/engine' }))).toBe('');
    expect(eventTitle(row('page_view', { event: 'workout_viewed', kind: 'engine' }))).toBe('Viewed a workout');
  });
});
