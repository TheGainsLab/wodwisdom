/**
 * The path from a new account to its first evaluation and the offer under it
 * (2026-12-27). Each stage of members who stopped lined up with a place where
 * the next step was hidden, off screen or behind an extra choice:
 *
 *  - account only: the welcome screen put three priced plans above the free
 *    evaluation the member had signed up for;
 *  - full profile, no evaluation: the Run button appeared at the top of the
 *    page while the member was at the bottom (covered in profileSave.test);
 *  - evaluated, no purchase: the evaluation stayed closed when it finished,
 *    the offer sat after its last line, and Home never mentioned it again.
 *
 * And four moments were not recorded, so no stall could be measured: the
 * welcome choice, the Run tap, the blank-numbers answer and the offer seen.
 * Run: npm run test:pages
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import WelcomePage from '../../src/pages/WelcomePage';
import HomePage from '../../src/pages/HomePage';
import AthletePage from '../../src/pages/AthletePage';
import { openPage, expectNoCrash, USER } from './harness';
import { programTables } from './fixtures';

type Page = Awaited<ReturnType<typeof openPage>>;
const events = (page: Page, name: string) => page.fake.writes
  .filter((w) => w.table === 'app_events' && w.op === 'insert')
  .map((w) => w.payload as { event: string; props: Record<string, unknown> })
  .filter((e) => e.event === name)
  .map((e) => e.props);

const PLANS = [
  { plan: 'programming', name: 'AI Programming', monthly: '$31.00', quarterly: '$77.00', includes: [], blurb: '' },
  { plan: 'all_access', name: 'All Access', monthly: '$51.00', quarterly: '$121.00', includes: [], blurb: '' },
  { plan: 'engine', name: 'AI Year of the Engine', monthly: '$32.00', quarterly: '$78.00', includes: [], blurb: '' },
];
const LIMITS = { coach_free: 3, coach_daily: 20, research_free: 3, research_daily: 20, human_coach_daily: 2 };
const STATUS = { signed_in: true, plans: PLANS, limits: LIMITS };

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const HEADLINE = 'Strong under the bar; your engine is what holds your scores back.';
const PRIORITY = 'A 7:20 2k row lags well behind your strength.';
const evaluation = (id = 'ev1') => ({
  id, user_id: USER, status: 'complete', visible: true, month_number: 1, created_at: ago(86400000), analysis: 'ok',
  structured_evaluation: {
    headline_takeaway: HEADLINE, strengths: ['A 405 deadlift is a solid base.'],
    weaknesses_and_priorities: [PRIORITY, 'Muscle-ups are at beginner level.'],
    detailed_analysis: 'You are a strength-biased athlete.', recommendations: ['Two aerobic sessions a week.'],
  },
});
const PROFILE = {
  user_id: USER, units: 'lbs', age: 30, height: 70, bodyweight: 180, gender: 'male',
  lifts: { back_squat: 300 }, skills: {}, conditioning: {}, equipment: {},
  athletic_reviewed_at: '2026-12-01T00:00:00Z',
};
/** A member with no program. `features` [] = a free account. */
const tables = (features: string[], evaluations: Record<string, unknown>[], profile: Record<string, unknown> = {}) => {
  const base = programTables({ weeks: [] as never }, features);
  return {
    ...base, programs: [], program_workouts: [], program_month_skeletons: [], training_evaluations: [],
    profile_evaluations: evaluations,
    athlete_profiles: [{ ...PROFILE, eval_credits_remaining: evaluations.length > 0 ? 0 : 1, ...profile }],
  };
};

