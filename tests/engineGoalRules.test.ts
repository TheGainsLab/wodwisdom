/**
 * Tests for the Engine goal write rules (src/lib/engineGoalRules) and the
 * coach card's equipment lines (src/lib/profileCardLines).
 * Run: npm run test:calculators
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { goalToSaveOnProgramPick } from '../src/lib/engineGoalRules';

test('program switch: an untouched goal box is not written back', () => {
  // The box still holds the goal loaded when the screen opened; the stored goal may have changed since.
  assert.equal(goalToSaveOnProgramPick('Row a 2k under 7:00', false), null);
  assert.equal(goalToSaveOnProgramPick('', false), null);
});

test('program switch: a goal edited in that screen is saved; edited to blank writes nothing', () => {
  assert.equal(goalToSaveOnProgramPick('Sub-20 5k', true), 'Sub-20 5k');
  assert.equal(goalToSaveOnProgramPick('   ', true), null);
});
