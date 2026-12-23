/**
 * The Coach chat tab of the admin page (2026-12-23): access to what members
 * ask the AI coach, by member and by question.
 *  - By member: one row each, with stage, counts, top themes, disputes and
 *    pain; sortable; filterable by stage.
 *  - By question: newest first, the answer opens in place; theme, mark,
 *    stage, member and search are sent to the server; button taps are hidden
 *    unless asked for.
 *  - Choosing a member shows only their questions.
 *  - An old ?tab=engagement link opens it; the tiles and lists it replaced
 *    are gone.
 *  - The theme codes are the same in the screen, the labelling job and the
 *    database.
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import AdminPage from '../../src/pages/AdminPage';
import { THEME_CODES, themeLabel } from '../../src/components/admin/chatThemes';
import { openPage, expectNoCrash, USER } from './harness';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MEMBERS = [
  { user_id: A, user_name: 'Ada Heavy', user_email: 'ada@example.com', stage: 'subscriber', stage_group: 'active',
    questions_7d: 39, questions_30d: 162, questions_total: 456, last_asked_at: '2026-12-22T10:00:00Z', disputes: 2, pain: 0,
    top_themes: [{ theme: 'A1', n: 77 }, { theme: 'D1', n: 63 }] },
  { user_id: B, user_name: 'Bo Gone', user_email: 'bo@example.com', stage: 'churned', stage_group: null,
    questions_7d: 0, questions_30d: 3, questions_total: 40, last_asked_at: '2026-12-01T10:00:00Z', disputes: 9, pain: 4,
    top_themes: [{ theme: 'C4', n: 12 }] },
];
const QUESTIONS = {
  total: 2, members: 2, has_more: false,
  questions: [
    { id: 'q1', user_id: B, user_name: 'Bo Gone', user_email: 'bo@example.com', stage: 'churned', stage_group: null,
      asked_at: '2026-12-01T10:00:00Z', question: 'I only have 60min, why is every day 90min?', answer: 'You are right, here is a shorter day.',
      screen: 'workout', tap: false, theme: 'C4', dispute: true, pain: false, not_english: false },
    { id: 'q2', user_id: A, user_name: 'Ada Heavy', user_email: 'ada@example.com', stage: 'subscriber', stage_group: 'active',
      asked_at: '2026-11-30T10:00:00Z', question: 'My knee is sore on squats', answer: null,
      screen: null, tap: false, theme: 'B1', dispute: false, pain: true, not_english: false },
  ],
};

const open = (path = '/admin?tab=chat') => {
  const rpcCalls: Array<{ name: string; args: unknown }> = [];
  return openPage({
    data: { userId: USER, tables: { profiles: [{ id: USER, role: 'admin' }] }, rpcCalls,
      rpc: { admin_coach_chat_members: MEMBERS, admin_coach_chat_questions: QUESTIONS, admin_user_list_v2: [] } },
    path, route: '/admin', element: (s) => <AdminPage session={s} />,
  }).then((page) => ({ page, rpcCalls }));
};
const lastAsk = (calls: Array<{ name: string; args: unknown }>) =>
  calls.filter((c) => c.name === 'admin_coach_chat_questions').at(-1)!.args as Record<string, unknown>;
const memberNames = (page: Awaited<ReturnType<typeof open>>['page']) =>
  Array.from(page.container.querySelectorAll('[data-chat-member]')).map((el) => el.querySelector('button')!.textContent);

describe('Admin: Coach chat, by member', () => {
  it('lists who asks, with their stage, counts, themes and marks, and opens for an old Engagement link', async () => {
    const { page } = await open('/admin?tab=engagement');
    await waitFor(() => expect(page.getByText('Ada Heavy')).toBeTruthy());
    expectNoCrash(page);
    const ada = within(page.getByText('Ada Heavy').closest('[data-chat-member]') as HTMLElement);
    expect(ada.getByText('Subscriber')).toBeTruthy();
    expect(ada.getByText('39').parentElement!.textContent).toBe('39 in 7 days');
    expect(ada.getByText('2 disputes')).toBeTruthy();
    expect(ada.getByText(/Mostly: Review what I did \(77\) · Pace and targets \(63\)/)).toBeTruthy();
    const bo = within(page.getByText('Bo Gone').closest('[data-chat-member]') as HTMLElement);
    expect(bo.getByText('Churned')).toBeTruthy();
    expect(bo.getByText('pain ×4')).toBeTruthy();
    // What the tab replaced.
    for (const gone of ['AI Chat Insights', 'Feature Requests', 'Review Queue', 'Review Worthy', 'Buying Intent', 'View Chat Ratings →'])
      expect(page.queryByText(gone)).toBeNull();
  });

  it('sorts by the column chosen and narrows to a stage', async () => {
    const { page } = await open();
    await waitFor(() => expect(page.getByText('Ada Heavy')).toBeTruthy());
    expect(memberNames(page)).toEqual(['Ada Heavy', 'Bo Gone']);
    fireEvent.click(page.getByText('Disputes'));
    expect(memberNames(page)).toEqual(['Bo Gone', 'Ada Heavy']);
    fireEvent.click(page.getByText('Churned', { selector: 'button' }));
    expect(memberNames(page)).toEqual(['Bo Gone']);
    expect(page.getByText('1 member has asked the coach')).toBeTruthy();
  });
});

describe('Admin: Coach chat, by question', () => {
  it('shows each question with its member, stage, theme and marks, and opens the answer in place', async () => {
    const { page, rpcCalls } = await open();
    await waitFor(() => expect(page.getByText('By question')).toBeTruthy());
    fireEvent.click(page.getByText('By question'));
    await waitFor(() => expect(page.getByText('I only have 60min, why is every day 90min?')).toBeTruthy());
    expect(page.getByText('2 questions · 2 members')).toBeTruthy();
    const row = within(page.getByText('I only have 60min, why is every day 90min?').closest('[data-chat-question]') as HTMLElement);
    expect(row.getByText('Bo Gone')).toBeTruthy();
    expect(row.getByText('Churned')).toBeTruthy();
    expect(row.getByText("Doesn't fit me")).toBeTruthy();
    expect(row.getByText('dispute')).toBeTruthy();
    expect(row.queryByText('You are right, here is a shorter day.')).toBeNull();
    fireEvent.click(row.getByText("Show the coach's answer"));
    expect(row.getByText('You are right, here is a shorter day.')).toBeTruthy();
    // Taps are left out unless asked for.
    expect(lastAsk(rpcCalls)).toMatchObject({ p_taps: false, p_theme: null, p_user: null, p_stage: null, p_mark: null, p_search: null });
  });

  it('sends the theme, mark, stage, search and taps chosen to the server', async () => {
    const { page, rpcCalls } = await open();
    await waitFor(() => expect(page.getByText('By question')).toBeTruthy());
    fireEvent.click(page.getByText('By question'));
    await waitFor(() => expect(page.getByLabelText('Theme')).toBeTruthy());
    fireEvent.change(page.getByLabelText('Theme'), { target: { value: 'C4' } });
    fireEvent.click(page.getByText('Disputes the coach'));
    fireEvent.click(page.getByText('Churned', { selector: 'button' }));
    fireEvent.change(page.getByLabelText('Search questions'), { target: { value: ' 60min ' } });
    fireEvent.click(page.getByText('Search'));
    fireEvent.click(page.getByText('Button taps hidden'));
    await waitFor(() => expect(lastAsk(rpcCalls)).toMatchObject({
      p_theme: 'C4', p_mark: 'dispute', p_stage: 'churned', p_search: '60min', p_taps: true, p_before: null,
    }));
  });

  it("shows only one member's questions when their name is chosen, from either view", async () => {
    const { page, rpcCalls } = await open();
    await waitFor(() => expect(page.getByText('Bo Gone')).toBeTruthy());
    fireEvent.click(page.getByText('Bo Gone'));
    await waitFor(() => expect(page.getByText('Only Bo Gone ✕')).toBeTruthy());
    expect(lastAsk(rpcCalls)).toMatchObject({ p_user: B });
    expect(page.getByText('Full conversation →')).toBeTruthy();
    fireEvent.click(page.getByText('Only Bo Gone ✕'));
    await waitFor(() => expect(lastAsk(rpcCalls)).toMatchObject({ p_user: null }));
  });

  it('says so when nothing has been asked, as before the migration is run', async () => {
    const page = await openPage({
      data: { userId: USER, tables: { profiles: [{ id: USER, role: 'admin' }] }, rpc: { admin_user_list_v2: [] } },
      path: '/admin?tab=chat', route: '/admin', element: (s) => <AdminPage session={s} />,
    });
    await waitFor(() => expect(page.getByText('No member at this stage has asked the coach anything.')).toBeTruthy());
    expectNoCrash(page);
  });
});

describe('Coach chat themes', () => {
  const quoted = (src: string) => Array.from(src.matchAll(/["']([A-Z][0-9])["']/g)).map((m) => m[1]);
  it('are the same codes in the screen, the labelling job and the database', () => {
    const job = readFileSync('supabase/functions/classify-chat-questions/index.ts', 'utf8');
    const jobCodes = quoted(job.slice(job.indexOf('export const THEMES'), job.indexOf(']);', job.indexOf('export const THEMES'))));
    const sql = readFileSync('supabase/migrations/20261223300000_coach_chat_themes.sql', 'utf8');
    const sqlCodes = quoted(sql.slice(sql.indexOf('cqi_theme_check CHECK'), sql.indexOf('CREATE INDEX')));
    expect([...jobCodes].sort()).toEqual([...THEME_CODES].sort());
    expect([...sqlCodes].sort()).toEqual([...THEME_CODES].sort());
    expect(new Set(THEME_CODES).size).toBe(26);
    // Every code is described to the labelling model, and named for admins.
    for (const code of THEME_CODES) {
      expect(job).toContain(`- ${code} `);
      expect(themeLabel(code)).not.toBe(code);
    }
  });
});
