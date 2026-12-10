/**
 * The change receipt in the Chat tab and in the program-day chat.
 *
 * Founder, 2026-11-29: the member says what they want, the coach resolves it
 * out of sight and says so in a sentence. The member is not shown a
 * before-and-after, ticks nothing and approves nothing. Under the coach's
 * sentence is one line: which blocks changed, and Undo.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import ChatPage from '../../src/pages/ChatPage';
import CoachChat from '../../src/components/CoachChat';
import { openPage, expectNoCrash, USER, type Opened } from './harness';
import { programTables } from './fixtures';
import { APPLY_BLOCK_EDIT_ENDPOINT, CHAT_ENDPOINT } from '../../src/lib/supabase';

const CHANGE = {
  type: 'change_applied', title: 'Toes-to-bar out', scope: 'forever', note_id: 'n1', kept: 'until_removed',
  items: [
    { ai_edit_log_id: 'e1', block_id: 'b1', block_type: 'metcon', week_num: 1, day_num: 1 },
    { ai_edit_log_id: 'e2', block_id: 'b2', block_type: 'skills', week_num: 1, day_num: 3 },
  ],
};

/** The coach's reply as the server streams it: the receipt, then its sentence. */
function coachReplies(event: Record<string, unknown>, undone?: string[]) {
  const calls: Array<Record<string, unknown>> = [];
  const sse = [event, { type: 'delta', text: 'Done. Toes-to-bar is out of Day 1 and Day 3, and every week after.' }, { type: 'done', message_id: 'm1' }]
    .map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');
  globalThis.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
    if (String(url) === CHAT_ENDPOINT) return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    if (String(url) === APPLY_BLOCK_EDIT_ENDPOINT) {
      const body = JSON.parse(String(init?.body));
      calls.push(body);
      return new Response(JSON.stringify({ ok: true, outcome: 'undone', undone: undone ?? body.ai_edit_log_ids, skipped: [], note_removed: !!body.note_id }), { status: 200 });
    }
    return new Response('{}', { status: 200 });
  }) as unknown as typeof fetch;
  return calls;
}

async function ask(page: Opened, textbox: HTMLElement, send: () => HTMLElement) {
  fireEvent.change(textbox, { target: { value: 'no more toes to bar' } });
  fireEvent.click(send());
  return await waitFor(() => page.getByTestId('change-receipt'), { timeout: 4000 });
}

const member = () => programTables({ weeks: [[1, 1, 'written']] } as never, ['programming', 'ai_chat', 'nutrition']);

