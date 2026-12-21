/**
 * The coach's profile card showing a member's numbers (2026-12-01). A member
 * who told the coach a new max used to get a card that added a sentence to
 * their goal, or no card at all.
 */
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import ProfileUpdateCard, { type ProfileProposalData } from '../../src/components/ProfileUpdateCard';
import { profileCardShown } from '../../supabase/functions/_shared/profile-update.ts';

/** The card as the server sends it: its own lines worked out by the server's rule. */
const withShown = (d: Omit<ProfileProposalData, 'shown'>): ProfileProposalData =>
  ({ ...d, shown: profileCardShown(d.current as never, d.proposal) });

const CURRENT = {
  days_per_week: 4, goal: 'Get stronger', injuries_constraints: null, units: 'lbs',
  lifts: { back_squat: 400 }, skills: { toes_to_bar: 'beginner' }, conditioning: { '2k_row': '7:30' }, bodyweight: 200,
};

describe('Profile card: the member\'s numbers', () => {
  it('shows a new max as old → new with Apply, and adds nothing to the goal', () => {
    const page = render(
      <ProfileUpdateCard
        data={withShown({ proposal_id: 'p1', rationale: 'Your back squat is 425 now.', current: CURRENT, proposal: { lifts: { back_squat: 425 } } })}
        status="pending"
        onResolve={() => {}}
      />,
    );
    expect(page.getByText('Back squat max:', { exact: false })).toBeTruthy();
    expect(page.getByText('400 lbs')).toBeTruthy();
    expect(page.getByText('→ 425 lbs', { exact: false })).toBeTruthy();
    expect(page.getByText('Apply')).toBeTruthy();
    expect(page.queryByText(/Adding to your goals/)).toBeNull();
  });

  it('shows a skill rating, a benchmark and bodyweight the same way', () => {
    const page = render(
      <ProfileUpdateCard
        data={withShown({ proposal_id: 'p2', rationale: 'x', current: CURRENT, proposal: { skills: { toes_to_bar: 'advanced' }, conditioning: { '2k_row': '7:15' }, bodyweight: 195 } })}
        status="pending"
        onResolve={() => {}}
      />,
    );
    expect(page.getByText('→ advanced', { exact: false })).toBeTruthy();
    expect(page.getByText('→ 7:15', { exact: false })).toBeTruthy();
    expect(page.getByText('→ 195 lbs', { exact: false })).toBeTruthy();
  });

  it('a card from before this change, with no numbers, renders as it did', () => {
    const page = render(
      <ProfileUpdateCard
        data={withShown({ proposal_id: 'p3', rationale: 'x', current: { days_per_week: 5, goal: null, injuries_constraints: null }, proposal: { days_per_week: 4 } })}
        status="applied"
        effect="It applies from your next month."
        onResolve={() => {}}
      />,
    );
    expect(page.getByText('Training days/week:', { exact: false })).toBeTruthy();
    expect(page.getByText(/Applied\. It applies from your next month\./)).toBeTruthy();
  });
});
