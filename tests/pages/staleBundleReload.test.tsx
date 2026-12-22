/**
 * A page that cannot be fetched because this copy of the app is out of date
 * (src/lib/staleBundle.ts): the app loads itself again, once, in place of
 * "Something went wrong". A second failure inside five minutes, or any other
 * error, shows the usual message and reloads nothing.
 * Run: npm run test:pages
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act } from '@testing-library/react';

const reload = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/staleBundle', async (actual) => ({ ...(await actual<typeof import('../../src/lib/staleBundle')>()), reloadForStaleBundle: reload }));
// The boundary records the error through the event log, loaded when needed.
const track = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/appEvents', () => ({ track, routePattern: (p: string) => p }));
import ErrorBoundary from '../../src/components/ErrorBoundary';
import { isStaleBundleError } from '../../src/lib/staleBundle';

function Breaks({ message }: { message: string }): never { throw new Error(message); }
const CHROME = 'Failed to fetch dynamically imported module: https://www.thegainslab.com/assets/DayPage-ClPihf_1.js';
const SAFARI = 'Importing a module script failed.';
const open = (message: string) => render(<ErrorBoundary><Breaks message={message} /></ErrorBoundary>);

describe('an out-of-date copy that cannot fetch its next page', () => {
  beforeEach(() => { sessionStorage.clear(); reload.mockClear(); track.mockClear(); vi.useFakeTimers(); vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterEach(async () => { vi.useRealTimers(); await vi.dynamicImportSettled(); vi.restoreAllMocks(); });

  it('knows the messages the error log holds, and no others', () => {
    expect(isStaleBundleError(CHROME)).toBe(true);
    expect(isStaleBundleError(SAFARI)).toBe(true);
    expect(isStaleBundleError("Cannot access 'Xe' before initialization")).toBe(false);
    expect(isStaleBundleError("undefined is not an object (evaluating 'W[M].map')")).toBe(false);
  });

  it('loads the app again, once, and says so in place of "Something went wrong"', async () => {
    const view = open(CHROME);
    expect(view.getByText('Getting the latest version…')).toBeTruthy();
    expect(view.queryByText('Something went wrong')).toBeNull();
    expect(reload).not.toHaveBeenCalled(); // a moment first, so the error is recorded
    act(() => { vi.advanceTimersByTime(500); });
    expect(reload).toHaveBeenCalledTimes(1);
    // Still recorded, so the error log keeps counting these.
    await vi.dynamicImportSettled();
    expect(track).toHaveBeenCalledWith('client_error', expect.objectContaining({ msg: expect.stringContaining('dynamically imported module') }));
  });

  it('a second failure straight after the reload shows the usual message and does not reload again', () => {
    open(SAFARI).unmount();
    act(() => { vi.advanceTimersByTime(500); });
    expect(reload).toHaveBeenCalledTimes(1);

    const again = open(SAFARI);
    act(() => { vi.advanceTimersByTime(500); });
    expect(again.getByText('Something went wrong')).toBeTruthy();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('any other error is shown as before and reloads nothing', () => {
    const view = open("Cannot access 'Xe' before initialization");
    act(() => { vi.advanceTimersByTime(500); });
    expect(view.getByText('Something went wrong')).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
  });
});
