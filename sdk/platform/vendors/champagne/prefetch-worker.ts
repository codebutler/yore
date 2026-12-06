// Fetches every piece of Champagne's root image into its origin-private
// cache and stops, without running the guest (the launcher's prefetchOnly):
// "Make Available Offline" for the champagne-root package.

import createChampagne from "../../../../vendor/champagne/champagne-browser.mjs";
import type { HostMessage } from "../../../../vendor/champagne/champagne-browser.mjs";

interface PrefetchRequest {
  readonly url: string;
  readonly cache: string;
}

// The worker's global scope, as much of it as this file uses.
interface WorkerScope {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<PrefetchRequest>) => void) | null;
}
const scope = self as unknown as WorkerScope;
scope.onmessage = (event: MessageEvent<PrefetchRequest>) => {
  const { url, cache } = event.data;
  const post = (message: HostMessage): void => {
    if (message.type === "progress" || message.type === "exit" || message.type === "stderr")
      scope.postMessage(
        message.type === "exit" ? { type: "exit", status: message.status } : message,
      );
  };
  createChampagne({
    champagne: {
      root: url,
      rootFormat: "pieces",
      rootCache: cache,
      prefetch: null,
      prefetchOnly: true,
      post,
    },
    arguments: [],
  }).catch((error: unknown) => {
    scope.postMessage({ type: "exit", status: 1, error: String(error) });
  });
};
