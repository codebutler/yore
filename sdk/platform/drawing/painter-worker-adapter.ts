/** Browser/Bun painter factory realization, including native attachments. */
import type { HostWorker } from "../host-worker.ts";
import { webWorker } from "../web-worker.ts";
import { postSurfaceAttachment } from "./post-surface-wire.ts";
import type { PainterWorkerInput } from "./painter-worker-factory.ts";
import type { PainterWorkerResponse } from "./painter-worker-protocol.ts";

export function painterDrawingWorker(
  raw: Worker,
): HostWorker<PainterWorkerInput, PainterWorkerResponse> {
  return webWorker<PainterWorkerInput, PainterWorkerResponse>(raw, (message, transfer) => {
    if (message.type === "surface" && message.op === "attach")
      postSurfaceAttachment(raw, message, transfer);
    else raw.postMessage(message, [...transfer]);
  });
}
