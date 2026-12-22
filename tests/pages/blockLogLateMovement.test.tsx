/**
 * A movement that joins a block while its Log is open.
 *
 * 2026-12-13 and 2026-12-15: the day page crashed for a member typing a set
 * ("undefined is not an object (evaluating 'W[M].map')"). The logger takes
 * its set rows once, when it opens; a movement the block gained after that
 * had none, and typing into its set mapped over nothing. The rewrite of
 * 2026-12-16 stopped the crash by showing no sets for such a movement, which
 * left Modify empty for it. It now shows the server's rows for it.
 */
import { describe, it, expect } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import BlockLog, { type DayLogController, type SaveBlockPayload } from '../../src/components/blockLog';

type Block = Parameters<typeof BlockLog>[0]['block'];
const movement = (id: string, name: string) => ({ id, block_id: 'b1', movement: name, sort_order: 0, sets: 2, reps: 5, rep_scheme: null, weight: null, weight_unit: null, time_seconds: null, distance: null, distance_unit: null });
const formMovement = (id: string) => ({ id, unit_label: 'reps', weight_unit: 'lbs', rows: [{ weight: '', value: '5', skipped: false }, { weight: '', value: '5', skipped: false }], faults: [] });
const blockOf = (ids: [string, string][]) => ({ id: 'b1', block_type: 'accessory', block_label: 'Accessory', sort_order: 3, movements: ids.map(([id, n]) => movement(id, n)) }) as unknown as Block;

function controllerOf(ids: string[], sent: SaveBlockPayload[]): DayLogController {
  return {
    userUnits: 'lbs', isSaved: () => false, isLogged: () => false, roundsAndReps: () => false, saving: null,
    saveBlock: (b) => { sent.push(b); return Promise.resolve(true as const); },
    reopen: () => {}, savedSnapshot: () => null, ticks: () => [],
    form: () => ({ type: 'rows', show_weight: true, tasks: ids.map((id) => ({ movements: [formMovement(id)], claim: null, rpe: null })) }) as never,
  };
}

describe('Block log: a movement added while the Log is open', () => {
  it('Modify shows its sets, typing into one does not crash, and the save carries what was typed', () => {
    const sent: SaveBlockPayload[] = [];
    const view = render(<BlockLog block={blockOf([['m1', 'Dumbbell Row']])} controller={controllerOf(['m1'], sent)} open onOpenChange={() => {}} />);
    expect(view.getAllByText('Modify').length).toBe(1);

    // The coach adds a movement: the block and the server's form both gain it.
    view.rerender(<BlockLog block={blockOf([['m1', 'Dumbbell Row'], ['m2', 'Face Pull']])} controller={controllerOf(['m1', 'm2'], sent)} open onOpenChange={() => {}} />);
    const modify = view.getAllByText('Modify');
    expect(modify.length).toBe(2);
    fireEvent.click(modify[1]);

    const sets = view.container.querySelectorAll('input[placeholder="reps"]');
    expect(sets.length, 'the new movement shows no sets to change').toBe(2);
    fireEvent.change(sets[0], { target: { value: '8' } });
    expect((view.container.querySelectorAll('input[placeholder="reps"]')[0] as HTMLInputElement).value).toBe('8');

    fireEvent.click(view.getByText('Save block'));
    expect(sent.length).toBe(1);
    const saved = sent[0].movements.find((m) => m.movement_id === 'm2');
    expect(saved?.claim).toBe('mod');
    expect(saved?.rows?.map((r) => r.value)).toEqual(['8', '5']);
  });
});
