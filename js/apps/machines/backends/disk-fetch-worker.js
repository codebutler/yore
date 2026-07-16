// disk-fetch-worker.js — the sync→async bridge worker for the QEMU lazy-disk
// reader. QEMU's block reads are SYNCHRONOUS and must carry NO Referer
// (i.copy.sh 403s any request with one), and sync XHR can't set a referrer
// policy — so the reader thread posts a URL here and blocks on Atomics.wait
// while THIS worker runs an async fetch(no-referrer) and writes the bytes into
// shared memory, signalling completion via Atomics.notify. A separate worker
// is REQUIRED: an async fetch on the blocked reader thread could never resolve.
//
// The request carries `timeoutMs`: the fetch runs under AbortSignal.timeout, so
// a hung connection ABORTS instead of hanging the reader forever (the freeze
// this whole change fixes — before, there was no timeout anywhere and one
// stalled i.copy.sh connection parked the guest permanently). The whole body is
// wrapped so this worker ALWAYS publishes a terminal status and notifies — it
// can never leave the reader waiting.
//
// Protocol — ctl = Int32Array[2]: [0] status (0 pending, 1 ok, 2 error),
// [1] byte length. Answers "ping" with "ready" (the warmup handshake); services
// a { url, ctl, data, timeoutMs } request over the SAB with no reply message.
//
// Loaded via `new Worker(new URL("./disk-fetch-worker.js", import.meta.url))`
// from qemu-worker.js (same-origin, classic worker). Kept as its own file (not
// an inline Blob) so it's drivable in isolation by the fetch-timeout test.

self.onmessage = async (e) => {
  if (e.data === "ping") {
    self.postMessage("ready");
    return;
  }
  const { url, ctl, data, timeoutMs } = e.data;
  const c = new Int32Array(ctl);
  const d = new Uint8Array(data);
  try {
    const r = await fetch(url, {
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) throw new Error("HTTP " + r.status);
    const buf = new Uint8Array(await r.arrayBuffer());
    d.set(buf.subarray(0, Math.min(buf.length, d.length)));
    Atomics.store(c, 1, buf.length);
    Atomics.store(c, 0, 1);
  } catch {
    Atomics.store(c, 0, 2);
  }
  Atomics.notify(c, 0);
};
