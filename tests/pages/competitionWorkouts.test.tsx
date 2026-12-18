/**
 * The Workouts tab shows the server's figures (stage 6d-2): the season lines,
 * the movement counts, the totals and the library all come from
 * competition-workouts. Filters only hide rows; the page counts what is left.
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { useState } from 'react';
import { fireEvent, waitFor } from '@testing-library/react';
import { openPage, expectNoCrash, USER } from './harness';
import CompetitionExplorer, { type Filter, type MemberWorkouts, type Scope } from '../../src/components/competitionHistory/CompetitionExplorer';
import { normalizeCompetitionHistory, type AllResultsEntry, type CatalogWorkoutSummary } from '../../src/lib/competitionHistory';

const entry = (id: string, year: number, bucket: string, movement: string, over: Partial<AllResultsEntry> = {}): AllResultsEntry => ({
  competition_workout_id: id, year, stage: 'open', ordinal: null, workout_name: `W-${id}`, division: 1, scaled_tier: 'rx',
  workout: {
    classification: '', description: '', scoring_unit: 'reps', scoring_direction: 'higher_is_better', is_dual_scoring: false,
    time_cap_seconds: null, rep_target: null, time_domain: { bucket, seconds: null },
    movements: [{ name: movement, family: movement } as AllResultsEntry['workout']['movements'][number]],
  },
  result: { valid: true, raw_score: 100, raw_score_text: null, scoring_unit: 'reps', workout_rank: 5, cohort_percentile: 10, worldwide_percentile: 80, cohort_n: 50, worldwide_n: 900 },
  source: 'competed', counted: true, ...over,
});
const lib = (id: string, season: number, bucket: string): CatalogWorkoutSummary => ({
  competition_workout_id: id, season, stage: 'open', ordinal: null, workout_name: `W-${id}`, scaled_tier: 'rx',
  movements: ['row'], time_domain: { bucket, seconds: null }, scoring: null, field_size: null,
});

const ANSWER: MemberWorkouts = {
  entries: [
    entry('a', 2024, 'short', 'row'),
    entry('b', 2024, 'medium', 'thruster'),
    entry('c', 2019, 'short', 'row'),
    // A second, uncounted result for workout c.
    entry('c', 2019, 'short', 'row', { source: 'logged', counted: false }),
  ],
  total: 3,
  logged: 1,
  // Deliberately not what the page would work out from the entries above.
  seasons: [{ year: 2024, summary: 'Open 2 · 77' }, { year: 2019, summary: 'Open 1 · 12' }],
  movements: [{ name: 'row', family: 'row', workouts: 41 }, { name: 'thruster', family: 'thruster', workouts: 9 }],
  library: {
    workouts: [lib('a', 2024, 'short'), lib('b', 2024, 'medium'), lib('z', 2024, 'mid'), lib('c', 2019, 'short')],
    total: 4, done: 3, done_line: '3 of 4 workouts done · 75%',
    seasons: [{ year: 2024, summary: 'Open 2/3 · 77' }, { year: 2019, summary: 'Open 1/1 · 12' }],
  },
};

function Host({ workouts, error, start }: { workouts: MemberWorkouts | null; error: string | null; start: Scope }) {
  const [scope, setScope] = useState<Scope>(start);
  const [filter, setFilter] = useState<Filter>({});
  return (
    <CompetitionExplorer
      history={normalizeCompetitionHistory(workouts?.entries)}
      workouts={workouts} workoutsError={error} canLog
      scope={scope} setScope={setScope} filter={filter} setFilter={setFilter}
    />
  );
}
let catalogCalls = 0;
const open = (workouts: MemberWorkouts | null, error: string | null = null, start: Scope = 'mine') => openPage({
  data: { userId: USER, tables: {}, functions: { 'competition-catalog': () => { catalogCalls++; return { workouts: [] }; } } }, path: '/', route: '/',
  element: () => <Host workouts={workouts} error={error} start={start} />,
});
const button = (view: { container: HTMLElement }, label: string) =>
  Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent === label)!;

describe('Workouts tab: the server works it out', () => {
  it('shows the server\'s total, season lines and movement counts as sent', async () => {
    const view = await open(ANSWER);
    await waitFor(() => expect(view.container.textContent).toContain('3 workouts'));
    const text = view.container.textContent ?? '';
    expect(text).toContain('2024 · Open 2 · 77');
    expect(text).toContain('2019 · Open 1 · 12');
    expect(Array.from(view.container.querySelectorAll('option')).map((o) => o.textContent)).toEqual(
      expect.arrayContaining(['Row (41)', 'Thruster (9)']),
    );
    expectNoCrash(view);
  });

  it('a filter hides rows and the page counts the workouts left showing', async () => {
    const view = await open(ANSWER);
    await waitFor(() => expect(view.container.textContent).toContain('3 workouts'));
    fireEvent.click(button(view, 'Short'));
    // Workout c has two results showing and counts once.
    await waitFor(() => expect(view.container.textContent).toContain('showing 2 of 3'));
    expect(view.container.querySelectorAll('button[title^="W-c"]').length).toBe(2);
    expect(view.container.querySelector('button[title^="W-b"]')).toBeNull();
    fireEvent.click(button(view, 'Medium'));
    await waitFor(() => expect(view.container.textContent).toContain('showing 1 of 3'));
  });

  it('the library shows the server\'s done line and season lines, and matches time length as sent', async () => {
    const view = await open(ANSWER, null, 'all');
    await waitFor(() => expect(view.container.textContent).toContain('3 of 4 workouts done · 75%'));
    expect(view.container.textContent).toContain('2024 · Open 2/3 · 77');
    fireEvent.click(button(view, 'Medium'));
    // The row labelled "mid" is not folded into Medium by the page.
    await waitFor(() => expect(view.container.querySelector('button[title^="W-b"]')).not.toBeNull());
    expect(view.container.querySelector('button[title^="W-z"]')).toBeNull();
    expect(catalogCalls).toBe(0);
  });

  it('shows the server\'s words and no figures when the answer could not be read', async () => {
    const view = await open(null, 'Your competition workouts could not be loaded just now. Try again.');
    await waitFor(() => expect(view.container.textContent).toContain('could not be loaded'));
    expect(view.container.textContent).not.toContain('No competition workouts found');
    expect(view.container.textContent).not.toMatch(/\d+ workouts/);
  });

  it('says so when only the library could not be read', async () => {
    const view = await open({ ...ANSWER, library: null }, null, 'all');
    await waitFor(() => expect(view.container.textContent).toContain('Could not load the workout catalog.'));
  });
});
