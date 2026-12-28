/**
 * The account status on the pages.
 *
 * Founder, 2026-12-15: the plan's name, the questions used and the limit are
 * worked out by the server (the `account-status` function) and the pages show
 * what it says. A page does not count messages, hold a limit or name a plan
 * itself, and until the server has answered it shows none of them.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import ChatPage from '../../src/pages/ChatPage';
import SettingsPage from '../../src/pages/SettingsPage';
import PricingPlans from '../../src/components/PricingPlans';
import { openPage, expectNoCrash, USER, access } from './harness';
import { CHAT_ENDPOINT } from '../../src/lib/supabase';

const PLANS = [
  { plan: 'programming', name: 'AI Programming', monthly: '$31.00', quarterly: '$77.00', includes: [], blurb: '' },
  { plan: 'all_access', name: 'All Access', monthly: '$51.00', quarterly: '$121.00', includes: [], blurb: '' },
  { plan: 'engine', name: 'AI Year of the Engine', monthly: '$32.00', quarterly: '$78.00', includes: [], blurb: '' },
  { plan: 'ai_research', name: 'AI Research', monthly: '$11.00', quarterly: '$26.00', includes: [], blurb: '' },
];
const LIMITS = { coach_free: 3, coach_daily: 20, research_free: 3, research_daily: 20, human_coach_daily: 2 };
const allowance = (tier: string, used: number, limit: number) => ({ tier, used, limit, left: limit - used, period: tier === 'free' ? 'lifetime' : 'day', resets_at: null });
const status = (name: string, tier: string, coach: unknown) => ({
  signed_in: true, plans: PLANS, limits: LIMITS,
  plan: { name, tier, features: [], is_admin: false, coach_access: tier !== 'free_trial', research_access: false },
  coach,
});
// The member's own rows say something different from the server, on purpose:
// 40 stored messages and a Coach entitlement. The page must not use them.
const rows = (features: string[]) => ({
  profiles: [{ id: USER, role: 'user', full_name: 'Test Member' }],
  user_entitlements: access(...features),
  chat_messages: Array.from({ length: 40 }, (_, i) => ({ id: `m${i}`, user_id: USER })),
});

describe('The account status on the pages', () => {
  it('Chat: the pill shows the server\'s count and limit, not a count of the member\'s messages', async () => {
    const page = await openPage({
      data: { userId: USER, tables: rows(['engine']), functions: { 'account-status': status('Year of the Engine', 'engine', allowance('paid', 6, 20)) } },
      path: '/chat', route: '/chat', element: (s) => <ChatPage session={s} />,
    });
    await waitFor(() => expect(page.container.querySelector('.usage-pill')?.textContent).toBe('6/20'), { timeout: 4000 });
    expectNoCrash(page);
  });

  it('Chat: until the server has answered, no count and no limit is shown, and nothing is locked', async () => {
    const page = await openPage({
      data: { userId: USER, tables: rows([]) },
      path: '/chat', route: '/chat', element: (s) => <ChatPage session={s} />,
    });
    await waitFor(() => expect(page.container.querySelector('textarea')).toBeTruthy(), { timeout: 4000 });
    expect(page.container.querySelector('.usage-pill')).toBeNull();
    expect(page.container.textContent).not.toContain('free questions');
    expectNoCrash(page);
  });

  it('Chat: a free member with none left is told so with the server\'s number', async () => {
    const page = await openPage({
      data: { userId: USER, tables: rows(['ai_chat']), functions: { 'account-status': status('Free', 'free_trial', allowance('free', 3, 3)) } },
      path: '/chat', route: '/chat', element: (s) => <ChatPage session={s} />,
    });
    await waitFor(() => expect(page.container.textContent).toContain("You've used your 3 free questions"), { timeout: 4000 });
    expect(page.container.querySelector('.usage-pill')?.textContent).toBe('3/3 free');
    expectNoCrash(page);
  });

  it('Chat: after an answer the pill shows the numbers that came back with it', async () => {
    const sse = [{ type: 'delta', text: 'Here you go.' }, { type: 'done', message_id: 'm1', usage: { tier: 'paid', daily_questions: 7, daily_limit: 20, left: 13 } }]
      .map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');
    globalThis.fetch = vi.fn(async (url: unknown) =>
      String(url) === CHAT_ENDPOINT
        ? new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
        : new Response('{}', { status: 200 })) as unknown as typeof fetch;
    const page = await openPage({
      data: { userId: USER, tables: rows(['engine']), functions: { 'account-status': status('Year of the Engine', 'engine', allowance('paid', 6, 20)) } },
      path: '/chat', route: '/chat', element: (s) => <ChatPage session={s} />,
    });
    const box = await waitFor(() => page.container.querySelector('textarea') as HTMLElement, { timeout: 4000 });
    fireEvent.change(box, { target: { value: 'how many do I have left?' } });
    fireEvent.click(page.container.querySelector('.send-btn') as HTMLElement);
    await waitFor(() => expect(page.container.querySelector('.usage-pill')?.textContent).toBe('7/20'), { timeout: 4000 });
    expectNoCrash(page);
  });

  it('Chat: a free member who has just used the last question still has the human coach button, under the upgrade bar', async () => {
    // Owner, 2026-12-28: the upgrade bar took the message box's place and the
    // button went with it, at the moment a member most needs a person.
    const sse = [{ type: 'delta', text: 'Here you go.' }, { type: 'done', message_id: 'm1', usage: { tier: 'free', total_questions: 3, free_limit: 3, left: 0 } }]
      .map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');
    globalThis.fetch = vi.fn(async (url: unknown) =>
      String(url) === CHAT_ENDPOINT
        ? new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
        : new Response('{}', { status: 200 })) as unknown as typeof fetch;
    const page = await openPage({
      data: { userId: USER, tables: rows(['ai_chat']), functions: { 'account-status': status('Free', 'free_trial', allowance('free', 2, 3)) } },
      path: '/chat', route: '/chat', element: (s) => <ChatPage session={s} />,
    });
    const box = await waitFor(() => page.container.querySelector('textarea') as HTMLElement, { timeout: 4000 });
    fireEvent.change(box, { target: { value: 'my last free question' } });
    fireEvent.click(page.container.querySelector('.send-btn') as HTMLElement);
    const bar = await waitFor(() => { const b = page.container.querySelector('.paywall-bar'); expect(b).toBeTruthy(); return b as HTMLElement; }, { timeout: 4000 });
    // The upgrade bar is as it was, and the message box is gone.
    expect(bar.textContent).toContain("You've used your 3 free questions.");
    expect(bar.textContent).toContain('Upgrade to keep asking');
    expect(page.container.querySelector('textarea')).toBeNull();
    // The button is there and opens the message box for the coach.
    fireEvent.click(page.getByText('Message a human coach'));
    await waitFor(() => expect(page.container.ownerDocument.querySelector('h3')?.textContent).toBe('Message a human coach'));
    expectNoCrash(page);
  });

  it('Settings: the plan name is the server\'s, whatever the member\'s feature rows would suggest', async () => {
    // Engine and Programming with no nutrition: the page's old rule called this "AI Programming".
    const page = await openPage({
      data: { userId: USER, tables: rows(['engine', 'programming', 'ai_chat']), functions: { 'account-status': status('All Access', 'all_access', allowance('paid', 0, 20)) } },
      path: '/settings', route: '/settings', element: (s) => <SettingsPage session={s} />,
    });
    await waitFor(() => expect(page.container.textContent).toContain('All Access'), { timeout: 4000 });
    expect(page.container.textContent).not.toContain('Upgrade Plan');
    expectNoCrash(page);
  });

  it('Pricing: every price shown is the server\'s; none is written in the page', async () => {
    const page = await openPage({
      data: { userId: USER, tables: rows([]), functions: { 'account-status': { signed_in: false, plans: PLANS, limits: LIMITS } } },
      path: '/pricing', route: '/pricing', element: () => <PricingPlans onBuy={() => {}} busyPlan={null} />,
    });
    await waitFor(() => expect(page.container.textContent).toContain('$31.00'), { timeout: 4000 });
    for (const price of ['$51.00', '$32.00', '$11.00']) expect(page.container.textContent).toContain(price);
    for (const old of ['$29.99', '$49.99', '$9.99']) expect(page.container.textContent).not.toContain(old);
    expectNoCrash(page);
  });
});