describe('The change receipt', () => {
  it('Chat tab: the change is reported in one line with Undo; nothing to read, tick or approve', async () => {
    const calls = coachReplies(CHANGE);
    const page = await openPage({ data: { userId: USER, tables: member() }, path: '/chat', route: '/chat', element: (s) => <ChatPage session={s} /> });
    const box = await waitFor(() => page.container.querySelector('textarea') as HTMLElement, { timeout: 4000 });
    const receipt = await ask(page, box, () => page.container.querySelector('.send-btn') as HTMLElement);

    expect(receipt.textContent).toContain('✓ Changed: Week 1 · Day 1 · Metcon, Week 1 · Day 3 · Skills. Saved for every week from now on');
    await waitFor(() => expect(page.container.textContent).toContain('Toes-to-bar is out of Day 1 and Day 3'));
    // No approval step anywhere on the screen, and the member has asked the server for nothing.
    for (const gone of ['Apply', 'Keep as is', 'Keep original', 'Proposed', 'Save', 'Not now']) expect(page.queryByText(gone)).toBeNull();
    expect(page.container.querySelector('input[type="checkbox"]')).toBeNull();
    expect(calls.length).toBe(0);

    fireEvent.click(page.getByText('Undo'));
    await waitFor(() => expect(receipt.textContent).toContain('Undone — back to how it was.'));
    // Undo names every block that changed and the note saved with them.
    expect(calls).toEqual([{ ai_edit_log_ids: ['e1', 'e2'], note_id: 'n1', action: 'undo' }]);
    expect(page.queryByText('Undo')).toBeNull();
    expectNoCrash(page);
  });

  it('Chat tab: an undo that could not put every block back says so', async () => {
    coachReplies(CHANGE, ['e1']);
    const page = await openPage({ data: { userId: USER, tables: member() }, path: '/chat', route: '/chat', element: (s) => <ChatPage session={s} /> });
    const box = await waitFor(() => page.container.querySelector('textarea') as HTMLElement, { timeout: 4000 });
    const receipt = await ask(page, box, () => page.container.querySelector('.send-btn') as HTMLElement);
    fireEvent.click(page.getByText('Undo'));
    await waitFor(() => expect(receipt.textContent).toContain('Partly undone'));
    expectNoCrash(page);
  });

  it('Chat tab: a request for next week changes no block; the receipt is the saved request, and Undo removes it', async () => {
    const calls = coachReplies({ type: 'change_applied', title: 'Easier next week', scope: 'next_week', note_id: 'n7', kept: 'next_week', items: [] });
    const page = await openPage({ data: { userId: USER, tables: member() }, path: '/chat', route: '/chat', element: (s) => <ChatPage session={s} /> });
    const box = await waitFor(() => page.container.querySelector('textarea') as HTMLElement, { timeout: 4000 });
    const receipt = await ask(page, box, () => page.container.querySelector('.send-btn') as HTMLElement);
    expect(receipt.textContent).toContain('✓ Saved for next week');
    for (const gone of ['Save', 'Not now', 'Apply']) expect(page.queryByText(gone)).toBeNull();
    fireEvent.click(page.getByText('Undo'));
    await waitFor(() => expect(receipt.textContent).toContain('Undone'));
    expect(calls).toEqual([{ ai_edit_log_ids: [], note_id: 'n7', action: 'undo' }]);
    expectNoCrash(page);
  });

  it('Program-day chat: the day refreshes when the change lands, and again on Undo', async () => {
    const calls = coachReplies({ ...CHANGE, scope: 'today', note_id: null, kept: null, items: [CHANGE.items[0]] });
    const refreshed = vi.fn();
    const page = await openPage({ data: { userId: USER, tables: member() }, path: '/x', route: '/x', element: (s) => <CoachChat session={s} workoutId="m1w1d1" onDayChanged={refreshed} /> });
    const box = await waitFor(() => page.container.querySelector('input[type="text"]') as HTMLElement, { timeout: 4000 });
    const receipt = await ask(page, box, () => box.parentElement!.querySelector('button') as HTMLElement);
    expect(receipt.textContent).toContain('✓ Changed: Week 1 · Day 1 · Metcon');
    expect(refreshed).toHaveBeenCalledTimes(1);
    fireEvent.click(page.getByText('Undo'));
    await waitFor(() => expect(receipt.textContent).toContain('Undone'));
    expect(calls).toEqual([{ ai_edit_log_ids: ['e1'], note_id: null, action: 'undo' }]);
    expect(refreshed).toHaveBeenCalledTimes(2);
    expectNoCrash(page);
  });
});

/**
 * The coach is sent the receipt with the conversation.
 *
 * Founder, 2026-12-10: the coach swapped a movement, the receipt showed, and
 * on the member's next message the coach said "I haven't actually saved it
 * yet" and made the change again. The conversation went back as text alone:
 * the receipt was left out, so the coach could not tell the change was saved.
 */
