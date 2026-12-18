import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { useRegisterSW } from 'virtual:pwa-register/react';

// How often an open app asks whether a newer copy exists.
const CHECK_EVERY_MS = 600000;

/**
 * The app updates itself (owner, 2026-12-18: "The app should always update
 * itself"). It used to wait for the member to tap "Update", so a device
 * could run an old copy for weeks.
 *
 * A newer copy is put in place by reloading the page, so it is done only when
 * nothing can be lost:
 *   - at start-up, before the member has touched anything, or
 *   - the next time they move to another page.
 * It is never done while they stay on a page (a workout being logged, a
 * running timer). An open app asks for a newer copy when it starts, when it
 * comes back to the front, and every ten minutes.
 *
 * Shows nothing.
 */
export default function PWAUpdatePrompt() {
  const location = useLocation();
  const touched = useRef(false);
  const knownOn = useRef<string | null>(null);
  const registration = useRef<ServiceWorkerRegistration | null>(null);
  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_url, r) { registration.current = r ?? null; },
  });

  // Has the member touched anything since this page loaded?
  useEffect(() => {
    const mark = () => { touched.current = true; };
    window.addEventListener('pointerdown', mark, { passive: true });
    window.addEventListener('keydown', mark);
    return () => { window.removeEventListener('pointerdown', mark); window.removeEventListener('keydown', mark); };
  }, []);

  // Ask for a newer copy when the app comes back to the front, and on a timer.
  useEffect(() => {
    const ask = () => { registration.current?.update().catch(() => {}); };
    const onShow = () => { if (document.visibilityState === 'visible') ask(); };
    document.addEventListener('visibilitychange', onShow);
    const timer = window.setInterval(ask, CHECK_EVERY_MS);
    return () => { document.removeEventListener('visibilitychange', onShow); window.clearInterval(timer); };
  }, []);

  // A newer copy is waiting. When that is first known: put it in place if
  // nothing has been touched (start-up). Otherwise wait for the next move to
  // another page from the one they were on when it became known.
  useEffect(() => {
    if (!needRefresh) return;
    if (knownOn.current === null) {
      knownOn.current = location.pathname;
      if (!touched.current) updateServiceWorker(true).catch(() => {});
      return;
    }
    if (location.pathname !== knownOn.current) updateServiceWorker(true).catch(() => {});
  }, [needRefresh, location.pathname, updateServiceWorker]);

  return null;
}
