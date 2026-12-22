/**
 * A page of the app that could not be fetched because this copy of the app
 * is older than the one on the server.
 *
 * Each page is its own file, named for the build it came from. After a
 * release the old files are gone: a device still running the old copy, and
 * not holding the file already, fails to open the next page it moves to
 * ("Failed to fetch dynamically imported module", or on Safari "Importing a
 * module script failed"). About 20 of these reached the error log between
 * August and November 2026, each one a member looking at "Something went
 * wrong". Loading the app again gets the current copy, so it is done for
 * them: once, and not again for five minutes, so a file that is really
 * missing cannot reload the page in a loop.
 */

const STALE_BUNDLE = new RegExp([
  'failed to fetch dynamically imported module',
  'importing a module script failed',
  'error loading dynamically imported module',
  'unable to preload css',
].join('|'), 'i');

export function isStaleBundleError(message: string): boolean {
  return STALE_BUNDLE.test(message);
}

const KEY = 'gl_stale_bundle_reload_at';
// Five minutes.
export const STALE_BUNDLE_RELOAD_GAP_MS = 300000;

/** True when the app should load itself again for this error. Says yes once
 *  per five minutes, and records that it did. No when storage is blocked: a
 *  reload that cannot be counted could repeat for ever. */
export function shouldReloadForStaleBundle(message: string, now: number = Date.now()): boolean {
  if (!isStaleBundleError(message)) return false;
  try {
    const last = Number(sessionStorage.getItem(KEY) ?? '0');
    if (Number.isFinite(last) && last > 0 && now - last < STALE_BUNDLE_RELOAD_GAP_MS) return false;
    sessionStorage.setItem(KEY, String(now));
    return true;
  } catch {
    return false;
  }
}

/** Ask for the newest copy, then load the app again. */
export function reloadForStaleBundle(): void {
  const reload = () => window.location.reload();
  try {
    const sw = navigator.serviceWorker;
    if (!sw?.getRegistration) { reload(); return; }
    // Wait for the check at most two seconds: the reload matters more.
    const timer = window.setTimeout(reload, 2000);
    sw.getRegistration()
      .then((r) => r?.update())
      .catch(() => {})
      .then(() => { window.clearTimeout(timer); reload(); });
  } catch {
    reload();
  }
}
