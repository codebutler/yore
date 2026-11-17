// Bridge between a worker-resident v86 UART and a host byte channel — the
// qemu-guest-agent transport (#436). Same postMessage plumbing shape as
// v86-net-bridge.test.js, plus an end-to-end check that the QGA client
// actually drives a scripted agent through it.
import { expect, test } from "bun:test";
import { createSerialBridge, createVirtioSerialBridge } from "./v86-serial-bridge.ts";
import { createQgaClient } from "../guest-agent/qga.ts";

// The one message shape createSerialBridge ever posts to its worker (see
// v86-serial-bridge.ts's "serial-in" send) — narrow at the read site rather
// than typing postMessage itself to it, so fakeWorker still structurally
// matches createSerialBridge's generic
// `{ postMessage: (m: unknown, t?: Transferable[]) => void }` worker.
interface PostedSerialMessage {
  type: string;
  uart: number;
  data: Uint8Array;
}

function fakeWorker() {
  const posted: PostedSerialMessage[] = [];
  return {
    posted,
    postMessage: (message: unknown) => {
      if (
        message === null ||
        typeof message !== "object" ||
        !("type" in message) ||
        message.type !== "serial-in" ||
        !("uart" in message) ||
        typeof message.uart !== "number" ||
        !("data" in message) ||
        !(message.data instanceof Uint8Array)
      ) {
        throw new Error("Unexpected worker serial message");
      }
      posted.push({ type: message.type, uart: message.uart, data: message.data });
    },
  };
}

test("host→guest: channel.write posts a serial-in message with the uart", () => {
  const worker = fakeWorker();
  const bridge = createSerialBridge(worker, 1);
  bridge.channel.write(new Uint8Array([0x7b, 0x7d, 0x0a]));
  expect(worker.posted).toHaveLength(1);
  expect(worker.posted[0].type).toBe("serial-in");
  expect(worker.posted[0].uart).toBe(1);
  expect(Array.from(worker.posted[0].data)).toEqual([0x7b, 0x7d, 0x0a]);
});

test("guest→host: deliver() reaches the channel's onData; no-op before it's set", () => {
  const bridge = createSerialBridge(fakeWorker(), 1);
  expect(() => {
    bridge.deliver(new Uint8Array([1]));
  }).not.toThrow();
  const got: (Iterable<unknown> | ArrayLike<unknown>)[] = [];
  bridge.channel.onData((b) => got.push(b));
  bridge.deliver(new Uint8Array([4, 5]));
  expect(got).toHaveLength(1);
  expect(Array.from(got[0])).toEqual([4, 5]);
});

test("the QGA client round-trips through the bridge", async () => {
  const worker = fakeWorker();
  const bridge = createSerialBridge(worker, 1);
  const qga = createQgaClient(bridge.channel);
  const p = qga.ping();
  await new Promise((r) => setTimeout(r, 0));
  // The request went out as serial-in bytes…
  const sent = new TextDecoder().decode(worker.posted[0].data);
  expect(JSON.parse(sent)).toEqual({ execute: "guest-ping" });
  // …and the agent's reply comes back through deliver().
  bridge.deliver(new TextEncoder().encode('{"return": {}}\n'));
  await p;
  qga.dispose();
});

// ── createVirtioSerialBridge — the named virtio-serial port (#642) ───────────
// Same surface as the UART bridge but keyed by virtio port index and using the
// vserial-in/vserial-out worker messages.

interface PostedVSerialMessage {
  type: string;
  port: number;
  data: Uint8Array;
}

function fakeVWorker() {
  const posted: PostedVSerialMessage[] = [];
  return { posted, postMessage: (m: unknown) => posted.push(m as PostedVSerialMessage) };
}

test("virtio host→guest: channel.write posts a vserial-in message with the port", () => {
  const worker = fakeVWorker();
  const bridge = createVirtioSerialBridge(worker, 1);
  bridge.channel.write(new Uint8Array([0x7b, 0x7d, 0x0a]));
  expect(worker.posted).toHaveLength(1);
  expect(worker.posted[0].type).toBe("vserial-in");
  expect(worker.posted[0].port).toBe(1);
  expect(Array.from(worker.posted[0].data)).toEqual([0x7b, 0x7d, 0x0a]);
});

test("virtio guest→host: deliver() reaches onData; no-op before it's set", () => {
  const bridge = createVirtioSerialBridge(fakeVWorker(), 1);
  expect(() => {
    bridge.deliver(new Uint8Array([1]));
  }).not.toThrow();
  const got: (Iterable<unknown> | ArrayLike<unknown>)[] = [];
  bridge.channel.onData((b) => got.push(b));
  bridge.deliver(new Uint8Array([4, 5]));
  expect(got).toHaveLength(1);
  expect(Array.from(got[0])).toEqual([4, 5]);
});

test("the QGA client round-trips through the virtio-serial bridge unchanged", async () => {
  const worker = fakeVWorker();
  const bridge = createVirtioSerialBridge(worker, 1);
  const qga = createQgaClient(bridge.channel);
  const p = qga.ping();
  await new Promise((r) => setTimeout(r, 0));
  const sent = new TextDecoder().decode(worker.posted[0].data);
  expect(JSON.parse(sent)).toEqual({ execute: "guest-ping" });
  bridge.deliver(new TextEncoder().encode('{"return": {}}\n'));
  await p;
  qga.dispose();
});
