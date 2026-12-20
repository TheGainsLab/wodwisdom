/**
 * The coach's profile card showing the member's own goal box and injury note
 * (2026-12-05). The coach writes neither: the card opens the box holding what
 * is saved, the member edits it, and what they typed is what Apply sends.
 * Run: npm run test:pages
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import ProfileUpdateCard, { type ProfileProposalData } from '../../src/components/ProfileUpdateCard';
import { profileCardShown } from '../../supabase/functions/_shared/profile-update.ts';

/** The card as the server sends it: its own lines worked out by the server's rule. */
const withShown = (d: Omit<ProfileProposalData, 'shown'>): ProfileProposalData =>
  ({ ...d, shown: profileCardShown(d.current as never, d.proposal) });

const CURRENT = { days_per_week: 4, goal: 'Get stronger', injuries_constraints: 'Achilles tendinitis', units: 'lbs' };
const box = (page: ReturnType<typeof render>, label: RegExp) => page.getByLabelText(label) as HTMLTextAreaElement;

describe('Profile card: the member\'s own boxes', () => {
  it('opens the injury note holding what is saved, and Apply waits for an edit', () => {
    const onResolve = vi.fn();
    const page = render(
      <ProfileUpdateCard
        data={withShown({ proposal_id: 'p1', rationale: 'x', current: CURRENT, proposal: { edit_injuries: true } })}
        status="pending" onResolve={onResolve}
      />,
    );
    const note = box(page, /Your injuries \/ limitations, as saved/);
    expect(note.value).toBe('Achilles tendinitis');
    expect(page.queryByLabelText(/Your goal, as saved/)).toBeNull();
    const apply = page.getByText('Apply') as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    fireEvent.change(note, { target: { value: 'Achilles tendinitis. Sore right shoulder.' } });
    expect(apply.disabled).toBe(false);
    fireEvent.click(apply);
    expect(onResolve).toHaveBeenCalledWith('apply', { injuries_text: 'Achilles tendinitis. Sore right shoulder.' });
  });

  it('opens the goal box the same way, and sends only the box it showed', () => {
    const onResolve = vi.fn();
    const page = render(
      <ProfileUpdateCard
        data={withShown({ proposal_id: 'p2', rationale: 'x', current: CURRENT, proposal: { edit_goal: true } })}
        status="pending" onResolve={onResolve}
      />,
    );
    const goal = box(page, /Your goal, as saved/);
    expect(goal.value).toBe('Get stronger');
    fireEvent.change(goal, { target: { value: 'Hyrox in March' } });
    fireEvent.click(page.getByText('Apply'));
    expect(onResolve).toHaveBeenCalledWith('apply', { goal_text: 'Hyrox in March' });
  });

  it('a saved "None" is an empty injury box, and a member with nothing saved gets empty boxes', () => {
    const page = render(
      <ProfileUpdateCard
        data={withShown({ proposal_id: 'p3', rationale: 'x', current: { days_per_week: null, goal: null, injuries_constraints: 'None' }, proposal: { edit_goal: true, edit_injuries: true } })}
        status="pending" onResolve={() => {}}
      />,
    );
    expect(box(page, /Your injuries \/ limitations, as saved/).value).toBe('');
    expect(box(page, /Your goal, as saved/).value).toBe('');
  });

  it('a number change beside a box can be applied without editing the box, and a refusal shows the server\'s words', () => {
    const page = render(
      <ProfileUpdateCard
        data={withShown({ proposal_id: 'p4', rationale: 'x', current: CURRENT, proposal: { days_per_week: 3, edit_goal: true } })}
        status="error" error="Your goal was changed after this card was shown, so nothing was saved. Ask again to see it as it is now."
        onResolve={() => {}}
      />,
    );
    expect((page.getByText('Apply') as HTMLButtonElement).disabled).toBe(false);
    expect(page.getByText(/Your goal was changed after this card was shown/)).toBeTruthy();
  });

  it('a card drawn before this change still shows the text the coach wrote', () => {
    const page = render(
      <ProfileUpdateCard
        data={withShown({ proposal_id: 'p5', rationale: 'x', current: CURRENT, proposal: { goal_append: 'Nov 2026 update: Hyrox', injuries_replace: 'Sore shoulder' } })}
        status="pending" onResolve={() => {}}
      />,
    );
    expect(page.getByText('Nov 2026 update: Hyrox')).toBeTruthy();
    expect(page.getByText('Sore shoulder')).toBeTruthy();
    expect((page.getByText('Apply') as HTMLButtonElement).disabled).toBe(false);
  });
});
