/**
 * Power on the competition screens comes from the server (stage 6d-4): the
 * Power tab, the workout detail and the share card show the server's figures
 * and work nothing out.
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import { openPage, expectNoCrash, USER } from './harness';
import PowerPanel from '../../src/components/competitionHistory/PowerPanel';
import { CompetitionPowerProvider } from '../../src/components/competitionHistory/CompetitionPower';
import { normalizeCompetitionHistory, type AllResultsEntry } from '../../src/lib/competitionHistory';
import { buildShareCardData } from '../../src/lib/shareCard';

const entry = (id: string, year: number): AllResultsEntry => ({
  competition_workout_id: id, year, stage: 'open', ordinal: 1, workout_name: id, division: 1, scaled_tier: 'rx',
  workout: {
    classification: '', description: '', scoring_unit: 'time', scoring_direction: 'lower_is_better', is_dual_scoring: false,
    time_cap_seconds: null, rep_target: null, time_domain: { bucket: 'short', seconds: 300 }, movements: [],
  },
  // Figures the browser used to rescale from: deliberately unlike the server's.
  result: {
    valid: true, raw_score: 300, raw_score_text: null, scoring_unit: 'time', workout_rank: 1000,
    cohort_percentile: 70, worldwide_percentile: 80, cohort_n: 900, worldwide_n: 5000,
    joules: 1, joules_bodyweight_component: 1, avg_power_watts: 1, avg_w_per_kg: 1,
  },
});
const HISTORY = normalizeCompetitionHistory([entry('A', 2024), entry('B', 2019)]);
const row = (id: string, year: number, time_length = 'short') =>
  ({ key: `competed:${id}`, competition_workout_id: id, year, stage: 'open', workout_name: id, logged: false, time_length });
const read = (watts: number, w: number, top: number | null, words: string) => ({
  power: { watts, w_per_kg: w, watts_text: watts.toLocaleString('en-US'), w_per_kg_text: w.toFixed(1), basis: 'your_bodyweight', basis_words: words },
  top1_age_division_w_per_kg: top, at_or_above_top1: false, athletes_beaten: 4321, share_top_percent: 20,
});
const view = (keys: string[], avg: number | null) => ({ workouts: keys.length, average_w_per_kg: avg, ranked: keys, oldest_first: [...keys].reverse() });
const ANSWER = {
  power: {
    total_workouts: 3, with_power: 2, bodyweight_on_file: false,
    rows: { 'competed:A': row('A', 2024), 'competed:B': row('B', 2019) },
    results: { 'competed:A': read(1234, 4.2, 6.1, 'at standard body mass (84 kg)'), 'competed:B': read(777, 3.1, null, 'at standard body mass (84 kg)') },
    views: { any: view(['competed:A', 'competed:B'], 3.65), short: view(['competed:A'], 4.2), medium: view([], null), long: view([], null) },
  },
};

const open = (answer: unknown) => openPage({
  data: { userId: USER, tables: {}, functions: { 'competition-power': () => answer } },
  path: '/', route: '/',
  element: () => <CompetitionPowerProvider><PowerPanel history={HISTORY} /></CompetitionPowerProvider>,
});

describe('Power tab: the server works it out', () => {
  it('shows the server\'s figures, wording, counts and average; the filter switches to the server\'s view', async () => {
    const view = await open(ANSWER);
    await waitFor(() => expect(view.container.textContent).toContain('2 of 3 workouts have a power read'));
    const text = () => view.container.textContent ?? '';
    expect(text()).toContain('1,234 W · short time domain · at standard body mass (84 kg)');
    expect(text()).toContain('Top 1% in your age division · 6.1');
    expect(text()).toContain('3.65 W/kg');
    expect(text()).toContain('Add your bodyweight');
    expect(text()).not.toContain('est.');
    expect(text().indexOf('1,234 W')).toBeLessThan(text().indexOf('777 W'));
    fireEvent.click(view.getAllByText('Short')[0]);
    expect(text()).toContain('4.20 W/kg');
    expect(text()).not.toContain('777 W');
    fireEvent.click(view.getAllByText('Medium')[0]);
    expect(text()).toContain('No workouts of this time length.');
    expectNoCrash(view);
  });

  it('the workout detail shows the server\'s power and athletes beaten, worldwide first', async () => {
    const view = await open(ANSWER);
    await waitFor(() => expect(view.container.textContent).toContain('1,234 W'));
    fireEvent.click(view.getAllByText('2024 Open A').slice(-1)[0]);
    const text = view.container.textContent ?? '';
    expect(text).toContain('Power (at standard body mass (84 kg))');
    expect(text).toContain('rank 1,000 of 5,000 · ahead of 4,321');
    expect(text.indexOf('Worldwide')).toBeLessThan(text.indexOf('In your age division'));
    expect(text).not.toContain('beat ~');
    expectNoCrash(view);
  });

  it('a failed read shows the server\'s words and no figures', async () => {
    const view = await open({ error: 'Your power figures could not be loaded just now. Try again.' });
    await waitFor(() => expect(view.container.textContent).toContain('could not be loaded'));
    expect(view.container.textContent).not.toContain('W/kg');
    expectNoCrash(view);
  });

  it('the share card carries the server\'s power and Top X%', () => {
    const e = HISTORY.byId.A;
    const card = buildShareCardData(e, ANSWER.power.results['competed:A'], 'Sam');
    expect([card.power, card.placementTopX]).toEqual([{ wattsText: '1,234', wPerKgText: '4.2' }, 20]);
    expect(buildShareCardData(e, null, 'Sam').power).toBeNull();
  });
});
