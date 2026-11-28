/**
 * Tests for the coach's cards in every chat (src/lib/coachCards).
 * Run: npm run test:calculators
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { changeCardFromEvent, changeItemWhere, noteProposalFromEvent, profileProposalFromEvent } from '../src/lib/coachCards';

const SRC = new URL('../src/', import.meta.url).pathname;
const filesUnder = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? filesUnder(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
  });

test('every screen that talks to the coach shows BOTH cards', () => {
  // A screen talks to the coach when it posts to the chat endpoint.
  const screens = filesUnder(SRC).filter((f) => /fetch\(CHAT_ENDPOINT/.test(readFileSync(f, 'utf8')));
  assert.ok(screens.length >= 3, `expected the main chat and both day chats, found ${screens.length}`);
  for (const f of screens) {
    const src = readFileSync(f, 'utf8');
    const name = f.slice(SRC.length);
    assert.match(src, /'profile_proposal'|profileProposalFromEvent/, `${name} drops the profile card`);
    assert.match(src, /'note_proposal'|noteProposalFromEvent/, `${name} drops the note card`);
  }
});

test('a note card carries exactly the text and horizon the server sent', () => {
  assert.deepEqual(
    noteProposalFromEvent({ type: 'note_proposal', proposal_id: 'p1', text: 'Hotel gym next week, dumbbells only', horizon: 'next_week', rationale: 'You said so.' }),
    { proposal_id: 'p1', text: 'Hotel gym next week, dumbbells only', horizon: 'next_week', rationale: 'You said so.' },
  );
  assert.equal(noteProposalFromEvent({ type: 'note_proposal', proposal_id: 'p2', text: 'x', horizon: 'until_removed' })!.horizon, 'until_removed');
});

test('a profile card carries the whole proposal the server sent', () => {
  const proposal = { days_per_week: 4, session_length_minutes: 45, equipment_dont_have: ['rower'] };
  const card = profileProposalFromEvent({ type: 'profile_proposal', proposal_id: 'p3', rationale: 'r', current: { days_per_week: 5 }, proposal });
  assert.equal(card!.proposal_id, 'p3');
  assert.deepEqual(card!.proposal, proposal);
});

test('other events, and events with no id, are not cards', () => {
  for (const e of [null, undefined, { type: 'delta', text: 'hi' }, { type: 'note_proposal' }, { type: 'profile_proposal', proposal_id: '' }]) {
    assert.equal(noteProposalFromEvent(e as never), null);
    assert.equal(profileProposalFromEvent(e as never), null);
  }
});

test('the note card carries who reads the note, as the server worked it out for this member', () => {
  const card = noteProposalFromEvent({ type: 'note_proposal', proposal_id: 'p9', text: 'Go easier', horizon: 'next_week', read_by: 'Your Engine sessions follow a fixed order, so a note doesn\'t change them.' });
  assert.match(card!.readBy!, /fixed order/);
  assert.equal(noteProposalFromEvent({ type: 'note_proposal', proposal_id: 'p10', text: 'x' })!.readBy, undefined);
});

test('no screen still promises every member that the Engine reads their note', () => {
  for (const f of filesUnder(SRC)) {
    const src = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''); // comments may quote the old wording
    assert.doesNotMatch(src, /by the Engine for its next block|The Engine reads these when|read before your next week is written/, f.slice(SRC.length));
  }
});

test('every screen that talks to the coach has the "Message a human coach" button the coach points to', () => {
  const screens = filesUnder(SRC).filter((f) => /fetch\(CHAT_ENDPOINT/.test(readFileSync(f, 'utf8')));
  for (const f of screens) {
    const src = readFileSync(f, 'utf8');
    assert.match(src, /<HumanCoachButton \/>|<CoachContactModal/, `${f.slice(SRC.length)} has no human-coach button`);
  }
});

// ── The change card (2026-11-28) ──

const blk = (name: string) => ({ block_type: 'metcon', movements: [{ movement: name, reps: 10 }] });
const one = { ai_edit_log_id: 'e1', block_id: 'b1', block_type: 'metcon', week_num: 2, day_num: 3, rationale: 'r', original: blk('Sit Up'), proposal: blk('Plank Hold') };

test('a one-block event and a several-block event both become one change card', () => {
  const single = changeCardFromEvent({ type: 'proposal', title: 'Swap sit-ups', scope: 'today', ...one });
  assert.equal(single!.items.length, 1);
  assert.equal(single!.scope, 'today');
  assert.equal(single!.title, 'Swap sit-ups');
  const set = changeCardFromEvent({ type: 'proposal_set', title: 'No sit-ups', scope: 'from_now_on', items: [one, { ...one, ai_edit_log_id: 'e2', day_num: 5 }] });
  assert.deepEqual(set!.items.map((i) => i.ai_edit_log_id), ['e1', 'e2']);
  assert.equal(set!.scope, 'from_now_on');
});

test('the event the server sent before this release (no title, scope or day) is still a card', () => {
  const { week_num: _w, day_num: _d, ...old } = one;
  const card = changeCardFromEvent({ type: 'proposal', ...old });
  assert.equal(card!.items[0].week_num, null);
  assert.equal(card!.scope, null);
  assert.equal(changeItemWhere(card!.items[0]), 'Metcon');
  assert.equal(changeItemWhere(one), 'Week 2 · Day 3 · Metcon');
});

test('an event with no usable block is not a change card', () => {
  for (const e of [null, { type: 'delta' }, { type: 'proposal' }, { type: 'proposal_set', items: [] }, { type: 'proposal', ...one, proposal: null }]) {
    assert.equal(changeCardFromEvent(e as never), null);
  }
});

test('the Chat tab and the program-day chat both show the change card', () => {
  for (const f of ['pages/ChatPage.tsx', 'components/CoachChat.tsx']) {
    const src = readFileSync(join(SRC, f), 'utf8');
    assert.match(src, /changeCardFromEvent/, `${f} drops the change card`);
    assert.match(src, /<ChangeCard /, `${f} never renders the change card`);
  }
});
