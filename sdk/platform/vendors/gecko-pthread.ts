// A Gecko engine pthread, started from this bootstrap instead of the glue's
// own Blob. Under Bun: Emscripten recognises a pthread worker by
// `WorkerGlobalScope` and a name starting "em-pthread", neither of which a Bun
// worker has, and its glue refuses to run where it sees Node. Where the
// renderer takes frames over a port (browser Skia): the render thread's WebGL
// canvas is one no page shows, so each frame it presents is snapshotted here
// and sent back to the spawning worker (gecko-worker-host.ts), which forwards
// it. The spawning worker sends the name, the glue and that port; messages
// that arrive before the glue has installed its handler are replayed to it.

/* eslint-disable */
// @ts-nocheck — compatibility adapter for the vendored Gecko engine.

import { evaluateGeckoScript, prepareGeckoWorkerScope, transferable } from "./gecko-worker-host.ts";

const post = self.postMessage.bind(self);
self.postMessage = (message, transfer) => post(message, transferable(transfer));

const early: MessageEvent[] = [];
self.onmessage = (event) => void early.push(event);
self.addEventListener("message", async function boot(event) {
  if (event.data?.type !== "yore-gecko-pthread") return;
  self.removeEventListener("message", boot);
  early.length = 0;
  self.onmessage = (later) => void early.push(later);
  prepareGeckoWorkerScope(event.data.engineUrl);
  self.name = event.data.name;
  if (event.data.frames) exportFrames(event.data.frames);
  evaluateGeckoScript(await event.data.source.text(), "gecko-pthread.js");
  const handler = self.onmessage;
  for (const queued of early.splice(0)) handler?.call(self, queued);
});

/** Snapshot the render thread's WebGL canvas each time the engine presents
 *  (the glue reports a present with a geckoOnPresent message, after the frame
 *  is drawn) and send it on `port`. The drawing buffer is preserved between
 *  presents so the snapshot sees the frame, not a cleared buffer. */
function exportFrames(port: MessagePort): void {
  let canvas = null;
  const getContext = OffscreenCanvas.prototype.getContext;
  OffscreenCanvas.prototype.getContext = function (kind, attributes) {
    if (kind === "webgl2" || kind === "webgl") {
      canvas = this;
      return getContext.call(this, kind, { ...attributes, preserveDrawingBuffer: true });
    }
    return getContext.call(this, kind, attributes);
  };
  let busy = false;
  let again = false;
  const snapshot = async () => {
    if (busy) return void (again = true);
    busy = true;
    try {
      do {
        again = false;
        const bitmap = await createImageBitmap(canvas);
        port.postMessage({ type: "frame", bitmap }, [bitmap]);
      } while (again);
    } catch (error) {
      port.postMessage({ type: "error", text: String(error?.message ?? error) });
    } finally {
      busy = false;
    }
  };
  const send = self.postMessage;
  self.postMessage = (message, transfer) => {
    if (canvas && message?.handler === "geckoOnPresent") void snapshot();
    return send(message, transfer);
  };
}
