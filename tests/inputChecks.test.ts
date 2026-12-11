/**
 * Tests for the checks on what a member types: a profile time
 * (src/utils/profileValidation), a metcon result (src/lib/metconLogKind) and
 * an Engine session's output (src/lib/engineOutputCheck).
 * Run: npm run test:calculators
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isValidTimeStr, tidyTimeStr } from '../src/utils/profileValidation';
import { metconResultProblem, tidyMetconResult } from '../src/lib/metconLogKind';
import { outputProblem, offTargetNote, offBaselineNote, baselineNote } from '../src/lib/engineOutputCheck';

test('a time typed without its colon is read as minutes and seconds', () => {
  assert.equal(tidyTimeStr('710'), '7:10');
  assert.equal(tidyTimeStr('1230'), '12:30');
  assert.equal(tidyTimeStr(' 645 '), '6:45');
  assert.equal(tidyTimeStr('0959'), '9:59');
});

test('digits that are not a time are left as typed, and stay refused', () => {
  for (const v of ['45', '7', '775', '12345', '6:45', '7:1']) assert.equal(tidyTimeStr(v), v);
  for (const v of ['45', '775', '12345']) assert.equal(isValidTimeStr(tidyTimeStr(v)), false);
  assert.equal(isValidTimeStr(tidyTimeStr('710')), true);
});

test('an empty metcon result can be saved, and the open kind takes anything', () => {
  for (const k of ['time', 'rounds_reps', 'open'] as const) assert.equal(metconResultProblem(k, '  '), null);
  assert.equal(metconResultProblem('open', '15 reps a round, felt ok'), null);
});

test('a time result must be a time', () => {
  for (const v of ['12:34', '4:05', '1:02:45', ' 9:59 ']) assert.equal(metconResultProblem('time', v), null);
  for (const v of ['abc', '1234', '12:75', '12.34', '5+12']) assert.match(metconResultProblem('time', v) ?? '', /minutes:seconds/);
});

test('an AMRAP result must be rounds+reps; a bare number is refused', () => {
  for (const v of ['5+12', '5 + 12', '10+0']) assert.equal(metconResultProblem('rounds_reps', v), null);
  for (const v of ['abc', '5', '112', '5+', '5:12', '5+abc']) assert.match(metconResultProblem('rounds_reps', v) ?? '', /rounds\+reps/);
  assert.equal(tidyMetconResult('rounds_reps', ' 5 + 12 '), '5+12');
  assert.equal(tidyMetconResult('time', ' 12:34 '), '12:34');
});

test('an Engine output must be a number above zero', () => {
  for (const v of ['2550', '0.5', ' 97 ']) assert.equal(outputProblem(v, 'Meters'), null);
  for (const v of ['', '  ', '0', '-5', 'abc']) assert.equal(outputProblem(v, 'Meters'), 'Enter your meters for this session.');
});

test('a training day far from its target is questioned; a normal one is not', () => {
  assert.equal(offTargetNote(236.6, 242.3), null);
  assert.equal(offTargetNote(194, 242.3), null); // a bad day at 80%
  assert.match(offTargetNote(6.1, 242.3) ?? '', /^That is 3% of your target/);
  assert.match(offTargetNote(2423, 242.3) ?? '', /^That is 1000% of your target/);
  assert.equal(offTargetNote(121.15, 242.3), null); // exactly half
  assert.equal(offTargetNote(100, null), null); // no target to compare with
});

test('a time trial is spelled out before it becomes the baseline', () => {
  assert.equal(
    baselineNote('255', 'Meters', '10:00', '25.5 meters/min · 19:36/500m'),
    '255 meters in 10:00: 25.5 meters/min · 19:36/500m. Every later target is set from this. Save it as your baseline?',
  );
});

test('a max-effort day, which has no target, is held against the time-trial pace', () => {
  assert.equal(offBaselineNote(320, 255), null); // short bursts above time-trial pace
  assert.equal(offBaselineNote(700, 255), null);
  assert.match(offBaselineNote(8.3, 255) ?? '', /^That is 3% of your time-trial pace/);
  assert.match(offBaselineNote(3200, 255) ?? '', /^That is 1255% of your time-trial pace/);
  assert.equal(offBaselineNote(320, null), null); // no baseline on this machine
});
