// Web Worker that renders the dial-up modem audio off the main thread, so
// the ~0.9s spandsp V.34 render never janks the desktop. Loads the vendored
// spandsp WASM (the real modem stack — see vendor/spandsp-modem/SOURCE.md),
// renders dial / handshake buffers on request, and posts the Float32Array
// back (transferred, zero-copy).
//
// Protocol:
//   in : { id, what: "dial" }
//        { id, what: "handshake", seed, rounds, segMs }
//   out: { id, what, sampleRate: 8000, samples: Float32Array }
//        { id, error: "<message>" }

import createModemModule from "../../vendor/spandsp-modem/spandsp-modem.mjs";

let modPromise = null;
function getModule() {
  // print/printErr no-ops swallow spandsp's stray V.34 debug logging.
  return (modPromise ||= createModemModule({ print() {}, printErr() {} }));
}

self.onmessage = async (e) => {
  const { id, what, seed, rounds, segMs } = e.data;
  try {
    const M = await getModule();
    const lenPtr = M._malloc(4);
    const ptr =
      what === "dial"
        ? M._render_dial(lenPtr)
        : M._render_handshake(seed >>> 0, rounds, segMs, lenPtr);
    const n = M.getValue(lenPtr, "i32");
    const samples = new Float32Array(n);
    const base = ptr >> 2;
    samples.set(M.HEAPF32.subarray(base, base + n));
    M._free_buf(ptr);
    M._free(lenPtr);
    // Transfer the buffer (zero-copy) back to the main thread. This
    // project's tsconfig has no `webworker` lib, so the ambient `self` here
    // resolves to the Window overload (targetOrigin as 2nd arg) instead of
    // the worker-global one (transfer list as 2nd arg) — narrow to the
    // shape we actually call through rather than casting to `any`.
    const worker = self as unknown as {
      postMessage(message: unknown, transfer: Transferable[]): void;
    };
    worker.postMessage({ id, what, sampleRate: 8000, samples }, [samples.buffer]);
  } catch (err) {
    const message = err instanceof Error ? err.message : err;
    self.postMessage({ id, error: String(message) });
  }
};
