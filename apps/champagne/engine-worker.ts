// The engine worker: runs the vendored launcher (vendor/champagne) until the
// guest exits. The launcher blocks this worker in its kernel loop, so after
// the boot message nothing more arrives here: input comes through the ring
// in shared memory and window updates leave on the painter's port, both
// handled inside the launcher (the fork's docs/browser-display.md).

import createChampagne from "../../vendor/champagne/champagne-browser.mjs";
import type { EngineBoot, EngineMessage } from "./protocol.ts";

// The worker's global scope, as much of it as this file uses.
interface WorkerScope {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<EngineBoot>) => void) | null;
}
const scope = self as unknown as WorkerScope;

function post(message: EngineMessage, transfer?: Transferable[]): void {
  if (transfer) {
    scope.postMessage(message, transfer);
    return;
  }
  const files = message.type === "exit" ? Object.values(message.files).map((b) => b.buffer) : [];
  scope.postMessage(message, files);
}

scope.onmessage = (event: MessageEvent<EngineBoot>) => {
  const boot = event.data;
  scope.onmessage = null;
  createChampagne({
    champagne: {
      root: boot.root,
      rootFormat: "pieces",
      rootCache: boot.rootCache,
      ...(boot.prefetch !== undefined ? { prefetch: boot.prefetch } : {}),
      prefetchOnly: boot.prefetchOnly ?? false,
      seed: boot.seed,
      persist: "embedder",
      env: boot.env,
      overlay: boot.overlay,
      display:
        boot.port && boot.input
          ? { port: boot.port, input: boot.input, width: boot.width, height: boot.height }
          : undefined,
      ...(boot.volumes ? { volumes: boot.volumes } : {}),
      post,
    },
    arguments: boot.arguments,
  }).catch((error: unknown) => {
    if (error instanceof Error && error.name === "ExitStatus") return;
    post({
      type: "stderr",
      text: `champagne: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
    });
    post({ type: "exit", status: 126, files: {} });
  });
};
