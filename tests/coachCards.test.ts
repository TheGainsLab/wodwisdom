/**
 * Tests for the coach's cards in every chat (src/lib/coachCards).
 * Run: npm run test:calculators
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { changeItemWhere, changeReceiptFromEvent, changeReceiptText, noteProposalFromEvent, profileProposalFromEvent } from '../src/lib/coachCards';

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
  const shown = { injuries_box: '', equipment_lines: [{ key: 'rower', label: 'Rower', was: 'Have', now: "Don't have" }] };
  const card = profileProposalFromEvent({ type: 'profile_proposal', proposal_id: 'p3', rationale: 'r', current: { days_per_week: 5 }, proposal, shown });
  assert.equal(card!.proposal_id, 'p3');
  assert.deepEqual(card!.shown, shown);
  // A card sent without the server's lines is not drawn: the page builds none.
  assert.equal(profileProposalFromEvent({ type: 'profile_proposal', proposal_id: 'p3', current: {}, proposal }), null);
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

// ── The change receipt (2026-11-29) ──

const changed = { ai_edit_log_id: 'e1', block_id: 'b1', block_type: 'metcon', week_num: 2, day_num: 3 };

test('a change_applied event becomes the receipt: which blocks changed, and the note Undo removes', () => {
  const r = changeReceiptFromEvent({ type: 'change_applied', title: 'Sit-ups out', scope: 'forever', note_id: 'n1', kept: 'until_removed', items: [changed, { ...changed, ai_edit_log_id: 'e2', day_num: 5 }] });
  assert.deepEqual(r!.items.map((i) => i.ai_edit_log_id), ['e1', 'e2']);
  assert.equal(r!.scope, 'forever');
  assert.equal(r!.note_id, 'n1');
  assert.equal(changeReceiptText(r!), '✓ Changed: Week 2 · Day 3 · Metcon, Week 2 · Day 5 · Metcon. Saved for every week from now on');
  assert.equal(changeItemWhere(r!.items[0]), 'Week 2 · Day 3 · Metcon');
  assert.equal(changeReceiptFromEvent({ type: 'change_applied', items: [changed] })!.note_id, null);
  assert.equal(changeItemWhere({ week_num: null, day_num: null, block_type: 'skills' }), 'Skills');
});

test('the receipt says how long a request is kept: next week, this month, or from now on', () => {
  const kept = (k: string, items: unknown[] = []) => changeReceiptText(changeReceiptFromEvent({ type: 'change_applied', scope: 'this_month', note_id: 'n1', kept: k, items })!);
  // A request about weeks not written yet changes no block: the receipt is the saved request alone.
  assert.equal(kept('next_week'), '✓ Saved for next week');
  assert.equal(kept('this_month'), '✓ Saved for the rest of this month');
  assert.equal(kept('this_month', [changed]), '✓ Changed: Week 2 · Day 3 · Metcon. Saved for the rest of this month');
  // Nothing kept (today, this week): only what changed.
  assert.equal(changeReceiptText(changeReceiptFromEvent({ type: 'change_applied', scope: 'this_week', note_id: null, kept: null, items: [changed] })!), '✓ Changed: Week 2 · Day 3 · Metcon');
});

test('an event with nothing changed and nothing kept is not a receipt', () => {
  for (const e of [null, { type: 'delta' }, { type: 'change_applied' }, { type: 'change_applied', items: [] }, { type: 'change_applied', items: [{ block_type: 'metcon' }] }, { type: 'proposal', ...changed }]) {
    assert.equal(changeReceiptFromEvent(e as never), null);
  }
});

test('the Chat tab and the program-day chat both show the receipt, and neither still has an approval card for a block change', () => {
  for (const f of ['pages/ChatPage.tsx', 'components/CoachChat.tsx']) {
    const src = readFileSync(join(SRC, f), 'utf8');
    assert.match(src, /changeReceiptFromEvent/, `${f} drops the change receipt`);
    assert.match(src, /<ChangeReceipt /, `${f} never renders the change receipt`);
    assert.doesNotMatch(src, /ChangeCard\b|'proposal_set'|Keep original/, `${f} still has the approval card`);
  }
});

test('the receipt shows the exact sentence saved, and only when the server sent one with a saved request', () => {
  const ev = (extra: Record<string, unknown>) => changeReceiptFromEvent({ type: 'change_applied', scope: null, note_id: 'n1', kept: 'until_removed', items: [], ...extra })!;
  assert.equal(changeReceiptText(ev({ kept_request: ' No toes-to-bar. ' })), '✓ Saved for every week from now on: “No toes-to-bar.”');
  // A server from before 2026-12-19 sends none: the line is as it was.
  assert.equal(changeReceiptText(ev({})), '✓ Saved for every week from now on');
  // Nothing was kept: a sentence sent anyway is not shown.
  assert.equal(changeReceiptFromEvent({ type: 'change_applied', scope: null, note_id: null, kept: null, kept_request: 'x', items: [{ ai_edit_log_id: 'a', block_type: 'metcon', week_num: 1, day_num: 1 }] })!.kept_request, null);
});
