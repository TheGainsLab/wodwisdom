/**
 * The change card in the Chat tab and in the program-day chat.
 *
 * Founder, 2026-11-28: the member says what is wrong, the coach lists every
 * block it touches on ONE card, the member unticks what they do not want and
 * taps Apply. Before this the card held one block, in the day chat only, and
 * the Chat tab had no card at all (the coach sent members to open a day).
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import ChatPage from '../../src/pages/ChatPage';
import CoachChat from '../../src/components/CoachChat';
import { openPage, expectNoCrash, USER, type Opened } from './harness';
import { programTables } from './fixtures';
import { APPLY_BLOCK_EDIT_ENDPOINT, CHAT_ENDPOINT } from '../../src/lib/supabase';

const block = (name: string) => ({ block_type: 'metcon', block_scheme: 'AMRAP 12', movements: [{ movement: name, reps: 15 }] });
const item = (id: string, day: number, was: string, now: string) => ({
  ai_edit_log_id: id, block_id: `b-${id}`, block_type: 'metcon', week_num: 1, day_num: day,
  rationale: `Sit-ups out on day ${day}.`, original: block(was), proposal: block(now),
});

/** The coach's reply as the server streams it: text, the card, a wrap-up. */
function coachReplies(event: Record<string, unknown>) {
  const applyCalls: Array<Record<string, unknown>> = [];
  const sse = [{ type: 'delta', text: 'Here is the change.' }, event, { type: 'delta', text: 'Tap Apply.' }, { type: 'done', message_id: 'm1' }]
    .map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');
  globalThis.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
    if (String(url) === CHAT_ENDPOINT) return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    if (String(url) === APPLY_BLOCK_EDIT_ENDPOINT) {
      const body = JSON.parse(String(init?.body));
      applyCalls.push(body);
      return new Response(JSON.stringify({ ok: true, outcome: 'accepted', applied: body.ai_edit_log_ids ?? [body.ai_edit_log_id], failed: [] }), { status: 200 });
    }
    return new Response('{}', { status: 200 });
  }) as unknown as typeof fetch;
  return applyCalls;
}

const SEVERAL = { type: 'proposal_set', title: 'Remove sit-ups from now on', scope: 'from_now_on', items: [item('e1', 3, 'Sit Up', 'Plank Hold'), item('e2', 5, 'Sit Up', 'Hollow Hold')] };

async function ask(page: Opened, textbox: HTMLElement, send: () => HTMLElement) {
  fireEvent.change(textbox, { target: { value: 'no more sit-ups, they hurt my back' } });
  fireEvent.click(send());
  return await waitFor(() => page.getByTestId('change-card'), { timeout: 4000 });
}

describe('The change card', () => {
  it('Chat tab: several blocks on one card; the member unticks one and applies the rest', async () => {
    const applyCalls = coachReplies(SEVERAL);
    const tables = programTables({ weeks: [[1, 1, 'written']] } as never, ['programming', 'ai_chat', 'nutrition']);
    const page = await openPage({ data: { userId: USER, tables }, path: '/chat', route: '/chat', element: (s) => <ChatPage session={s} /> });
    const box = await waitFor(() => page.container.querySelector('textarea') as HTMLElement, { timeout: 4000 });
    const card = await ask(page, box, () => page.container.querySelector('.send-btn') as HTMLElement);

    expect(card.textContent).toContain('Remove sit-ups from now on');
    expect(card.textContent).toContain('From now on');
    expect(card.textContent).toContain('Week 1 · Day 3 · Metcon');
    expect(card.textContent).toContain('Week 1 · Day 5 · Metcon');
    expect(card.textContent).toContain('Plank Hold');
    expect(card.textContent).toContain('Hollow Hold');
    expect(page.getByText('Apply 2 of 2')).toBeTruthy();

    // Leave day 5 alone.
    fireEvent.click(page.getByLabelText('Change Week 1 · Day 5 · Metcon'));
    fireEvent.click(page.getByText('Apply 1 of 2'));
    await waitFor(() => expect(applyCalls.length).toBe(1));
    expect(applyCalls[0]).toEqual({ ai_edit_log_ids: ['e1'], decline_ids: ['e2'], action: 'apply' });
    await waitFor(() => expect(card.textContent).toContain('✓ Changed 1 block'));
    expect(card.textContent).toContain('left as it was');
    expect(page.queryByText('Keep as is')).toBeNull();
    expectNoCrash(page);
  });

  it('Chat tab: Keep as is declines every block and changes nothing', async () => {
    const applyCalls = coachReplies(SEVERAL);
    const tables = programTables({ weeks: [[1, 1, 'written']] } as never, ['programming', 'ai_chat', 'nutrition']);
    const page = await openPage({ data: { userId: USER, tables }, path: '/chat', route: '/chat', element: (s) => <ChatPage session={s} /> });
    const box = await waitFor(() => page.container.querySelector('textarea') as HTMLElement, { timeout: 4000 });
    const card = await ask(page, box, () => page.container.querySelector('.send-btn') as HTMLElement);
    fireEvent.click(page.getByText('Keep as is'));
    await waitFor(() => expect(card.textContent).toContain('Kept as it was'));
    expect(applyCalls[0]).toEqual({ ai_edit_log_ids: ['e1', 'e2'], decline_ids: [], action: 'decline' });
    expectNoCrash(page);
  });

  it('Program-day chat: a one-block card still applies with the request the server has always taken, and the day refreshes', async () => {
    const applyCalls = coachReplies({ type: 'proposal', title: 'Swap the sit-ups today', scope: 'today', ...item('e9', 1, 'Sit Up', 'Plank Hold') });
    const tables = programTables({ weeks: [[1, 1, 'written']] } as never, ['programming', 'ai_chat', 'nutrition']);
    const refreshed = vi.fn();
    const page = await openPage({ data: { userId: USER, tables }, path: '/x', route: '/x', element: (s) => <CoachChat session={s} workoutId="m1w1d1" onDayChanged={refreshed} /> });
    const box = await waitFor(() => page.container.querySelector('input[type="text"]') as HTMLElement, { timeout: 4000 });
    const card = await ask(page, box, () => box.parentElement!.querySelector('button') as HTMLElement);
    expect(card.textContent).toContain('Today only');
    expect(card.querySelector('input[type="checkbox"]')).toBeNull();
    fireEvent.click(page.getByText('Apply'));
    await waitFor(() => expect(card.textContent).toContain('✓ Applied to your day'));
    expect(applyCalls[0]).toEqual({ ai_edit_log_id: 'e9', action: 'apply' });
    expect(refreshed).toHaveBeenCalledTimes(1);
    expectNoCrash(page);
  });
});
