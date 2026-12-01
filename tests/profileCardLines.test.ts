/**
 * The numbers on the coach's profile card (src/lib/profileCardLines).
 * Run: npm run test:calculators
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { numberChangeLines, profileFieldLabel } from '../src/lib/profileCardLines';

test('a number on the card reads old → new, in the member\'s units', () => {
  const lines = numberChangeLines(
    { units: 'kg', lifts: { back_squat: 120 }, skills: { toes_to_bar: 'beginner' }, conditioning: { '2k_row': '7:30' }, bodyweight: 80 },
    { lifts: { back_squat: 130, deadlift: 160 }, skills: { toes_to_bar: 'intermediate' }, conditioning: { '2k_row': '7:20', '1min_bike_cals': 22 }, bodyweight: 82 },
  );
  assert.deepEqual(lines.map(l => `${l.label}: ${l.was} → ${l.now}`), [
    'Back squat max: 120 kg → 130 kg',
    'Deadlift max: not set → 160 kg',
    'Toes to bar: beginner → intermediate',
    '2k row: 7:30 → 7:20',
    '1-min bike cals: not set → 22',
    'Bodyweight: 80 kg → 82 kg',
  ]);
});

test('a card with no numbers has no number lines, and unset units read as lbs', () => {
  assert.deepEqual(numberChangeLines({}, {}), []);
  assert.equal(numberChangeLines({}, { bodyweight: 180 })[0].now, '180 lbs');
  assert.equal(profileFieldLabel('ghd_sit_ups'), 'GHD sit ups');
});
