/**
 * The Summary tab shows the server's figures (stage 6d-1): the grid, the
 * skill cost and the best results all come from competition-summary.
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { waitFor } from '@testing-library/react';
import { openPage, expectNoCrash, USER } from './harness';
import SummaryPanel from '../../src/components/competitionHistory/SummaryPanel';
import type { NormalizedCompetitionHistory } from '../../src/lib/competitionHistory';

const cells = (...v: Array<[number | null, number]>) => v.map(([percentile, workouts]) => ({ percentile, workouts }));
const ANSWER = {
  summary: {
    total_workouts: 7,
    grid_workouts: 6,
    columns: ['Short', 'Medium', 'Long', 'All'],
    grid: [
      { key: 'all', label: 'All', cells: cells([71, 3], [null, 0], [38, 3], [55, 6]) },
      { key: 'barbell', label: 'Barbell', cells: cells([64, 1], [null, 0], [38, 3], [45, 4]) },
      { key: 'no_barbell', label: 'No barbell', cells: cells([75, 2], [null, 0], [null, 0], [75, 2]) },
    ],
    weakest_column: 2,
    skills: [{ skill: 'Muscle-ups', percentile: 33, workouts: 2, difference: -22, cost: 'costly', results: [{ label: '2024 Open 24.3', percentile: 30 }] }],
    best: [{ competition_workout_id: 'w1', label: '2023 Open 23.1', score: '10:05', finish: '1203rd of 41,250', logged: false }],
  },
};
const EMPTY_HISTORY = { seasons: [], byId: {}, total: 0 } as unknown as NormalizedCompetitionHistory;
const open = (answer: unknown, name?: string) => openPage({
  data: { userId: USER, tables: {}, functions: { 'competition-summary': () => answer } },
  path: '/', route: '/',
  element: () => <SummaryPanel name={name} seasonsCompeted={4} history={EMPTY_HISTORY} />,
});

describe('Summary tab: the server works it out', () => {
  it('shows the server\'s counts, grid, skill cost and best results as sent', async () => {
    const view = await open(ANSWER, 'A Member');
    await waitFor(() => expect(view.container.textContent).toContain('Average worldwide percentile · 6 workouts'));
    const text = view.container.textContent ?? '';
    expect(text).toContain('4 seasons · 7 competition workouts');
    expect(text).not.toMatch(/cohort/i);
    const row = (label: string) => Array.from(view.container.querySelectorAll('tbody tr')).find((r) => r.firstElementChild?.textContent === label)!;
    expect(Array.from(row('All').querySelectorAll('td')).slice(1).map((td) => td.textContent)).toEqual(['713 ev', '—', '383 ev', '556 ev']);
    expect(text).toContain('Muscle-ups');
    expect(text).toContain('−22');
    expect(text).toContain('2023 Open 23.1');
    expect(text).toContain('10:05 · 1203rd of 41,250');
    expectNoCrash(view);
  });

  it('a member with only logged results sees the count of logged workouts', async () => {
    const view = await open({ summary: { ...ANSWER.summary, total_workouts: 2 } });
    await waitFor(() => expect(view.container.textContent).toContain('2 logged workouts'));
  });

  it('shows no figures when the server could not read them', async () => {
    const view = await open({ error: 'Your competition summary could not be loaded just now. Try again.' });
    await waitFor(() => expect(view.container.textContent).toContain('could not be loaded'));
    expect(view.container.querySelector('table')).toBeNull();
  });
});
