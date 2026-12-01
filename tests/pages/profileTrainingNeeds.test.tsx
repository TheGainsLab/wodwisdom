/**
 * The profile's card under the newest month: what the month is built around.
 *
 * It used to list the evaluation's ranked needs ("Your training needs", and
 * before that "This cycle's plan"). The program is planned from the member's
 * profile, not from that list, so the card now shows the planner's own words
 * to the member (month_plan.for_the_member), and nothing for a month planned
 * before the planner wrote them (founder, 2026-12-01).
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import AthletePage from '../../src/pages/AthletePage';
import { openPage, expectNoCrash, USER } from './harness';
import { programTables } from './fixtures';

const NEEDS = [{ id: 'cs1', user_id: USER, version: 1, coach_state: { priorities: [{ rank: 1, focus: 'powerlifting_strength', athlete_facing_rationale: 'Your squat lags your pull.' }] } }];

async function openHistory(tables: Record<string, unknown[]>) {
  const page = await openPage({ data: { userId: USER, tables: tables as never }, path: '/profile', route: '/profile', element: (s) => <AthletePage session={s} /> });
  expectNoCrash(page);
  fireEvent.click(await waitFor(() => page.getByText('AI Evaluation History'), { timeout: 4000 }));
  return page;
}

describe('Profile: what this month is built around', () => {
  it("shows the planner's words for the month, and not the evaluation's ranked list", async () => {
    const tables = programTables({ weeks: [[1, 1, 'written']] } as never, ['programming', 'ai_chat', 'nutrition']);
    tables.coach_states = NEEDS as never;
    const rows = tables.program_month_skeletons as Array<{ skeleton: { month_plan?: Record<string, unknown> } }>;
    rows[0].skeleton = { ...rows[0].skeleton, month_plan: { ...(rows[0].skeleton.month_plan ?? {}), for_the_member: 'This month is built around your squat and your longer efforts.' } };
    const page = await openHistory(tables);
    const title = await waitFor(() => page.getByText('What this month is built around'), { timeout: 4000 });
    fireEvent.click(title);
    await waitFor(() => expect(page.container.textContent).toContain('This month is built around your squat and your longer efforts.'));
    expect(page.queryByText('Your training needs')).toBeNull();
    expect(page.container.textContent).not.toContain('Your squat lags your pull.');
    expect(page.container.textContent).not.toContain('Powerlifting Strength');
    expectNoCrash(page);
  });

  it('a month planned before the planner wrote those words shows no card', async () => {
    const tables = programTables({ weeks: [[1, 1, 'written']] } as never, ['programming', 'ai_chat', 'nutrition']);
    tables.coach_states = NEEDS as never;
    const page = await openHistory(tables);
    await waitFor(() => expect(page.container.textContent).toContain('Month 1'), { timeout: 4000 });
    expect(page.queryByText('What this month is built around')).toBeNull();
    expect(page.queryByText('Your training needs')).toBeNull();
    expect(page.container.textContent).not.toContain('Your squat lags your pull.');
    expectNoCrash(page);
  });
});
