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
import DayPage from '../../src/pages/DayPage';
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
    const calls = coachReplies({ type: 'change_applied', title: 'Easier next week', scope: 'next_week', note_id: 'n7', kept: 'next_week', kept_request: 'Keep next week lighter: I am travelling.', items: [] });
    const page = await openPage({ data: { userId: USER, tables: member() }, path: '/chat', route: '/chat', element: (s) => <ChatPage session={s} /> });
    const box = await waitFor(() => page.container.querySelector('textarea') as HTMLElement, { timeout: 4000 });
    const receipt = await ask(page, box, () => page.container.querySelector('.send-btn') as HTMLElement);
    // The exact sentence saved is shown, next to Undo (owner, 2026-12-19).
    expect(receipt.textContent).toContain('✓ Saved for next week: “Keep next week lighter: I am travelling.”');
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
  // 2026-12-11: on the day page itself the receipt never showed. The page
  // re-read its blocks behind the loading screen, which took the chat down
  // with it: the receipt, Undo and the reply still arriving were lost.
  it('Program day page: the receipt, Undo and the reply stay on the page when the change lands', async () => {
    coachReplies({ ...CHANGE, scope: 'today', note_id: null, kept: null, items: [CHANGE.items[0]] });
    const page = await openPage({ data: { userId: USER, tables: member() }, path: '/day/m1w1d1', route: '/day/:workoutId', element: (s) => <DayPage session={s} /> });
    const box = await waitFor(() => page.getByPlaceholderText(/tell me what to change/) as HTMLElement, { timeout: 4000 });
    // From here the database takes a moment to answer, as the real one does:
    // the stand-in answers at once, and the loading screen never got to show.
    const from = page.fake.client.from;
    page.fake.client.from = ((table: string) => {
      const q = from(table) as unknown as { then: (...a: unknown[]) => unknown };
      const then = q.then.bind(q);
      q.then = (...a: unknown[]) => new Promise((r) => setTimeout(r, 40)).then(() => then(...a));
      return q;
    }) as never;
    fireEvent.change(box, { target: { value: 'no more toes to bar' } });
    fireEvent.click(box.parentElement!.querySelector('button') as HTMLElement);
    await waitFor(() => expect(page.container.textContent).toContain('Toes-to-bar is out of Day 1 and Day 3'), { timeout: 4000 });
    // Let the day's re-read finish, then look again: everything is still there.
    await new Promise((r) => setTimeout(r, 300));
    expect(page.getByTestId('change-receipt').textContent).toContain('✓ Changed: Week 1 · Day 1 · Metcon');
    expect(page.getByText('Undo')).toBeTruthy();
    expect(page.container.textContent).toContain('no more toes to bar');
    expect(page.container.textContent).toContain('Toes-to-bar is out of Day 1 and Day 3');
    expectNoCrash(page);
  });
});
