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

import { test, expect } from "bun:test";
import { hostConnect, isEnabled } from "./index.ts";

test("hostConnect rejects when the network is down", async () => {
  // The module starts disabled; the seam must refuse rather than silently
  // no-op (a caller awaiting a dead socket would hang otherwise).
  expect(isEnabled()).toBe(false);
  await expect(hostConnect("10.0.2.1", 7788)).rejects.toThrow(/network is down/);
});
