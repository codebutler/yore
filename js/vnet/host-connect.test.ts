// host-connect.test.ts — coverage for the vnet host-socket seam's wiring that
// needs the heavy singleton module (kept apart from host-socket.test.ts's pure
// leaf coverage of classifyDest + adaptByteStream).
//
// What is NOT here: a live LAN round-trip (enable() → hostConnect("10.0.2.1") →
// a gateway service). tcpip.js constructs its TCP connection's readable via
// Node's `newReadableStreamFromStreamReadable` interop, which bun's node-stream
// polyfill doesn't provide (the browser's NATIVE web streams have no such gap),
// so the connect throws under bun even though it works in the app. That path is
// verified in the browser / on the PR preview deploy, same as the off-LAN Wisp
// half (which needs a real relay). The routing decision and the byte-stream
// adaptation it feeds are both covered headless in host-socket.test.ts.

import { test, expect, beforeAll } from "bun:test";
import type * as Vnet from "./index.ts";

// The vendored-bundle node-loader dodge (identical to pool-exhaustion.test.ts /
// tap-pool.test.ts): index.ts statically imports vendor/tcpip/tcpip.mjs, which
// picks its Node-vs-browser code path off `process.versions.node`. Under bun
// that's set, so a naked import loads tcpip in NODE mode — and because the
// bundle is a module singleton, that poisons the browser-mode real-stack tests
// (services/tap-pool/wan0) that run later in the same process. Deleting the key
// before the (dynamic, never top-level) import keeps tcpip in browser mode.
let vnet: typeof Vnet;
beforeAll(async () => {
  const desc = Object.getOwnPropertyDescriptor(process.versions, "node");
  delete (process.versions as { node?: string }).node;
  try {
    vnet = await import("./index.ts");
  } finally {
    if (desc) Object.defineProperty(process.versions, "node", desc);
  }
});

test("hostConnect rejects when the network is down", async () => {
  // The module starts disabled; the seam must refuse rather than silently
  // no-op (a caller awaiting a dead socket would hang otherwise).
  expect(vnet.isEnabled()).toBe(false);
  await expect(vnet.hostConnect("10.0.2.1", 7788)).rejects.toThrow(/network is down/);
});
