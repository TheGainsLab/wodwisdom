/**
 * The Movements tab shows the server's figures (stage 6d-3): the percentile,
 * the dot colour and the order all come from competition-movements.
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import { openPage, expectNoCrash, USER } from './harness';
import MovementsPanel from '../../src/components/competitionHistory/MovementsPanel';

const row = (name: string, workouts: number, worldwide_percentile: number | null, band: string | null, logged = false) =>
  ({ name, workouts, worldwide_percentile, band, logged });
const ANSWER = {
  movements: {
    movement_count: 2,
    min_workouts_for_read: 2,
    levels: [{
      stage: 'open',
      weakest_first: [row('thruster', 3, 41, 'red'), row('row', 5, null, null, true)],
      by_frequency: [row('row', 5, null, null, true), row('thruster', 3, 41, 'red')],
    }],
  },
};

const open = async (answer: unknown) => {
  const picked: string[] = [];
  const view = await openPage({
    data: { userId: USER, tables: {}, functions: { 'competition-movements': () => answer } },
    path: '/', route: '/',
    element: () => <MovementsPanel onPick={(m) => picked.push(m)} />,
  });
  return { view, picked };
};
const names = (c: HTMLElement) => Array.from(c.querySelectorAll('button')).map((b) => b.textContent ?? '').filter((t) => t.includes('('));

describe('Movements tab: the server works it out', () => {
  it('shows the server\'s percentile, wording and order, and switches order without working anything out', async () => {
    const { view, picked } = await open(ANSWER);
    await waitFor(() => expect(view.container.textContent).toContain('average worldwide percentile'));
    expect(view.container.textContent).not.toContain('cohort');
    fireEvent.click(view.getByText('Open'));
    const text = () => names(view.container).filter((t) => !t.startsWith('Open')).join('|');
    expect(text()).toBe('Thruster(3) 41st percentile|Row(5) —logged');
    fireEvent.click(view.getByText('By frequency'));
    expect(text()).toBe('Row(5) —logged|Thruster(3) 41st percentile');
    fireEvent.click(view.getByText('Thruster'));
    expect(picked).toEqual(['thruster']);
    expectNoCrash(view);
  });

  it('a failed read shows the server\'s words and no figures', async () => {
    const { view } = await open({ error: 'Your movement figures could not be loaded just now. Try again.' });
    await waitFor(() => expect(view.container.textContent).toContain('could not be loaded'));
    expect(view.container.textContent).not.toContain('percentile');
    expectNoCrash(view);
  });

  it('nothing on file: says so', async () => {
    const { view } = await open({ movements: { movement_count: 0, min_workouts_for_read: 2, levels: [] } });
    await waitFor(() => expect(view.container.textContent).toContain('No movement data yet.'));
    expectNoCrash(view);
  });
});
