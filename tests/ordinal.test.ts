/**
 * Tests for ordinal suffixes on percentiles.
 * Run: npm run test:calculators
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ordinal } from '../src/lib/ordinal.ts';

test('ordinal suffixes', () => {
  const cases: Array<[number, string]> = [
    [0, '0th'], [1, '1st'], [2, '2nd'], [3, '3rd'], [4, '4th'], [11, '11th'], [12, '12th'], [13, '13th'],
    [21, '21st'], [22, '22nd'], [23, '23rd'], [93, '93rd'], [99, '99th'], [100, '100th'], [101, '101st'], [111, '111th'],
  ];
  for (const [n, want] of cases) assert.equal(ordinal(n), want);
});
