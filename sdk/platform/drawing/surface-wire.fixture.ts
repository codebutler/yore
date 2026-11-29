// A transport-only worker probe: report the actual wire received before any
// renderer runtime consumes it. It never substitutes for drawing behavior.
import type { SurfaceWireRequest } from "./surface-wire.ts";

self.addEventListener("message", (event: MessageEvent<SurfaceWireRequest>) => {
  const message = event.data;
  self.postMessage({
    op: message.op,
    surface: message.surface,
    hasTarget: "target" in message,
    canvasIsNull: message.op === "attach" && message.canvas === null,
    root: message.op === "attach" ? message.root : null,
    software: message.op === "attach" ? message.software : null,
  });
});
