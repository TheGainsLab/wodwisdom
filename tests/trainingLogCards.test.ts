// The Training Log sorts a logged entry onto a card by what the AI said the
// movement counts toward. On Skills the name is used for an entry nobody
// labelled; on Strength (worked out on the server) the name is never read.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LIFT_CARD_OF, SKILL_CARD_OF, liftCardOf, skillCardFor } from '../src/lib/trainingLogCards.ts';
import { LIFT_CARDS } from '../supabase/functions/_shared/training-strength-answer.ts';
import { PROFILE_LIFT_KEYS, PROFILE_SKILL_KEYS } from '../supabase/functions/_shared/counts-toward.ts';

const page = readFileSync(new URL('../src/pages/TrainingLogPage.tsx', import.meta.url), 'utf8');
const never = () => { throw new Error('the name was read for a labelled entry'); };

test('every profile lift has a card that exists on the server', () => {
  assert.deepEqual(Object.keys(LIFT_CARD_OF).sort(), [...PROFILE_LIFT_KEYS].sort());
  for (const card of new Set(Object.values(LIFT_CARD_OF))) assert.ok(LIFT_CARDS.some((c) => c.key === card), `no lift card "${card}"`);
});

test('every profile skill has a card that exists on the page, except GHD sit-ups (Other Skills)', () => {
  assert.deepEqual([...Object.keys(SKILL_CARD_OF), 'ghd_sit_ups'].sort(), [...PROFILE_SKILL_KEYS].sort());
  for (const card of new Set(Object.values(SKILL_CARD_OF))) assert.ok(page.includes(`{ key: '${card}',`), `no skill card "${card}"`);
});

test('a labelled entry goes where the AI said, whatever it is called', () => {
  assert.equal(liftCardOf('press'), 'press');
  assert.equal(liftCardOf('clean_and_jerk'), 'clean_and_jerk');
  assert.equal(liftCardOf('power_snatch'), 'snatch');
  // The old keyword sorter put these on the Snatch and Clean & Jerk cards.
  assert.equal(liftCardOf('deadlift'), 'deadlift');
  assert.equal(liftCardOf('none'), 'other');
  assert.equal(skillCardFor({ movement: 'Chest To Bar', counts_toward: 'chest_to_bar_pull_ups' }, never), 'pull_up');
  assert.equal(skillCardFor({ movement: 'Ring Muscle Up', counts_toward: 'muscle_ups' }, never), 'muscle_up');
  assert.equal(skillCardFor({ movement: 'Handstand Push Up', counts_toward: 'hspu' }, never), 'hspu');
  assert.equal(skillCardFor({ movement: 'Ghd Sit Up', counts_toward: 'ghd_sit_ups' }, never), 'other_skills');
  assert.equal(skillCardFor({ movement: 'Step Up', counts_toward: 'none' }, never), 'other_skills');
});

test('a lift label in a skills block, or a skill label in a strength block, is "other"', () => {
  assert.equal(liftCardOf('kipping_pull_ups'), 'other');
  assert.equal(skillCardFor({ movement: 'Back Squat', counts_toward: 'back_squat' }, never), 'other_skills');
});

test('a strength set nobody has labelled is Other Strength: its name is not read', () => {
  assert.equal(liftCardOf(null), 'other');
  assert.equal(liftCardOf(undefined), 'other');
  assert.equal(liftCardOf('not a key'), 'other');
});

test('a skills entry nobody has labelled is sorted by name, as before', () => {
  assert.equal(skillCardFor({ movement: 'Pull Up', counts_toward: 'not a key' }, () => 'pull_up'), 'pull_up');
});

test('the page sorts with these functions and loads the label on its own', () => {
  assert.ok(!page.includes('classifyLift'));
  assert.ok(page.includes('skillCardFor(e, classifySkill)'));
  // The main entries query must not name the new column: the page has to load before the migration runs.
  const mainSelect = page.match(/\.select\('id, log_id, movement,[^']*'\)/)?.[0] ?? '';
  assert.ok(mainSelect.length > 0 && !mainSelect.includes('counts_toward'));
});
