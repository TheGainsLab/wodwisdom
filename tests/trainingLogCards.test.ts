// The Training Log sorts a logged set onto a card by what the AI said the
// movement counts toward. The server does it (training-lifts); the name is
// never read, and the page has no card rules of its own.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LIFT_CARD_OF, LIFT_CARDS, liftCardOf } from '../supabase/functions/_shared/training-strength-answer.ts';
import { SKILL_CARD_OF, SKILL_CARDS, skillCardOf } from '../supabase/functions/_shared/training-skills-answer.ts';
import { PROFILE_LIFT_KEYS, PROFILE_SKILL_KEYS } from '../supabase/functions/_shared/counts-toward.ts';

const page = readFileSync(new URL('../src/pages/TrainingLogPage.tsx', import.meta.url), 'utf8');

test('every profile lift has a card that exists', () => {
  assert.deepEqual(Object.keys(LIFT_CARD_OF).sort(), [...PROFILE_LIFT_KEYS].sort());
  for (const card of new Set(Object.values(LIFT_CARD_OF))) assert.ok(LIFT_CARDS.some((c) => c.key === card), `no lift card "${card}"`);
});

test('every profile skill has a card that exists, except GHD sit-ups (Other Skills)', () => {
  assert.deepEqual([...Object.keys(SKILL_CARD_OF), 'ghd_sit_ups'].sort(), [...PROFILE_SKILL_KEYS].sort());
  for (const card of new Set(Object.values(SKILL_CARD_OF))) assert.ok(SKILL_CARDS.some((c) => c.key === card), `no skill card "${card}"`);
});

test('every skill card but Other Skills can be reached by a label: there is no Box Jump card', () => {
  const reachable = new Set(Object.values(SKILL_CARD_OF));
  assert.deepEqual(SKILL_CARDS.filter((c) => !reachable.has(c.key)).map((c) => c.key), ['other_skills']);
});

test('a labelled set goes where the AI said', () => {
  assert.equal(liftCardOf('press'), 'press');
  assert.equal(liftCardOf('clean_and_jerk'), 'clean_and_jerk');
  assert.equal(liftCardOf('power_snatch'), 'snatch');
  assert.equal(liftCardOf('deadlift'), 'deadlift');
  assert.equal(liftCardOf('none'), 'other');
  assert.equal(skillCardOf('chest_to_bar_pull_ups'), 'pull_up');
  assert.equal(skillCardOf('muscle_ups'), 'muscle_up');
  assert.equal(skillCardOf('hspu'), 'hspu');
  assert.equal(skillCardOf('ghd_sit_ups'), 'other_skills');
  assert.equal(skillCardOf('none'), 'other_skills');
});

test('a lift label in a skills block, or a skill label in a strength block, is "other"', () => {
  assert.equal(liftCardOf('kipping_pull_ups'), 'other');
  assert.equal(skillCardOf('back_squat'), 'other_skills');
});

test('a set nobody has labelled is "other": its name is not read', () => {
  for (const v of [null, undefined, 'not a key']) {
    assert.equal(liftCardOf(v), 'other');
    assert.equal(skillCardOf(v), 'other_skills');
  }
});

test('the page has no card rules and does not read the labels', () => {
  assert.ok(!page.includes('classifyLift'));
  assert.ok(!page.includes('classifySkill'));
  assert.ok(!page.includes('counts_toward'));
});
