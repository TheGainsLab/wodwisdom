/**
 * A link to /checkout that names quarterly opens QUARTERLY checkout
 * (2026-12-29). The page set its Monthly/Quarterly toggle from the link and
 * started checkout in the same breath, so the request still carried the
 * toggle's old value: a signed-in member who picked Quarterly on the pricing
 * page, or tapped a quarterly link in an email, was shown monthly checkout.
 * A subscriber was shown a monthly cost breakdown and then, on Confirm, moved
 * to quarterly.
 * No checkout is created here: the server's answers are stand-ins.
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { waitFor } from '@testing-library/react';
import CheckoutPage from '../../src/pages/CheckoutPage';
import { openPage, expectNoCrash, USER } from './harness';
import { programTables } from './fixtures';

type Sent = { plan: string; interval: string };

const open = async (path: string, features: string[]) => {
  const checkouts: Sent[] = [];
  const previews: Sent[] = [];
  const page = await openPage({
    data: {
      userId: USER,
      tables: programTables({ weeks: [] as never }, features),
      functions: {
        // No `url` in the answer, so the page never leaves for Stripe.
        'create-checkout': (body: unknown) => { checkouts.push(body as Sent); return { error: 'stand-in: no checkout made' }; },
        'preview-upgrade': (body: unknown) => {
          previews.push(body as Sent);
          const b = body as Sent;
          return { current_plan: 'Year of the Engine', new_plan: 'All Access', interval: b.interval, credit: '0.00', new_charge: '1.00', discount: '0.00', total_due: '1.00' };
        },
      },
    },
    path, route: '/checkout', element: (s) => <CheckoutPage session={s} />,
  });
  return { page, checkouts, previews };
};

describe('Checkout: the link\'s interval is the one checkout opens with', () => {
  it('a free member with a quarterly link is sent to quarterly checkout', async () => {
    const { page, checkouts } = await open('/checkout?plan=programming&interval=quarterly', []);
    await waitFor(() => expect(checkouts.length).toBe(1));
    expectNoCrash(page);
    expect(checkouts[0]).toEqual({ plan: 'programming', interval: 'quarterly' });
  });

  it('a monthly link, and a link with no interval, stay monthly', async () => {
    const a = await open('/checkout?plan=engine&interval=monthly', []);
    await waitFor(() => expect(a.checkouts.length).toBe(1));
    expect(a.checkouts[0]).toEqual({ plan: 'engine', interval: 'monthly' });
    a.page.unmount();
    const b = await open('/checkout?plan=all_access', []);
    await waitFor(() => expect(b.checkouts.length).toBe(1));
    expect(b.checkouts[0]).toEqual({ plan: 'all_access', interval: 'monthly' });
  });

  it('a subscriber with a quarterly link is shown the quarterly cost breakdown', async () => {
    const { page, previews, checkouts } = await open('/checkout?plan=all_access&interval=quarterly', ['engine', 'ai_chat', 'nutrition']);
    await waitFor(() => expect(previews.length).toBe(1));
    expectNoCrash(page);
    expect(previews[0]).toEqual({ plan: 'all_access', interval: 'quarterly' });
    expect(checkouts.length).toBe(0);
    await waitFor(() => expect(page.container.textContent).toContain('Quarterly'));
  });

  it('a subscriber whose linked plan would drop something is moved to All Access at the SAME interval', async () => {
    const { previews } = await open('/checkout?plan=programming&interval=quarterly', ['engine', 'ai_chat', 'nutrition']);
    await waitFor(() => expect(previews.length).toBe(1));
    expect(previews[0]).toEqual({ plan: 'all_access', interval: 'quarterly' });
  });
});
