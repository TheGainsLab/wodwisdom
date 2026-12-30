import { afterEach, vi } from 'vitest';
import { cleanup } from '@testing-library/react';
// The offline cache uses IndexedDB; this gives the tests a working one.
import 'fake-indexeddb/auto';

// Things a browser has and jsdom does not.
Object.defineProperty(window, 'matchMedia', { writable: true, value: (q: string) => ({ matches: false, media: q, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false; } }) });
window.scrollTo = () => {};
Element.prototype.scrollIntoView = () => {};
// The formatted email editor asks where the cursor is on screen; jsdom lays nothing out.
const noRect = { x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON() { return {}; } };
Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => noRect as DOMRect;
document.elementFromPoint = () => null;
class RO { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;
(globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = RO;
globalThis.fetch = vi.fn(() => Promise.resolve(new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }))) as unknown as typeof fetch;

afterEach(() => { cleanup(); localStorage.clear(); });

// Every page gets the stand-in database instead of the real client. The rest
// of lib/supabase (endpoint constants) is the real module.
vi.mock('../../src/lib/supabase', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const { holder } = await import('./holder');
  const supabase = new Proxy({}, { get: (_t, k: string) => (holder.fake!.client as Record<string, unknown>)[k] });
  return { ...real, supabase, getAuthHeaders: async () => ({ Authorization: 'Bearer test', 'Content-Type': 'application/json' }) };
});
