// Test fixture (not a *.test.ts): an app whose program misbehaves on
// request, for app-worker-client.test.ts's liveness cases.

import type { AppFactoryContext } from "../app-registry-types.ts";

export function create(_context: AppFactoryContext) {
  return {
    show: async () => {},
    hide: () => {},
    isVisible: () => false,
    onQuit: () => {},
    /** A handler that awaits longer than the budget: never flagged. */
    slow: (ms: number) => new Promise<string>((resolve) => setTimeout(() => resolve("done"), ms)),
    /** A timer that spins after its request was acknowledged: flagged. */
    later: () => {
      setTimeout(() => {
        for (;;) {
          /* spin */
        }
      }, 5);
      return "scheduled";
    },
  };
}
