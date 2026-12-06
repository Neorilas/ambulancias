// vitest no resuelve el módulo virtual de vite-plugin-pwa: los tests lo
// sustituyen con vi.mock, pero el id tiene que resolverse a algo.
export function useRegisterSW() {
  return { needRefresh: [false, () => {}], offlineReady: [false, () => {}], updateServiceWorker: () => {} };
}