describe('Welcome: the free evaluation first, then training', () => {
  const open = () => openPage({
    data: { userId: USER, tables: tables([], [], { athletic_reviewed_at: null, lifts: {} }), functions: { 'account-status': STATUS, 'account-settings': { ok: true } } },
    path: '/welcome', route: '/welcome', element: (s) => <WelcomePage session={s} />,
  });

  it('leads with the evaluation, then the Engine, Programming and All Access, and nothing else', async () => {
    const page = await open();
    expectNoCrash(page);
    const text = page.container.textContent ?? '';
    const at = (s: string) => { const i = text.indexOf(s); expect(i, `"${s}" is not on the screen`).toBeGreaterThanOrEqual(0); return i; };
    expect(at('Your free AI evaluation')).toBeLessThan(at('Or go straight to training'));
    expect(at('Or go straight to training')).toBeLessThan(at('AI Year of the Engine'));
    expect(at('AI Year of the Engine')).toBeLessThan(at('AI Programming'));
    expect(at('AI Programming')).toBeLessThan(at('All Access'));
    expect(page.getByText('No evaluation needed')).toBeTruthy();
    await waitFor(() => expect(page.getByText('$32.00')).toBeTruthy());
    // The Coach is a benefit of each choice, not a door; the Library is not here.
    expect(page.getByText(/3 free AI Coach questions/)).toBeTruthy();
    expect(page.getByText('Every plan includes AI Coach, up to 20 questions a day.')).toBeTruthy();
    expect(page.queryByText('Research Library')).toBeNull();
    expect(page.queryByText('AI Coach')).toBeNull();
    expect(page.queryByText(/pick your path/)).toBeNull();
    // One filled button: the evaluation.
    expect(page.container.querySelectorAll('button.auth-btn').length).toBe(1);
  });

  it('the evaluation button records the choice and opens the profile', async () => {
    const page = await open();
    fireEvent.click(page.getByText(/Start my free evaluation/));
    await waitFor(() => expect(page.getByText('navigated away')).toBeTruthy());
    expect(events(page, 'welcome_choice')).toEqual([expect.objectContaining({ choice: 'evaluation' })]);
  });

  it('a plan records which plan', async () => {
    const page = await open();
    fireEvent.click(page.getByText('AI Year of the Engine'));
    await waitFor(() => expect(page.getByText('navigated away')).toBeTruthy());
    expect(events(page, 'welcome_choice')).toEqual([expect.objectContaining({ choice: 'engine' })]);
  });
});

describe('Home after the evaluation', () => {
  const openHome = (features: string[], evaluations: Record<string, unknown>[]) =>
    openPage({ data: { userId: USER, tables: tables(features, evaluations) }, path: '/', route: '/', element: (s) => <HomePage session={s} /> });

  it('a free account: a card says what the evaluation found and gives the two next steps', async () => {
    const page = await openHome([], [evaluation()]);
    await waitFor(() => expect(page.getByText(HEADLINE)).toBeTruthy());
    expect(page.container.textContent).toContain(`Top priority: ${PRIORITY}`);
    expect(page.getByText(/Turn it into my program/)).toBeTruthy();
    expect(page.getByText('Read my evaluation')).toBeTruthy();
    expectNoCrash(page);
    fireEvent.click(page.getByText(/Turn it into my program/));
    await waitFor(() => expect(page.getByText('navigated away')).toBeTruthy());
  });

  it('an evaluation written before headlines: the card still points to it', async () => {
    const page = await openHome([], [{ ...evaluation(), structured_evaluation: null }]);
    await waitFor(() => expect(page.getByText('Your evaluation is ready')).toBeTruthy());
    expect(page.queryByText(/Top priority/)).toBeNull();
    expectNoCrash(page);
  });

  it('no evaluation yet: no card', async () => {
    const page = await openHome([], []);
    expect(page.queryByText('Read my evaluation')).toBeNull();
    expectNoCrash(page);
  });

  it('a Programming member: no card, Home tells them to build', async () => {
    const page = await openHome(['programming', 'ai_chat'], [evaluation()]);
    await waitFor(() => expect(page.getByText("Let's build it")).toBeTruthy());
    expect(page.queryByText('Read my evaluation')).toBeNull();
    expectNoCrash(page);
  });

  it('an Engine member: no card', async () => {
    const page = await openHome(['engine', 'ai_chat'], [evaluation()]);
    expect(page.queryByText('Read my evaluation')).toBeNull();
    expectNoCrash(page);
  });
});

