import { requiredProperty as requiredFixtureProperty } from "../std/testing/required.ts";
import { required as requireFixture } from "../std/testing/required.ts";
import { expect, test } from "bun:test";
import { postCanvasToWorker } from "./canvas-worker-bridge.ts";
import { registerBrowserWorkerSurface } from "./browser-canvas-worker-transfer.ts";
import { registerNativeWorkerSurface } from "./native/canvas-worker-transfer.ts";
import { workerFramePublisher } from "./worker-frame-publisher.ts";
import { WORKER_FRAME_PORTS } from "../std/worker-frame-protocol.ts";
import { SoftwareCanvas } from "../std/software-canvas2d.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("the Canvas bridge transfers its private frame port with the worker canvas", () => {
  const canvas = {} as OffscreenCanvas;
  const port = {} as MessagePort;
  const token = {
    type: "canvas-worker-transfer" as const,
    width: 4,
    height: 3,
    displayPaced: true,
  };
  registerBrowserWorkerSurface(token, canvas, port);
  let message: Record<string, unknown> | null = null;
  let transferables: Transferable[] | undefined;
  postCanvasToWorker(
    {
      postMessage(value, transfer) {
        message = value;
        transferables = transfer;
      },
    },
    token,
    { type: "boot" },
  );
  expect(message?.canvas).toBe(canvas);
  const framePorts = message?.[WORKER_FRAME_PORTS] as Record<string, MessagePort> | undefined;
  expect(framePorts?.canvas).toBe(port);
  expect(transferables).toEqual([canvas, port]);
});

test("native canvas descriptors are cloned while their frame ports transfer", () => {
  const token = {
    type: "canvas-worker-transfer" as const,
    width: 4,
    height: 3,
    displayPaced: true,
  };
  const surface = { type: "native-pixel-surface" as const, width: 4, height: 3 };
  const port = {} as MessagePort;
  registerNativeWorkerSurface(token, surface, port);
  let message: Record<string, unknown> | null = null;
  let transferables: Transferable[] | undefined;
  postCanvasToWorker(
    {
      postMessage(value, transfer) {
        message = value;
        transferables = transfer;
      },
    },
    token,
    { type: "boot" },
  );
  expect(message?.canvas).toBe(surface);
  expect(message?.[WORKER_FRAME_PORTS]).toEqual({ canvas: port });
  expect(transferables).toEqual([port]);
});

test("worker snapshots coalesce behind an acknowledgement and stop releases a late bitmap", async () => {
  class FakeCanvas {
    readonly testMarker = "fake offscreen canvas";
  }
  const previousCanvas = Object.getOwnPropertyDescriptor(globalThis, "OffscreenCanvas");
  const previousSnapshot = Object.getOwnPropertyDescriptor(globalThis, "createImageBitmap");
  const snapshots: Array<ReturnType<typeof deferred<ImageBitmap>>> = [];
  Object.defineProperty(globalThis, "OffscreenCanvas", {
    configurable: true,
    value: FakeCanvas,
  });
  Object.defineProperty(globalThis, "createImageBitmap", {
    configurable: true,
    value: () => {
      const snapshot = deferred<ImageBitmap>();
      snapshots.push(snapshot);
      return snapshot.promise;
    },
  });
  try {
    const sent: object[] = [];
    const port = {
      onmessage: null as ((event: MessageEvent) => void) | null,
      postMessage(message: object) {
        sent.push(message);
      },
      start() {},
      close() {},
    } as unknown as MessagePort;
    const publish = workerFramePublisher(
      { [WORKER_FRAME_PORTS]: { canvas: port } },
      "canvas",
      new FakeCanvas(),
    );
    expect(publish).not.toBeNull();
    requireFixture(publish, "worker-frame-publisher.test.ts:106: expected publish")();
    requireFixture(publish, "worker-frame-publisher.test.ts:107: expected publish")();
    expect(snapshots).toHaveLength(1);
    let closed = 0;
    const first = {
      close() {
        closed++;
      },
    } as ImageBitmap;
    snapshots[0].resolve(first);
    await Promise.resolve();
    expect(sent).toEqual([{ type: "frame", bitmap: first }]);
    requireFixture(publish, "worker-frame-publisher.test.ts:118: expected publish")();
    expect(snapshots).toHaveLength(1);
    requiredFixtureProperty(port, "onmessage", "Missing test capability: onmessage").onmessage({
      data: { type: "ack" },
    } as MessageEvent);
    expect(snapshots).toHaveLength(2);
    requiredFixtureProperty(port, "onmessage", "Missing test capability: onmessage").onmessage({
      data: { type: "stop" },
    } as MessageEvent);
    const late = {
      close() {
        closed++;
      },
    } as ImageBitmap;
    snapshots[1].resolve(late);
    await Promise.resolve();
    expect(sent).toHaveLength(1);
    expect(closed).toBe(1);
  } finally {
    if (previousCanvas) Object.defineProperty(globalThis, "OffscreenCanvas", previousCanvas);
    else Reflect.deleteProperty(globalThis, "OffscreenCanvas");
    if (previousSnapshot) Object.defineProperty(globalThis, "createImageBitmap", previousSnapshot);
    else Reflect.deleteProperty(globalThis, "createImageBitmap");
  }
});

test("native software frames copy owned pixels and coalesce until acknowledgement", () => {
  const sent: Array<{ type: string; pixels: Uint8ClampedArray }> = [];
  const transfers: Transferable[][] = [];
  const port = {
    onmessage: null as ((event: MessageEvent) => void) | null,
    postMessage(message: { type: string; pixels: Uint8ClampedArray }, transfer: Transferable[]) {
      sent.push(message);
      transfers.push(transfer);
    },
    start() {},
    close() {},
  } as unknown as MessagePort;
  const canvas = new SoftwareCanvas(1, 1);
  const paint = (red: number) => {
    const image = requireFixture(
      canvas.getContext("2d"),
      'worker-frame-publisher.test.ts:153: expected canvas.getContext("2d")',
    ).createImageData(1, 1);
    image.data.set([red, 0, 0, 255]);
    requireFixture(
      canvas.getContext("2d"),
      'worker-frame-publisher.test.ts:155: expected canvas.getContext("2d")',
    ).putImageData(image, 0, 0);
  };
  const publish = workerFramePublisher(
    { [WORKER_FRAME_PORTS]: { canvas: port } },
    "canvas",
    canvas,
  );
  paint(10);
  requireFixture(publish, "worker-frame-publisher.test.ts:164: expected publish")();
  paint(20);
  requireFixture(publish, "worker-frame-publisher.test.ts:166: expected publish")();
  expect(sent).toHaveLength(1);
  expect([...sent[0].pixels]).toEqual([10, 0, 0, 255]);
  expect(transfers[0]).toEqual([sent[0].pixels.buffer]);
  requiredFixtureProperty(port, "onmessage", "Missing test capability: onmessage").onmessage({
    data: { type: "ack" },
  } as MessageEvent);
  expect(sent).toHaveLength(2);
  expect([...sent[1].pixels]).toEqual([20, 0, 0, 255]);
  requiredFixtureProperty(port, "onmessage", "Missing test capability: onmessage").onmessage({
    data: { type: "stop" },
  } as MessageEvent);
  paint(30);
  requireFixture(publish, "worker-frame-publisher.test.ts:175: expected publish")();
  expect(sent).toHaveLength(2);
});