describe('The coach is sent the receipt with the conversation', () => {
  const RECEIPT = "[The app's receipt, shown to the athlete here: ✓ Changed: Week 1 · Day 1 · Metcon. This was saved.";
  const ONE = { ...CHANGE, scope: 'today', note_id: null, kept: null, items: [CHANGE.items[0]] };

  /** Every conversation the app sends to the coach, in order. */
  function sentToCoach() {
    const sent: Array<Array<{ role: string; content: string }>> = [];
    const first = [ONE, { type: 'delta', text: 'Row is in for the bike on Day 1.' }, { type: 'done', message_id: 'm1' }];
    const later = [{ type: 'delta', text: 'Here it is.' }, { type: 'done', message_id: 'm2' }];
    globalThis.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
      if (String(url) === CHAT_ENDPOINT) {
        sent.push(JSON.parse(String(init?.body)).history);
        const sse = (sent.length === 1 ? first : later).map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');
        return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
      }
      if (String(url) === APPLY_BLOCK_EDIT_ENDPOINT) {
        const body = JSON.parse(String(init?.body));
        return new Response(JSON.stringify({ ok: true, outcome: 'undone', undone: body.ai_edit_log_ids, skipped: [], note_removed: false }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    return sent;
  }
  const lines = (history: Array<{ role: string; content: string }>) => history.map((m) => `${m.role}: ${m.content}`);

  it('Chat tab: the next message carries the receipt, and what Undo did to it', async () => {
    const sent = sentToCoach();
    const page = await openPage({ data: { userId: USER, tables: member() }, path: '/chat', route: '/chat', element: (s) => <ChatPage session={s} /> });
    const box = await waitFor(() => page.container.querySelector('textarea') as HTMLElement, { timeout: 4000 });
    const send = () => page.container.querySelector('.send-btn') as HTMLElement;
    await ask(page, box, send);
    await waitFor(() => expect(page.container.textContent).toContain('Row is in for the bike'));

    fireEvent.change(box, { target: { value: 'show me the updated metcon' } });
    fireEvent.click(send());
    await waitFor(() => expect(sent.length).toBe(2));
    expect(lines(sent[1])).toContain(`assistant: ${RECEIPT}]`);
    await waitFor(() => expect(page.container.textContent).toContain('Here it is.'));

    fireEvent.click(page.getByText('Undo'));
    await waitFor(() => expect(page.container.textContent).toContain('Undone — back to how it was.'));
    fireEvent.change(box, { target: { value: 'and now?' } });
    fireEvent.click(send());
    await waitFor(() => expect(sent.length).toBe(3));
    expect(lines(sent[2])).toContain(`assistant: ${RECEIPT} The athlete then tapped Undo: it was put back to how it was.]`);
    expectNoCrash(page);
  });

  it('Program-day chat: the next message carries the receipt, and what Undo did to it', async () => {
    const sent = sentToCoach();
    const page = await openPage({ data: { userId: USER, tables: member() }, path: '/x', route: '/x', element: (s) => <CoachChat session={s} workoutId="m1w1d1" /> });
    const box = await waitFor(() => page.container.querySelector('input[type="text"]') as HTMLElement, { timeout: 4000 });
    const send = () => box.parentElement!.querySelector('button') as HTMLElement;
    await ask(page, box, send);
    await waitFor(() => expect(page.container.textContent).toContain('Row is in for the bike'));

    fireEvent.change(box, { target: { value: 'show me the updated metcon' } });
    fireEvent.click(send());
    await waitFor(() => expect(sent.length).toBe(2));
    expect(lines(sent[1])).toContain(`assistant: ${RECEIPT}]`);
    await waitFor(() => expect(page.container.textContent).toContain('Here it is.'));

    fireEvent.click(page.getByText('Undo'));
    await waitFor(() => expect(page.container.textContent).toContain('Undone — back to how it was.'));
    fireEvent.change(box, { target: { value: 'and now?' } });
    fireEvent.click(send());
    await waitFor(() => expect(sent.length).toBe(3));
    expect(lines(sent[2])).toContain(`assistant: ${RECEIPT} The athlete then tapped Undo: it was put back to how it was.]`);
    expectNoCrash(page);
  });
});