describe('Profile: the evaluation shows itself', () => {
  const scrolledTo: Element[] = [];
  const realScroll = Element.prototype.scrollIntoView;
  beforeEach(() => { scrolledTo.length = 0; Element.prototype.scrollIntoView = function (this: Element) { scrolledTo.push(this); }; });
  afterEach(() => { Element.prototype.scrollIntoView = realScroll; });
  const openProfile = (features: string[], evaluations: Record<string, unknown>[], path = '/profile', more: { functions?: Record<string, unknown>; profile?: Record<string, unknown>; programs?: Record<string, unknown>[] } = {}) => {
    const t = tables(features, evaluations, more.profile);
    return openPage({ data: { userId: USER, tables: { ...t, ...(more.programs ? { programs: more.programs } : {}) }, functions: more.functions }, path, route: '/profile', element: (s) => <AthletePage session={s} /> });
  };

  it('finishing while the member waits: it opens, with no "View Evaluation" tap', async () => {
    const t = tables([], [], { lifts: Object.fromEntries(['back_squat', 'front_squat', 'overhead_squat', 'deadlift', 'clean', 'power_clean', 'clean_and_jerk', 'jerk', 'snatch', 'power_snatch', 'push_jerk', 'press', 'push_press', 'bench_press'].map((k) => [k, 200])), conditioning: { '1_mile_run': '7:00', '5k_run': '24:00', '1k_row': '3:30', '2k_row': '7:20', '5k_row': '19:30', '1min_bike_cals': 25, '10min_bike_cals': 150 } });
    const page = await openPage({
      data: { userId: USER, tables: t, functions: {
        // The run: the server writes the evaluation and says it is complete.
        'profile-analysis': () => { t.profile_evaluations.push(evaluation('new1')); t.athlete_profiles[0].eval_credits_remaining = 0; return { evaluation_id: 'new1' }; },
        'profile-analysis-status': { status: 'complete', analysis: 'ok', evaluation_id: 'new1' },
      } },
      path: '/profile', route: '/profile', element: (s) => <AthletePage session={s} />,
    });
    expect(page.queryByText(HEADLINE)).toBeNull();
    fireEvent.click(await waitFor(() => page.getByText(/Run my free evaluation/)));
    await waitFor(() => expect(page.getByText(HEADLINE)).toBeTruthy(), { timeout: 8000 });
    expect(events(page, 'eval_run_tapped')).toEqual([expect.objectContaining({ blank: 0 })]);
    expectNoCrash(page);
  }, 30000);

  it('finished while they were away, a free account: it opens on arrival, once', async () => {
    const page = await openProfile([], [evaluation()]);
    await waitFor(() => expect(page.getByText(HEADLINE)).toBeTruthy());
    expect(scrolledTo.some((el) => el.textContent?.includes('AI Evaluation History'))).toBe(true);
    expectNoCrash(page);
    page.unmount();
    // The same device, later: it has been seen, so the page opens as it always has.
    localStorage.setItem('eval-seen:ev1', '1');
    const again = await openProfile([], [evaluation()]);
    await waitFor(() => expect(again.getByText(/View Evaluation/)).toBeTruthy());
    expect(again.queryByText(HEADLINE)).toBeNull();
    expectNoCrash(again);
  }, 30000);

  it('a member with a program: nothing opens by itself', async () => {
    const page = await openProfile(['programming', 'ai_chat'], [evaluation()], '/profile', { programs: [{ id: 'p1', user_id: USER, source: 'generated', archived_at: null, committed: true, name: 'Program' }] });
    await waitFor(() => expect(page.getByText(/View Evaluation/)).toBeTruthy());
    await new Promise((r) => setTimeout(r, 150));
    expect(page.queryByText(HEADLINE)).toBeNull();
    expectNoCrash(page);
  }, 30000);

  it('from Home, "Read my evaluation": it opens even when it has been seen', async () => {
    localStorage.setItem('eval-seen:ev1', '1');
    const page = await openProfile([], [evaluation()], '/profile?evaluation=1');
    await waitFor(() => expect(page.getByText(HEADLINE)).toBeTruthy());
    expectNoCrash(page);
  }, 30000);

  it('from Home, "Turn it into my program": it opens at the offer, not at checkout', async () => {
    localStorage.setItem('eval-seen:ev1', '1');
    const page = await openProfile([], [evaluation()], '/profile?offer=1');
    await waitFor(() => expect(page.getByText('Turn This Evaluation Into Your Program')).toBeTruthy());
    await waitFor(() => expect(scrolledTo.some((el) => el.hasAttribute('data-eval-offer'))).toBe(true));
    expect(page.queryByText('navigated away')).toBeNull();
    expectNoCrash(page);
  }, 30000);

  it('a free account: one line under the headline jumps to the offer, which stays at the end', async () => {
    const page = await openProfile([], [evaluation()], '/profile?evaluation=1');
    const link = await waitFor(() => page.getByText('Turn this evaluation into your program'));
    const text = page.container.textContent ?? '';
    expect(text.indexOf(HEADLINE)).toBeLessThan(text.indexOf('Turn this evaluation into your program'));
    expect(text.indexOf('Turn this evaluation into your program')).toBeLessThan(text.indexOf('Two aerobic sessions a week.'));
    expect(text.indexOf('Two aerobic sessions a week.')).toBeLessThan(text.indexOf('Turn This Evaluation Into Your Program'));
    scrolledTo.length = 0;
    fireEvent.click(link);
    expect(scrolledTo.some((el) => el.hasAttribute('data-eval-offer'))).toBe(true);
    expect(page.queryByText('navigated away')).toBeNull();
    expectNoCrash(page);
  }, 30000);

  it('a Programming member: no offer and no line to it', async () => {
    const page = await openProfile(['programming', 'ai_chat'], [evaluation()], '/profile?evaluation=1');
    await waitFor(() => expect(page.getByText(HEADLINE)).toBeTruthy());
    expect(page.queryByText('Turn this evaluation into your program')).toBeNull();
    expect(page.queryByText('Turn This Evaluation Into Your Program')).toBeNull();
    expectNoCrash(page);
  }, 30000);
});

