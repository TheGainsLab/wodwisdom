/**
 * Which profile steps are done is the server's answer (stage 5b). A page
 * shows it; none works it out from the profile row.
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { waitFor } from '@testing-library/react';
import { openPage, expectNoCrash, access, USER } from './harness';
import { profilePageOf } from './profileSteps';
import HomePage from '../../src/pages/HomePage';
import AthletePage from '../../src/pages/AthletePage';

const done = { complete: true, missing: [] };
const open = (missing: string[]) => ({ complete: false, missing });
// The steps are whatever the test makes the server say; the rest of the answer is the server's own rule on the row.
const answer = (s: Record<string, unknown>) => () => ({ signed_in: true, profile_page: profilePageOf({ athlete_profiles: [{ ...ROW }], user_entitlements: access('programming') }, USER).profile_page, profile_steps: { highestCompleteTier: 0, nextTier: 1, canRunEval: false, canRunPrograms: false, ...s } });

// A row the old Home rule called "step 1 done" (age, bodyweight, gender) and
// "step 2 done" (the stamp). The page must not look at it for that.
const ROW = { user_id: USER, age: 30, bodyweight: 180, gender: 'male', units: 'lbs', height: 70, athletic_reviewed_at: '2026-12-01T00:00:00Z', lifts: {}, skills: {}, conditioning: {}, equipment: {} };

const home = (functions: Record<string, unknown>) => openPage({
  data: { userId: USER, tables: { athlete_profiles: [{ ...ROW }], user_entitlements: access('programming') }, functions },
  path: '/', route: '/', element: (s) => <HomePage session={s} />,
});

describe('profile steps come from the server', () => {
  it('Home: the server says step 1 is open, so the button starts the profile, whatever the row holds', async () => {
    const view = await home({ 'account-status': answer({ tier1: open(['height']), tier2: open([]), tier3: open([]) }) });
    await waitFor(() => expect(view.container.textContent).toContain('Start my profile'));
    expectNoCrash(view);
  });

  it('Home: the server says steps 1 and 2 are done, so the button runs the evaluation', async () => {
    const view = await home({ 'account-status': answer({ tier1: done, tier2: done, tier3: open(['goal']) }) });
    await waitFor(() => expect(view.container.textContent).toContain('Run my evaluation'));
    expectNoCrash(view);
  });

  it('Home: with no answer from the server, no step is shown as done', async () => {
    const view = await home({ 'account-status': () => null });
    await waitFor(() => expect(view.container.textContent).toContain('Start my profile'));
    expectNoCrash(view);
  });

  it('Profile: with no answer from the server the page asks to try again and shows no badges of its own', async () => {
    const view = await openPage({
      data: { userId: USER, tables: { athlete_profiles: [{ ...ROW }], user_entitlements: access('programming') }, functions: { 'account-status': () => null } },
      path: '/profile', route: '/profile', element: (s) => <AthletePage session={s} />,
    });
    await waitFor(() => expect(view.container.textContent).toMatch(/try again|retry|couldn.t load/i));
    expect(view.container.textContent).not.toContain('Complete ✓');
  });
});
