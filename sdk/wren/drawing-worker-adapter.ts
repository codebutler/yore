/** Browser/Bun Wren factory realization; native attachments remain private. */
import type { HostWorker } from "../platform/host-worker.ts";
import { webWorker } from "../platform/web-worker.ts";
import { postSurfaceAttachment } from "../platform/drawing/post-surface-wire.ts";
import type { Request, Response } from "./worker-protocol.ts";

export function wrenDrawingWorker(raw: Worker): HostWorker<Request, Response> {
  return webWorker<Request, Response>(raw, (message, transfer) => {
    if (message.type === "surface" && message.op === "attach")
      postSurfaceAttachment(raw, message, transfer);
    else raw.postMessage(message, [...transfer]);
  });
}
