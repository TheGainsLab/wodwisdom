/**
 * The profile's evaluation card that lists what the evaluation named.
 *
 * It was titled "This cycle's plan — what your program is built around" and
 * told the member lower-ranked areas were "parked this cycle". The program is
 * no longer built from that ranking (founder, 2026-11-28), so the card is
 * "Your training needs" and says nothing about what the program will do.
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import AthletePage from '../../src/pages/AthletePage';
import { openPage, expectNoCrash, USER } from './harness';
import { programTables } from './fixtures';

describe('Profile: Your training needs', () => {
  it('a member with a program sees the needs card, with no claim about the program', async () => {
    const tables = programTables({ weeks: [[1, 1, 'written']] } as never, ['programming', 'ai_chat', 'nutrition']);
    // The stored evaluation names one need. (A stored row with no area name must not crash the card either.)
    tables.coach_states = [{ id: 'cs1', user_id: USER, version: 1, coach_state: { priorities: [{ rank: 1, focus: 'powerlifting_strength', athlete_facing_rationale: 'Your squat lags your pull.' }, { rank: 2, athlete_facing_rationale: 'Your 5k pace fades.' }] } }] as never;
    const page = await openPage({ data: { userId: USER, tables }, path: '/profile', route: '/profile', element: (s) => <AthletePage session={s} /> });
    expectNoCrash(page);
    fireEvent.click(await waitFor(() => page.getByText('AI Evaluation History'), { timeout: 4000 }));
    const title = await waitFor(() => page.getByText('Your training needs'), { timeout: 4000 });
    expect(page.queryByText(/This cycle.s plan/)).toBeNull();
    expect(page.queryByText(/what your program is built around/)).toBeNull();
    fireEvent.click(title);
    await waitFor(() => expect(page.container.textContent).toContain('Your squat lags your pull.'));
    expect(page.container.textContent).toContain('Powerlifting Strength');
    expect(page.container.textContent).toContain('Your 5k pace fades.');
    expect(page.queryByText(/parked/)).toBeNull();
    expect(page.queryByText(/this cycle/i)).toBeNull();
    expectNoCrash(page);
  });
});
