/**
 * Tests for the Engine day log's heart rate range (src/lib/engineHeartRate).
 * Run: npm run test:calculators
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HEART_RATE_MESSAGE, heartRateProblem } from '../src/lib/engineHeartRate';

test('an empty heart rate can be saved (it is optional)', () => {
  assert.equal(heartRateProblem(''), null);
  assert.equal(heartRateProblem('  '), null);
});

test('a heart rate from 30 to 230 can be saved', () => {
  for (const v of ['30', '128', '230']) assert.equal(heartRateProblem(v), null);
});

test('a heart rate outside 30 to 230 is refused with the message', () => {
  for (const v of ['29', '231', '1281', '0', '-5', '128.5']) assert.equal(heartRateProblem(v), HEART_RATE_MESSAGE);
  assert.equal(HEART_RATE_MESSAGE, 'Heart rate must be between 30 and 230.');
});
