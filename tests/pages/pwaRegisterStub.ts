// Stand-in for the build-time module 'virtual:pwa-register/react', which only
// exists inside a real build. A test that needs it replaces it with vi.mock.
export function useRegisterSW() {
  return { needRefresh: [false, () => {}], offlineReady: [false, () => {}], updateServiceWorker: () => Promise.resolve() };
}
