// Worker composition root: rendering dependencies belong here, outside the
// program's semantic GUI graph. Queue requests until its module has loaded.
import { bindPainterWorkerRuntime } from "./painter-worker-service.ts";
import { servePainterWorker } from "./painter-worker-runtime.ts";

bindPainterWorkerRuntime(servePainterWorker);
const pending: MessageEvent<unknown>[] = [];
let started = false;
const boot = (event: MessageEvent<unknown>) => {
  const data = event.data;
  if (
    typeof data !== "object" ||
    data === null ||
    !("type" in data) ||
    data.type !== "painter-worker-init" ||
    started
  ) {
    pending.push(event);
    return;
  }
  if (!("url" in data) || typeof data.url !== "string")
    throw new TypeError("Painter worker init has no module URL");
  started = true;
  void import(/* @vite-ignore */ data.url)
    .then(() => {
      const handler = self.onmessage;
      if (!handler || handler === boot) throw new Error("Painter worker installed no handler");
      for (const message of pending.splice(0)) handler.call(self, message);
    })
    .catch((error: unknown) => {
      // Preserve a direct module worker's startup-error path: its owner
      // retires the thread, releases frame pacing, and rejects pending reads.
      queueMicrotask(() => {
        throw error;
      });
    });
};
self.onmessage = boot;