describe('Profile: the evaluation card and Step 3, said once', () => {
  const open = (features: string[]) => openPage({
    data: { userId: USER, tables: tables(features, []) }, path: '/profile', route: '/profile', element: (s) => <AthletePage session={s} />,
  });

  it('a free account: "Your profile is ready", one line, and "free" on the button', async () => {
    const page = await open([]);
    await waitFor(() => expect(page.getByText('Your profile is ready')).toBeTruthy());
    expect(page.getByText('A personalized breakdown of your strengths, weaknesses, and priorities.')).toBeTruthy();
    expect(page.getByText('Run my free evaluation →')).toBeTruthy();
    expect(page.queryByText(/Ready to run/)).toBeNull();
    expect(page.queryByText(/Takes 20–30 seconds\. You'll get/)).toBeNull();
    // Step 3 is named for what it is, and says what it gives.
    expect(page.getByText('AI Programming', { selector: 'h2' })).toBeTruthy();
    expect(page.getByText('Your training program, built from your evaluation.')).toBeTruthy();
    expect(page.queryByText('Make it Personal')).toBeNull();
    fireEvent.click(page.getByText('AI Programming', { selector: 'h2' }));
    await waitFor(() => expect(page.getByText('Requires AI Programming or All Access subscription')).toBeTruthy());
    expectNoCrash(page);
  });

  it('a Programming member: the button does not say free, and Step 3 says what it asks for', async () => {
    const page = await open(['programming', 'ai_chat']);
    await waitFor(() => expect(page.getByText('Run my evaluation →')).toBeTruthy());
    expect(page.getByText('AI Programming', { selector: 'h2' })).toBeTruthy();
    expect(page.queryByText('Your training program, built from your evaluation.')).toBeNull();
    expectNoCrash(page);
  });

  it('blank numbers: the tap is recorded with the count, and so is each answer', async () => {
    const page = await open([]);
    fireEvent.click(await waitFor(() => page.getByText('Run my free evaluation →')));
    await waitFor(() => expect(page.getByText('Anything else you want to tell us?')).toBeTruthy());
    expect(events(page, 'eval_run_tapped')).toEqual([expect.objectContaining({ blank: 20 })]);
    fireEvent.click(page.getByText(/Add them first/));
    await waitFor(() => expect(events(page, 'eval_blank_answer')).toEqual([expect.objectContaining({ answer: 'add' })]));
    fireEvent.click(page.getByText('Run my free evaluation →'));
    fireEvent.click(await waitFor(() => page.getByText('No — run it')));
    await waitFor(() => expect(events(page, 'eval_blank_answer').map((e) => e.answer)).toEqual(['add', 'run']));
    expectNoCrash(page);
  }, 30000);
});
