/**
 * The app updates itself (owner, 2026-12-18). A newer copy is put in place at
 * start-up when nothing has been touched, otherwise at the next move to
 * another page; never while the member stays on a page.
 * Run: npm run test:pages
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';

const sw = vi.hoisted(() => ({ needRefresh: false, update: vi.fn(() => Promise.resolve()), rerender: () => {} }));
vi.mock('virtual:pwa-register/react', async () => {
  const { useState } = await import('react');
  return {
    useRegisterSW: () => {
      const [, bump] = useState({});
      sw.rerender = () => bump({});
      return { needRefresh: [sw.needRefresh], updateServiceWorker: sw.update };
    },
  };
});
import PWAUpdatePrompt from '../../src/components/PWAUpdatePrompt';

let go: (to: string) => void = () => {};
function Mover() { const n = useNavigate(); go = n; return null; }
const open = () => render(<MemoryRouter initialEntries={['/day/1']}><Mover /><PWAUpdatePrompt /></MemoryRouter>);
const newerCopyArrives = () => act(() => { sw.needRefresh = true; sw.rerender(); });

describe('the app updates itself', () => {
  beforeEach(() => { sw.needRefresh = false; sw.update.mockClear(); });

  it('at start-up, before anything is touched, the newer copy is put in place', () => {
    open();
    expect(sw.update).not.toHaveBeenCalled();
    newerCopyArrives();
    expect(sw.update).toHaveBeenCalledWith(true);
  });

  it('once the member has touched the page it waits, and updates when they move to another page', () => {
    open();
    fireEvent.pointerDown(window);
    newerCopyArrives();
    expect(sw.update).not.toHaveBeenCalled();
    act(() => go('/training-log'));
    expect(sw.update).toHaveBeenCalledWith(true);
  });

  it('a move made before the newer copy arrived does not count: it waits for the next one', () => {
    open();
    fireEvent.keyDown(window, { key: 'a' });
    act(() => go('/training-log'));
    newerCopyArrives();
    expect(sw.update).not.toHaveBeenCalled();
    act(() => go('/'));
    expect(sw.update).toHaveBeenCalledTimes(1);
  });

  it('shows nothing', () => {
    const page = open();
    newerCopyArrives();
    expect(page.container.textContent).toBe('');
  });
});
