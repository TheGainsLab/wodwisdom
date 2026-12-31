/**
 * The Ops page's Resend sync card (2026-12-31):
 *  - it lists the Resend lists and shows which are past-user lists; a list
 *    made for outreach is unticked, so its people are not tagged past users;
 *  - ticking or unticking one asks the database to change that list's mark;
 *  - after a sync it says how many people unsubscribed in Resend were newly
 *    unsubscribed from the app's emails;
 *  - before the migration has run (no lists come back) the card is as it was.
 * Nothing is synced here: the sync function is a stand-in.
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import AdminOpsPage from '../../src/pages/AdminOpsPage';
import { openPage, expectNoCrash, USER } from './harness';

const STATS = { contacts: 120, audiences: 2, matched_users: 14, last_synced: '2026-12-30T12:00:00Z' };
const LISTS = [
  { audience_id: 'aud_old', audience_name: 'Old platform customers', past_platform: true, first_seen_at: '2026-09-28T00:00:00Z' },
  { audience_id: 'aud_out', audience_name: 'Outreach group 1', past_platform: false, first_seen_at: '2026-12-31T00:00:00Z' },
];
const open = (lists: unknown, rpcCalls: Array<{ name: string; args: unknown }> = []) => openPage({
  data: {
    userId: USER,
    tables: { profiles: [{ id: USER, role: 'admin' }] },
    rpc: { admin_list_reconciliations: { runs: [], last_run_at: {} }, admin_legacy_contacts_stats: STATS, admin_resend_audiences: lists },
    rpcCalls,
    functions: {
      'sync-resend-audiences': {
        ok: true, total_contacts: 120, unsubscribed_in_resend: 9, unsubscribes_applied: 1, note: null,
        audiences: [{ id: 'aud_old', past_platform: true }, { id: 'aud_out', past_platform: false }],
      },
    },
  },
  path: '/admin/ops', route: '/admin/ops', element: (s) => <AdminOpsPage session={s} />,
});
const box = (page: Awaited<ReturnType<typeof open>>, name: string) =>
  page.getByText(name).closest('label')!.querySelector('input[type="checkbox"]') as HTMLInputElement;

describe('Admin Ops: Resend lists and unsubscribes', () => {
  it('shows which lists are past-user lists, and an outreach list is not one', async () => {
    const page = await open(LISTS);
    await waitFor(() => expect(page.getByText('Outreach group 1')).toBeTruthy());
    expectNoCrash(page);
    expect(box(page, 'Old platform customers').checked).toBe(true);
    expect(box(page, 'Outreach group 1').checked).toBe(false);
    expect(page.getByText(/A new list in Resend starts unticked/)).toBeTruthy();
  });

  it('changing a tick asks the database to change that list', async () => {
    const calls: Array<{ name: string; args: unknown }> = [];
    const page = await open(LISTS, calls);
    await waitFor(() => expect(page.getByText('Old platform customers')).toBeTruthy());
    fireEvent.click(box(page, 'Old platform customers'));
    await waitFor(() => expect(page.getByText(/no longer counts as a past-user list/)).toBeTruthy());
    expect(calls.find((c) => c.name === 'admin_set_resend_audience_past_platform')?.args)
      .toEqual({ p_audience_id: 'aud_old', p_past_platform: false });

    fireEvent.click(box(page, 'Outreach group 1'));
    await waitFor(() => expect(page.getByText(/now counts as a past-user list\. Press Sync now/)).toBeTruthy());
    expect(calls.filter((c) => c.name === 'admin_set_resend_audience_past_platform')[1]?.args)
      .toEqual({ p_audience_id: 'aud_out', p_past_platform: true });
  });

  it('after a sync, says how many Resend unsubscribes reached the app', async () => {
    const page = await open(LISTS);
    await waitFor(() => expect(page.getByText('Sync now')).toBeTruthy());
    fireEvent.click(page.getByText('Sync now'));
    await waitFor(() => expect(page.getByText('Synced 120 past-user contacts from 1 of 2 lists. 9 unsubscribed in Resend; 1 app account newly unsubscribed.')).toBeTruthy());
    expectNoCrash(page);
  });

  it('before the migration has run, the card opens without the list', async () => {
    const page = await open(null);
    await waitFor(() => expect(page.getByText('Sync now')).toBeTruthy());
    expectNoCrash(page);
    expect(page.queryByText(/A new list in Resend starts unticked/)).toBeNull();
    expect(page.container.querySelector('input[type="checkbox"]')).toBeNull();
  });
});
