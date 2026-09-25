// @ts-nocheck
// #434 — tap-pool exhaustion: a port added past POOL_SIZE must queue (waiting)
// instead of silently getting no network, surface that in getStatus().ports,
// and attach automatically when a slot frees. Drives the REAL vnet service
// (sdk/system/vnet.js) against the real tcpip.js stack; localStorage/DOM are
// absent under bun and every touch point is already guarded, and the
// guest-services attach inside enable() fails soft (console.warn) — the LAN
// itself must still come up.
import { test, expect, beforeAll, afterEach } from "bun:test";

let vnet;
beforeAll(async () => {
  // Same vendored-bundle node-loader dodge as tap-pool.test.js — index.js
  // statically imports vendor/tcpip/tcpip.mjs, so the dodge must wrap the
  // import of index.js itself.
  const desc = Object.getOwnPropertyDescriptor(process.versions, "node");
  delete process.versions.node;
  try {
    vnet = await import("../../vnet.ts");
  } finally {
    if (desc) Object.defineProperty(process.versions, "node", desc);
  }
});

afterEach(async () => {
  try {
    await vnet?.disable?.({ persist: false });
  } catch {
    /* ignore */
  }
  try {
    const { resetGuestServicesForTests } = await import("./guest-services.ts");
    await resetGuestServicesForTests();
  } catch {
    /* guest-services may be unloadable headless */
  }
});

/** Minimal guest frame stream (never sends; just a valid stream pair). */
function makeStream() {
  return {
    readable: new ReadableStream({ start() {} }),
    writable: new WritableStream({ write() {} }),
  };
}

test("9th port waits for a slot and attaches when one frees", async () => {
  await vnet.enable({ persist: false });

  const handles = [];
  for (let i = 0; i < 9; i++) handles.push(vnet.addPort(makeStream()));

  let ports = vnet.getStatus().ports;
  expect(ports.length).toBe(9);
  const attached = ports.filter((p) => p.attached);
  const waiting = ports.filter((p) => p.waiting);
  expect(attached.length).toBe(8);
  expect(waiting.length).toBe(1);
  // The overflow port is the last one added (FIFO pool assignment).
  expect(waiting[0].id).toBe(handles[8].id);
  expect(waiting[0].attached).toBe(false);

  // Free a slot → the waiting port must attach automatically.
  handles[0].detach();
  ports = vnet.getStatus().ports;
  expect(ports.length).toBe(8);
  const nowNinth = ports.find((p) => p.id === handles[8].id);
  expect(nowNinth.attached).toBe(true);
  expect(nowNinth.waiting).toBe(false);

  for (const h of handles.slice(1)) h.detach();
  expect(vnet.getStatus().ports.length).toBe(0);
  await vnet.disable({ persist: false });
});
