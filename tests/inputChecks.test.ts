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
import { outputProblem } from '../src/lib/engineOutputCheck';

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

