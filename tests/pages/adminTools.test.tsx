/**
 * The admin page's links (2026-12-22): the pages about members sit under
 * Active Users; the four that are not about members (the system's own checks
 * and the content consoles) sit together under "Tools".
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { waitFor } from '@testing-library/react';
import AdminPage from '../../src/pages/AdminPage';
import { openPage, expectNoCrash, USER } from './harness';

const STATS = {
  active_today: 1, active_7d: 2, active_30d: 3, total_users: 4,
  new_signups_7d: 0, new_signups_30d: 0, users_with_entitlements: 0, entitlements: [],
  profiles_with_lifts: 0, profiles_with_evaluation: 0, profiles_with_program: 0,
};

describe('Admin: the Tools group', () => {
  it('holds Ops Health, Research Library, Signatures and Program Score, and nothing about members', async () => {
    const page = await openPage({
      data: { userId: USER, tables: { profiles: [{ id: USER, role: 'admin' }] }, rpc: { admin_overview_stats: STATS, admin_continuum_population: null } },
      path: '/admin?tab=overview', route: '/admin',
      element: (s) => <AdminPage session={s} />,
    });
    await waitFor(() => expect(page.getByText('Tools')).toBeTruthy());
    expectNoCrash(page);

    const names = (heading: string) => {
      const row = page.getByText(heading).nextElementSibling as HTMLElement;
      return Array.from(row.querySelectorAll('button')).map((b) => b.textContent);
    };
    expect(names('Tools')).toEqual(['Ops Health →', 'Research Library →', 'Signatures →', 'Program Score →']);

    // The member pages stay where they were, and each link appears once.
    expect(page.getAllByText('Reports →').length).toBe(1);
    // The feed is the Activity tab now (2026-12-23), not a link.
    expect(page.queryByText('Activity Feed →')).toBeNull();
    // Outreach is the Members tab's Profile stage now (2026-12-23).
    expect(page.queryByText('Outreach →')).toBeNull();
    for (const label of ['Ops Health →', 'Research Library →', 'Signatures →', 'Program Score →']) expect(page.getAllByText(label).length).toBe(1);
  });
});
