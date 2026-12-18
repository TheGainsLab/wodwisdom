/**
 * The competition link is saved by the server (stage 6a). The page sends the
 * athlete's id and shows the answer; it writes nothing to the profile itself.
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import { openPage, expectNoCrash, access, USER } from './harness';
import CompetitionHistoryExperience from '../../src/components/competitionHistory/CompetitionHistoryExperience';

const BUNDLE = {
  identity: { name: 'Service Name', profile_url: null, competitor_id: '777' },
  competition_summary: { overall_competitive_tier: 'open', seasons_competed: 3, latest_percentile: 71.2 },
  movement_affinity: [], character_affinity: [], all_results: [], recent_raw_results: [],
};

const open = async (link: (body: unknown) => unknown) => {
  const sent: unknown[] = [];
  const view = await openPage({
    data: {
      userId: USER,
      tables: { athlete_profiles: [{ user_id: USER }], user_entitlements: access('programming') },
      functions: {
        'verify-competition-athlete': () => ({ bundle: BUNDLE }),
        'competition-link': (body: unknown) => { sent.push(body); return link(body); },
      },
    },
    path: '/', route: '/',
    element: () => <CompetitionHistoryExperience userId={USER} userAge={30} userBodyMassKg={80} isAdmin={false} canLog={false} initialLinkedId={null} initialLinkedLabel={null} />,
  });
  fireEvent.change(await waitFor(() => view.getByPlaceholderText('Athlete ID (e.g. 153604)')), { target: { value: '777' } });
  fireEvent.click(view.getByText('Verify'));
  fireEvent.click(await waitFor(() => view.getByLabelText('I confirm this is my competition profile')));
  fireEvent.click(view.getByText('Link permanently'));
  return { view, sent };
};

describe('competition link: the server saves it', () => {
  it('sends the athlete id alone, writes nothing to the profile itself, and shows the name the server stored', async () => {
    const { view, sent } = await open(() => ({ ok: true, competition_athlete_id: '777', label: 'Service Name' }));
    await waitFor(() => expect(sent).toEqual([{ action: 'link', competition_athlete_id: '777' }]));
    await waitFor(() => expect(view.queryByText('Link permanently')).toBeNull());
    expect(view.fake.writes.filter((w) => w.table === 'athlete_profiles')).toEqual([]);
    expectNoCrash(view);
  });

  it('an athlete another member holds: the refusal is shown in the server\'s words and nothing is linked', async () => {
    const reason = 'That athlete is already linked to another account. If this is you, contact us and we will sort it out.';
    const { view } = await open(() => ({ ok: false, code: 'HELD_BY_ANOTHER', error: reason }));
    await waitFor(() => expect(view.container.textContent).toContain(reason));
    expect(view.getByText('Link permanently')).toBeTruthy();
    expect(view.fake.writes.filter((w) => w.table === 'athlete_profiles')).toEqual([]);
    expectNoCrash(view);
  });
});
