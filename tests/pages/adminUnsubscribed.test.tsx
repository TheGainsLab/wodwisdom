/**
 * Unsubscribes and the email an admin sends by hand (2026-12-28):
 *  - the Members tab has an Unsubscribed tab beside the stages. It is not a
 *    stage: its people keep their stage, and the stage counts do not change;
 *  - the composer tells a group email (unsubscribe line, never sent to
 *    someone who unsubscribed) from a personal note (no line; a warning and
 *    one more confirmation when the person has unsubscribed).
 * No email is sent here: the send function is a stand-in.
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import AdminPage from '../../src/pages/AdminPage';
import AdminUserDetailPage from '../../src/pages/AdminUserDetailPage';
import { openPage, expectNoCrash, USER } from './harness';

const row = (id: string, name: string, stage: string, group: string, extra: Record<string, unknown> = {}) => ({
  id, email: `${id}@example.com`, full_name: name, role: 'user', signup_date: '2026-12-01T00:00:00Z', last_active: '2026-12-20T00:00:00Z',
  entitlements: [], question_count: 0, total_tokens: 0, engine_day: null, engine_sessions_count: 0, nutrition_days_logged: 0,
  workouts_logged: 0, programs_count: 0, has_profile: true, email_count: 2, last_email_at: '2026-12-10T00:00:00Z', is_paid_subscriber: false,
  competition_linked: false, competition_athlete_label: null, email_confirmed: true, has_lifts: false, has_evaluation: false,
  has_generated_program: false, pipeline_stage: stage, stage_group: group, past_user: false,
  personal_email_count: 0, last_personal_email_at: null, email_opt_out: false, ...extra,
});
const LIST = [
  row('p1', 'Pat Ready', 'profile_started', 'eval_ready'),
  row('p2', 'Una Optout', 'profile_started', 'eval_ready', { email_opt_out: true }),
  row('e1', 'Eve Optout', 'evaluated', 'not_emailed', { email_opt_out: true }),
  row('s1', 'Sam Engine', 'subscriber', 'active', { entitlements: ['engine'], is_paid_subscriber: true }),
];
const openList = (path = '/admin', list: unknown[] = LIST) => openPage({
  data: { userId: USER, tables: { profiles: [{ id: USER, role: 'admin' }] }, rpc: { admin_user_list_v2: list, admin_overview_stats: {}, admin_continuum_population: null, admin_stage_outcomes: [], admin_member_signals: [] } },
  path, route: '/admin', element: (s) => <AdminPage session={s} />,
});
type Page = Awaited<ReturnType<typeof openList>>;
const chip = (page: Page, label: string) =>
  Array.from(page.container.querySelectorAll('button.source-btn')).find((b) => (b.textContent ?? '').startsWith(label)) as HTMLElement | undefined;

describe('Admin: the Unsubscribed tab', () => {
  it('lists the people who unsubscribed with their stage, and leaves the stage counts as they were', async () => {
    const page = await openList();
    await waitFor(() => expect(page.getByText('Pat Ready')).toBeTruthy());
    expectNoCrash(page);
    expect(chip(page, 'All')?.textContent).toBe('All 4');
    expect(chip(page, 'Profile')?.textContent).toBe('Profile 2');
    expect(chip(page, 'Evaluated')?.textContent).toBe('Evaluated 1');
    expect(chip(page, 'Unsubscribed')?.textContent).toBe('Unsubscribed 2');

    fireEvent.click(chip(page, 'Unsubscribed')!);
    expect(chip(page, 'Unsubscribed')?.className).toContain('active');
    expect(chip(page, 'All')?.className).not.toContain('active');
    expect(page.getByText('Una Optout')).toBeTruthy();
    expect(page.getByText('Eve Optout')).toBeTruthy();
    expect(page.queryByText('Pat Ready')).toBeNull();
    expect(page.queryByText('Sam Engine')).toBeNull();
    expect(page.getByText(/used the unsubscribe link/)).toBeTruthy();
    // Each keeps their stage badge.
    expect(page.getByText(/^Profile/, { selector: 'span' })).toBeTruthy();
    expect(page.getByText(/^Evaluated/, { selector: 'span' })).toBeTruthy();
    // The counts are the same with the tab open.
    expect(chip(page, 'Profile')?.textContent).toBe('Profile 2');
    expect(chip(page, 'All')?.textContent).toBe('All 4');

    // A stage chip leaves the tab, and the badge follows them into their stage.
    fireEvent.click(chip(page, 'Profile')!);
    expect(chip(page, 'Unsubscribed')?.className).not.toContain('active');
    expect(page.getByText('Pat Ready')).toBeTruthy();
    expect(page.getByText('Una Optout')).toBeTruthy();
    expect(page.getAllByText('unsubscribed').length).toBe(1);
  });

  it('opens on the tab from its link', async () => {
    const page = await openList('/admin?unsub=1');
    await waitFor(() => expect(page.getByText('Una Optout')).toBeTruthy());
    expect(chip(page, 'Unsubscribed')?.className).toContain('active');
    expect(page.queryByText('Pat Ready')).toBeNull();
  });

  it('shows no tab or badge for a list that cannot say who unsubscribed (before the migration runs)', async () => {
    const old = LIST.map(({ email_opt_out: _o, ...r }) => r);
    const page = await openList('/admin', old);
    await waitFor(() => expect(page.getByText('Pat Ready')).toBeTruthy());
    expectNoCrash(page);
    expect(chip(page, 'Unsubscribed')).toBeUndefined();
    expect(page.queryByText('unsubscribed')).toBeNull();
  });
});

const MEMBER = 'aaaaaaaa-1111-4111-8111-111111111111';
type Sent = Record<string, unknown>;
const openMember = (optedOut: boolean | null, sent: Sent[], answer: (body: Sent) => unknown) => openPage({
  data: {
    userId: USER,
    tables: { profiles: [{ id: USER, role: 'admin' }], email_sends: [] },
    rpc: {
      admin_user_detail: { profile: { id: MEMBER, email: 'una@example.com', full_name: 'Una Optout', role: 'user', signup_date: '2026-12-01T00:00:00Z' } },
      ...(optedOut === null ? {} : { admin_user_email_opt_out: optedOut }),
    },
    functions: { 'admin-send-email': (body: unknown) => { sent.push(body as Sent); return answer(body as Sent); } },
  },
  path: `/admin/users/${MEMBER}`, route: '/admin/users/:id', element: (s) => <AdminUserDetailPage session={s} />,
});
const write = (page: Awaited<ReturnType<typeof openMember>>) => {
  fireEvent.change(page.getByPlaceholderText('Just checking in'), { target: { value: 'Hello' } });
  fireEvent.change(page.container.querySelector('textarea')!, { target: { value: 'Hey {first_name}' } });
};
const groupBox = (page: Awaited<ReturnType<typeof openMember>>) =>
  page.getByText('Group email').closest('label')!.querySelector('input') as HTMLInputElement;

describe('Admin: the composer and unsubscribes', () => {
  it('sends a plain custom message as a personal note, and a ticked one as a group email', async () => {
    const sent: Sent[] = [];
    const page = await openMember(false, sent, () => ({ ok: true }));
    await waitFor(() => expect(page.getByText('Group email')).toBeTruthy());
    expectNoCrash(page);
    expect(page.queryByText(/has unsubscribed from email/)).toBeNull();
    expect(groupBox(page).checked).toBe(false);

    write(page);
    fireEvent.click(page.getByText('Send →'));
    expect(page.getByText('Personal note: no unsubscribe line.')).toBeTruthy();
    fireEvent.click(page.getByText('Confirm Send'));
    await waitFor(() => expect(sent.length).toBe(1));
    expect(sent[0].group).toBe(false);
    expect(sent[0].confirm_opted_out).toBe(false);

    await waitFor(() => expect(page.getByText('Send →')).toBeTruthy());
    write(page);
    fireEvent.click(groupBox(page));
    fireEvent.click(page.getByText('Send →'));
    expect(page.getByText('Group email: goes with an unsubscribe line.')).toBeTruthy();
    fireEvent.click(page.getByText('Confirm Send'));
    await waitFor(() => expect(sent.length).toBe(2));
    expect(sent[1].group).toBe(true);
  });

  it('a loaded draft and the template are group emails', async () => {
    const page = await openMember(false, [], () => ({ ok: true }));
    await waitFor(() => expect(page.getByText('Group email')).toBeTruthy());
    fireEvent.click(page.getByText('Load draft: Checkout abandoner'));
    expect(groupBox(page).checked).toBe(true);
    fireEvent.change(page.container.querySelector('select')!, { target: { value: 'welcome_back' } });
    expect(groupBox(page).checked).toBe(true);
    expect(groupBox(page).disabled).toBe(true);
  });

  it('warns that the person unsubscribed, and a personal note goes only after one more confirmation', async () => {
    const sent: Sent[] = [];
    const page = await openMember(true, sent, (b) => b.confirm_opted_out
      ? { ok: true }
      : { ok: false, code: 'opted_out_confirm', error: 'This person has unsubscribed.' });
    await waitFor(() => expect(page.getByText('Una Optout has unsubscribed from email.')).toBeTruthy());
    expect(page.getByText(/A personal note can still go/)).toBeTruthy();

    write(page);
    fireEvent.click(page.getByText('Send →'));
    fireEvent.click(page.getByText('Confirm Send'));
    await waitFor(() => expect(page.getByText('Send anyway')).toBeTruthy());
    expect(page.getByText(/Nothing was sent\. Send this personal note anyway\?/)).toBeTruthy();
    expect(sent.length).toBe(1);

    fireEvent.click(page.getByText('Send anyway'));
    await waitFor(() => expect(sent.length).toBe(2));
    expect(sent[1].confirm_opted_out).toBe(true);
    expect(sent[1].group).toBe(false);
    await waitFor(() => expect(page.getByText('Send →')).toBeTruthy());
  });

  it('says a group email was not sent to someone who unsubscribed, and offers no way round it', async () => {
    const sent: Sent[] = [];
    const page = await openMember(null, sent, () => ({ ok: false, code: 'opted_out', error: 'Not sent: this person has unsubscribed, and group emails skip anyone who has.' }));
    await waitFor(() => expect(page.getByText('Group email')).toBeTruthy());
    // Before the migration runs the page cannot warn ahead of time.
    expect(page.queryByText(/has unsubscribed from email/)).toBeNull();

    write(page);
    fireEvent.click(groupBox(page));
    fireEvent.click(page.getByText('Send →'));
    fireEvent.click(page.getByText('Confirm Send'));
    await waitFor(() => expect(page.getByText(/Not sent: this person has unsubscribed/)).toBeTruthy());
    expect(page.queryByText('Send anyway')).toBeNull();
    expect(page.getByText('A group email will not be sent to them.')).toBeTruthy();
    expect(sent.length).toBe(1);
  });
});
