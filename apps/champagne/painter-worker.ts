// The painter worker: draws the guest's windows into the canvases the page
// transfers, one per window, with the fork's display painter. The engine
// worker posts window updates straight to it over a MessageChannel, so guest
// pixels never pass through the page's main thread (the #859 lesson,
// .claude/rules/freeze-diagnosis.md). The guest is push-driven: each frame
// it draws is committed once (.claude/rules/workers.md), never paced.

import { createPainter, type DisplayMessage } from "../../vendor/champagne/display-painter.mjs";
import { workerFramePublisher } from "../../sdk/lib/worker-frame-publisher.ts";
import type { PainterInbound, PainterOutbound } from "./protocol.ts";

// The worker's global scope, as much of it as this file uses.
interface WorkerScope {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<PainterInbound & { canvas?: OffscreenCanvas }>) => void) | null;
}
const scope = self as unknown as WorkerScope;
const post = (message: PainterOutbound): void => {
  scope.postMessage(message);
};
// Per window: forwards a drawn frame to a compositing renderer (null when the
// browser presents the canvas itself).
const publishers = new Map<number, (() => void) | null>();

const painter = createPainter({
  window: (info) => {
    post({ type: "window", info });
  },
  close: (id) => {
    publishers.delete(id);
    post({ type: "close", id });
  },
  drawn: (id, width, height) => {
    publishers.get(id)?.();
    post({ type: "frame", id, width, height });
  },
});

scope.onmessage = (event: MessageEvent<PainterInbound & { canvas?: OffscreenCanvas }>) => {
  const message = event.data;
  if (message.type === "port") {
    message.port.onmessage = (e: MessageEvent<DisplayMessage>) => {
      painter.message(e.data);
    };
  } else if (message.type === "attach") {
    const canvas = message.canvas;
    if (!canvas) return;
    publishers.set(
      message.id,
      message.displayPaced ? workerFramePublisher(message, "canvas", canvas) : null,
    );
    painter.attach(message.id, canvas);
  } else {
    publishers.delete(message.id);
    painter.detach(message.id);
  }
};
