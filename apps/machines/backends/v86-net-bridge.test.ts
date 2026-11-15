// Bridge between a worker-resident v86 guest NIC and the host-side vnet, tested
// against a REAL createV86NetworkStream — no browser, no guest, no emulator.
// Verifies both directions of the postMessage plumbing the off-main-thread
// merge introduced (PR #314 × main's vnet feature):
//   guest→host  worker "net-send"  → deliver() → stream.readable
//   host→guest  stream.writable    → bus.send  → worker "net-recv"
import { expect, test } from "bun:test";
import { createNetBridge } from "./v86-net-bridge.ts";
import { createV86NetworkStream } from "../../../vendor/tcpip/tcpip.mjs";

// The one message shape createNetBridge ever posts to its worker (see
// v86-net-bridge.ts's "net-recv" send) — narrow at the read site rather than
// typing postMessage itself to it, so fakeWorker still structurally matches
// createNetBridge's generic `{ postMessage: (m: unknown) => void }` worker.
interface PostedNetMessage {
  type: string;
  frame: Uint8Array;
}

function fakeWorker() {
  const posted: PostedNetMessage[] = [];
  return {
    posted,
    postMessage: (message: unknown) => {
      if (
        message === null ||
        typeof message !== "object" ||
        !("type" in message) ||
        message.type !== "net-recv" ||
        !("frame" in message) ||
        !(message.frame instanceof Uint8Array)
      ) {
        throw new Error("Unexpected worker network message");
      }
      posted.push({ type: message.type, frame: message.frame });
    },
  };
}

test("guest→host: a worker net-send frame surfaces on the network stream's readable", async () => {
  const worker = fakeWorker();
  const bridge = createNetBridge(worker);
  // createV86NetworkStream wires its readable to add_listener("net0-send").
  const stream = createV86NetworkStream(bridge.netShim);
  const reader = stream.readable.getReader();

  const frame = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
  bridge.deliver(frame);

  const readResult: unknown = await reader.read();
  if (
    readResult === null ||
    typeof readResult !== "object" ||
    !("done" in readResult) ||
    typeof readResult.done !== "boolean" ||
    !("value" in readResult)
  ) {
    throw new Error("Network stream returned an invalid read result");
  }
  const { value, done } = readResult;
  expect(done).toBe(false);
  if (done) throw new Error("Network stream ended before delivering the frame");
  const receivedFrame: unknown = value;
  expect(receivedFrame).toBeInstanceOf(Uint8Array);
  if (!(receivedFrame instanceof Uint8Array))
    throw new Error("Network stream returned a non-byte frame");
  expect(Array.from(receivedFrame)).toEqual([0xde, 0xad, 0xbe, 0xef]);
});

test("host→guest: writing to the stream posts a net-recv message to the worker", async () => {
  const worker = fakeWorker();
  const bridge = createNetBridge(worker);
  const stream = createV86NetworkStream(bridge.netShim);

  const frame = new Uint8Array([1, 2, 3]);
  const writer = stream.writable.getWriter();
  await writer.write(frame);

  expect(worker.posted).toHaveLength(1);
  expect(worker.posted[0].type).toBe("net-recv");
  expect(Array.from(worker.posted[0].frame)).toEqual([1, 2, 3]);
});

test("deliver() before the stream is attached is a no-op (no crash, no listener yet)", () => {
  const worker = fakeWorker();
  const bridge = createNetBridge(worker);
  // No createV86NetworkStream call → add_listener never ran → onNetSend null.
  expect(() => {
    bridge.deliver(new Uint8Array([0]));
  }).not.toThrow();
  expect(worker.posted).toHaveLength(0);
});

test("the shim only reacts to the two bus channels it bridges", () => {
  const worker = fakeWorker();
  const bridge = createNetBridge(worker);
  // Unrelated bus traffic (e.g. a stray channel) must not post to the worker.
  bridge.netShim.bus.send("some-other-channel", new Uint8Array([9]));
  expect(worker.posted).toHaveLength(0);
});

test("onTraffic fires for guest→host and host→guest frames", async () => {
  const worker = fakeWorker();
  let hits = 0;
  const bridge = createNetBridge(worker, () => {
    hits++;
  });
  const stream = createV86NetworkStream(bridge.netShim);

  bridge.deliver(new Uint8Array([1]));
  expect(hits).toBe(1);

  const writer = stream.writable.getWriter();
  await writer.write(new Uint8Array([2]));
  expect(hits).toBe(2);
});
