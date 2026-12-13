/**
 * Tests for the member's next program day (src/lib/nextProgramDay).
 * Run: npm run test:calculators
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayName, nextProgramDay, trainedDayIds } from '../src/lib/nextProgramDay';

const day = (id: string, week_num: number, day_num: number, status = 'written', month_number = 1) => ({ id, month_number, week_num, day_num, status });
const DAYS = [day('w2d1', 2, 1), day('w1d2', 1, 2), day('w1d1', 1, 1), day('w3d1', 3, 1, 'outline')];

test('the next day is the first written day, in program order, with nothing logged', () => {
  assert.equal(nextProgramDay(DAYS, new Set())?.id, 'w1d1');
  assert.equal(nextProgramDay(DAYS, new Set(['w1d1']))?.id, 'w1d2');
  assert.equal(nextProgramDay(DAYS, new Set(['w1d1', 'w1d2']))?.id, 'w2d1');
});

test('a skipped day is still next, and a week not written yet never is', () => {
  assert.equal(nextProgramDay(DAYS, new Set(['w1d2', 'w2d1']))?.id, 'w1d1');
  assert.equal(nextProgramDay(DAYS, new Set(['w1d1', 'w1d2', 'w2d1'])), null);
});

test('month two comes after month one', () => {
  const days = [day('m2', 1, 1, 'written', 2), day('m1', 4, 4, 'written', 1)];
  assert.equal(nextProgramDay(days, new Set())?.id, 'm1');
});

test('a day is trained when work is logged on it, finished or not (the day-trained rule)', () => {
  const logs = [
    { id: 'l1', source_id: 'w1d1', status: 'completed' }, // sets logged
    { id: 'l2', source_id: 'w1d2', status: 'in_progress' }, // a metcon result, not finished
    { id: 'l3', source_id: 'w2d1', status: 'completed' }, // marked finished, nothing logged
    { id: 'l4', source_id: null, status: 'completed' },
  ];
  const blocks = [
    { log_id: 'l1', block_type: 'strength', score: null, sets_logged: 3 },
    { log_id: 'l2', block_type: 'metcon', score: '7:45', sets_logged: 0 },
    { log_id: 'l3', block_type: 'strength', score: null, sets_logged: 0 },
    { log_id: 'l3', block_type: 'metcon', score: ' ', sets_logged: 0 },
  ];
  const trained = trainedDayIds(logs, blocks, { proseCounts: false });
  assert.deepEqual([...trained].sort(), ['w1d1', 'w1d2']);
  // The day finished with nothing logged is next (founder, 2026-12-13).
  assert.equal(nextProgramDay(DAYS, trained)?.id, 'w2d1');
});

test('a finished prose log (no saved blocks) counts only on an older program', () => {
  const logs = [{ id: 'l1', source_id: 'w1d1', status: 'completed' }, { id: 'l2', source_id: 'w1d2', status: 'in_progress' }];
  assert.deepEqual([...trainedDayIds(logs, [], { proseCounts: true })], ['w1d1']);
  assert.deepEqual([...trainedDayIds(logs, [], { proseCounts: false })], []);
});

test('the day is named with its month only when the program has more than one', () => {
  assert.equal(dayName(day('x', 2, 1), 1), 'Week 2 · Day 1');
  assert.equal(dayName(day('x', 2, 1, 'written', 3), 3), 'Month 3 · Week 2 · Day 1');
});
