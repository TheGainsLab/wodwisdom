import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loggedOneLine, loggedLines, loggedHead, benchmarkLine } from '../src/lib/loggedBlockSummary';
import type { SavedBlockSnapshot, SavedEntrySnapshot } from '../src/components/blockLog';

const entry = (o: Partial<SavedEntrySnapshot>): SavedEntrySnapshot => ({
  movement: 'Back Squat', set_number: null, reps: null, hold_seconds: null, distance: null, weight: null,
  rpe: null, calories: null, faults_observed: null, completed: true, skip_reason: null, ...o,
});
const snap = (o: Partial<SavedBlockSnapshot>): SavedBlockSnapshot => ({ rx: false, rpe: null, notes: null, score: null, capped: false, entries: [], ...o });
const sets = (weights: number[], reps = 5) => weights.map((w, i) => entry({ set_number: i + 1, reps, weight: w }));

test('strength, every set the same: sets×reps at the weight', () => {
  const s = snap({ rpe: 7, entries: sets([225, 225, 225, 225, 225]) });
  assert.equal(loggedOneLine(s, 'lbs'), '5×5 at 225 lbs · RPE 7');
  assert.deepEqual(loggedLines(s, 'lbs'), ['Back Squat: 5×5 at 225 lbs']);
});

test('strength, weights climbing: the top set on the row, each set when opened', () => {
  const s = snap({ rpe: 8, entries: sets([205, 225, 245]) });
  assert.equal(loggedOneLine(s, 'lbs'), '3 sets, top 245 lbs · RPE 8');
  assert.deepEqual(loggedLines(s, 'lbs'), [
    'Back Squat · set 1: 5 reps at 205 lbs', 'Back Squat · set 2: 5 reps at 225 lbs', 'Back Squat · set 3: 5 reps at 245 lbs',
  ]);
});

test('a set RPE is not repeated beside the block RPE on the row', () => {
  const s = snap({ rpe: 7, entries: sets([100, 100]).map((e) => ({ ...e, rpe: 7 })) });
  assert.equal(loggedOneLine(s, 'kg'), '2×5 at 100 kg · RPE 7');
  assert.deepEqual(loggedLines(s, 'kg'), ['Back Squat: 2×5 at 100 kg · RPE 7']);
});

test('one set, holds, and several movements', () => {
  assert.equal(loggedOneLine(snap({ entries: [entry({ set_number: 1, reps: 3, weight: 315 })] }), 'lbs'), '3 reps at 315 lbs');
  const holds = snap({ entries: [1, 2, 3].map((n) => entry({ movement: 'L-Sit', set_number: n, hold_seconds: 20 })) });
  assert.equal(loggedOneLine(holds, 'lbs'), '3 sets of 20s');
  const many = snap({ rpe: 6, entries: [entry({ movement: 'Pull-up', reps: 8 }), entry({ movement: 'Dip', reps: 10 }), entry({ movement: 'Plank', hold_seconds: 60 })] });
  assert.equal(loggedOneLine(many, 'lbs'), '3 movements · RPE 6');
  assert.deepEqual(loggedLines(many, 'lbs'), ['Pull-up: 8 reps', 'Dip: 10 reps', 'Plank: 60s']);
});

test('a metcon: the score leads, with Rx and RPE', () => {
  const s = snap({ score: '7:42', rx: true, rpe: 8, entries: [entry({ movement: 'Burpee', reps: 45 })] });
  assert.equal(loggedOneLine(s, 'lbs'), '7:42 · Rx · RPE 8');
  assert.equal(loggedHead(s), 'Score: 7:42 · Rx · RPE 8');
  assert.equal(loggedOneLine(snap({ score: '84', capped: true, rpe: 9 }), 'lbs'), '84 (capped) · RPE 9');
  assert.equal(loggedOneLine(snap({ capped: true }), 'lbs'), 'Hit the cap');
});

test('a movement marked not done says so, and is not counted as a set', () => {
  const s = snap({ entries: [entry({ movement: 'Rope Climb', completed: false, skip_reason: 'no rope' }), ...sets([100, 100])] });
  assert.deepEqual(loggedLines(s, 'kg'), ['Rope Climb: not done (no rope)', 'Back Squat: 2×5 at 100 kg']);
  assert.equal(loggedOneLine(s, 'kg'), '2×5 at 100 kg');
});

test('a distance carries the unit it was saved with', () => {
  const carry = snap({ entries: [1, 2, 3].map((n) => entry({ movement: 'Farmer Carry', set_number: n, distance: 100, distance_unit: 'ft' })) });
  assert.deepEqual(loggedLines(carry, 'lbs'), ['Farmer Carry: 3 sets of 100 ft']);
  assert.equal(loggedOneLine(carry, 'lbs'), '3 sets of 100 ft');
  assert.deepEqual(loggedLines(snap({ entries: [entry({ movement: 'Run', distance: 400, distance_unit: 'm' })] }), 'lbs'), ['Run: 400 m']);
  // An old entry saved without a unit still shows its number.
  assert.deepEqual(loggedLines(snap({ entries: [entry({ movement: 'Run', distance: 400 })] }), 'lbs'), ['Run: 400']);
});

test('benchmarks: what there is, with the right ordinal', () => {
  assert.equal(benchmarkLine(snap({ percentile: 50, median_benchmark: '8:30', excellent_benchmark: '6:15' })), '50th percentile · median 8:30 · excellent 6:15');
  assert.equal(benchmarkLine(snap({ percentile: 61 })), '61st percentile');
  assert.equal(benchmarkLine(snap({ percentile: 12 })), '12th percentile');
  assert.equal(benchmarkLine(snap({ percentile: 83 })), '83rd percentile');
  assert.equal(benchmarkLine(snap({ median_benchmark: '5+10' })), 'median 5+10');
  assert.equal(benchmarkLine(snap({})), null);
});

test('nothing logged in detail: nothing claimed', () => {
  assert.equal(loggedOneLine(snap({}), 'lbs'), '');
  assert.deepEqual(loggedLines(snap({}), 'lbs'), []);
});
