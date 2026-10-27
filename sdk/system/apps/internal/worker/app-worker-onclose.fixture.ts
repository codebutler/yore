// A worker whose singleton registers a close callback. Its old callback
// belongs to the old worker and must never survive an HMR shadow adoption.
import type { AppFactoryContext } from "../app-registry-types.ts";
import { create as createFixture } from "./app-worker.fixture.ts";

export function create(context: AppFactoryContext) {
  return createFixture({
    ...context,
    windows: {
      ...context.windows,
      mount: (manifest) => context.windows.mount({ ...manifest, onClose: () => {} }),
    },
  });
}
