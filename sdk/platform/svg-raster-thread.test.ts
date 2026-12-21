import { expect, test } from "bun:test";
import type { HostWorker } from "./host-worker.ts";
import {
  createSvgRasterThread,
  type SvgRasterReply,
  type SvgRasterRequest,
} from "./svg-raster-thread.ts";

type Fake = HostWorker<SvgRasterRequest, SvgRasterReply> & {
  readonly sent: SvgRasterRequest[];
  terminated: boolean;
  answer(reply: SvgRasterReply): void;
  fail(error: unknown): void;
};

function fakeWorker(): Fake {
  let message: (reply: SvgRasterReply) => void = () => {};
  let error: (error: unknown) => void = () => {};
  const fake: Fake = {
    sent: [],
    terminated: false,
    postMessage(value) {
      fake.sent.push(value);
    },
    onMessage(listener) {
      message = listener;
      return () => {};
    },
    onError(listener) {
      error = listener;
      return () => {};
    },
    onExit: () => () => {},
    terminate() {
      fake.terminated = true;
      return Promise.resolve();
    },
    answer: (reply) => {
      message(reply);
    },
    fail: (value) => {
      error(value);
    },
  };
  return fake;
}

function draws(worker: Fake): number[] {
  return worker.sent.flatMap((request) => (request.type === "draw" ? [request.id] : []));
}

const svg = new TextEncoder().encode("<svg/>");

test("a request goes to a worker opened on the library and resolves with its pixels", async () => {
  const workers: Fake[] = [];
  const thread = createSvgRasterThread(() => {
    const worker = fakeWorker();
    workers.push(worker);
    return worker;
  }, "/lib/skia.dylib");
  expect(workers).toHaveLength(0);
  const pixels = thread.rasterize(svg);
  expect(workers).toHaveLength(1);
  const [worker] = workers as [Fake];
  expect(worker.sent[0]).toEqual({ type: "open", library: "/lib/skia.dylib" });
  const request = worker.sent[1];
  if (request?.type !== "draw") throw new Error("expected a draw request");
  // The caller keeps its bytes: the worker gets a copy.
  expect(new Uint8Array(request.bytes)).toEqual(svg);
  expect(request.bytes).not.toBe(svg.buffer);
  worker.answer({ id: request.id, width: 1, height: 1, data: new ArrayBuffer(4), ms: 0.1 });
  expect(await pixels).toEqual({ width: 1, height: 1, data: new Uint8ClampedArray(4) });
  await thread.dispose();
  expect(worker.terminated).toBe(true);
  expect(thread.rasterize(svg)).rejects.toThrow("disposed");
});

test("requests are shared between two workers", async () => {
  const workers: Fake[] = [];
  const thread = createSvgRasterThread(() => {
    const worker = fakeWorker();
    workers.push(worker);
    return worker;
  }, "lib");
  const all = [0, 1, 2, 3].map(() => thread.rasterize(svg));
  expect(workers).toHaveLength(2);
  expect(workers.map((worker) => draws(worker).length)).toEqual([2, 2]);
  for (const worker of workers)
    for (const id of draws(worker))
      worker.answer({ id, width: id, height: 1, data: new ArrayBuffer(4), ms: 0 });
  expect((await Promise.all(all)).map((pixels) => pixels.width).sort((a, b) => a - b)).toEqual([
    1, 2, 3, 4,
  ]);
  await thread.dispose();
});

test("a worker's error answer rejects only its request", async () => {
  const workers: Fake[] = [];
  const thread = createSvgRasterThread(() => {
    const worker = fakeWorker();
    workers.push(worker);
    return worker;
  }, "lib");
  const bad = thread.rasterize(svg);
  const [worker] = workers as [Fake];
  worker.answer({ id: draws(worker)[0] ?? 0, error: "Invalid SVG image" });
  expect(bad).rejects.toThrow("Invalid SVG image");
  expect(worker.terminated).toBe(false);
  await thread.dispose();
});

test("a failed worker rejects everything in flight and the next request starts afresh", async () => {
  const workers: Fake[] = [];
  const thread = createSvgRasterThread(() => {
    const worker = fakeWorker();
    workers.push(worker);
    return worker;
  }, "lib");
  const first = thread.rasterize(svg);
  const second = thread.rasterize(svg);
  expect(workers).toHaveLength(2);
  (workers[0] as Fake).fail(new Error("crashed"));
  expect(first).rejects.toThrow("crashed");
  expect(second).rejects.toThrow("crashed");
  await Promise.resolve();
  expect(workers.map((worker) => worker.terminated)).toEqual([true, true]);
  const again = thread.rasterize(svg);
  expect(workers).toHaveLength(3);
  const fresh = workers[2] as Fake;
  fresh.answer({ id: draws(fresh)[0] ?? 0, width: 2, height: 2, data: new ArrayBuffer(16), ms: 0 });
  expect((await again).width).toBe(2);
  await thread.dispose();
});

test("an aborted request rejects at once and its late answer is dropped", async () => {
  const workers: Fake[] = [];
  const thread = createSvgRasterThread(() => {
    const worker = fakeWorker();
    workers.push(worker);
    return worker;
  }, "lib");
  const before = new AbortController();
  before.abort(new Error("gone"));
  expect(thread.rasterize(svg, before.signal)).rejects.toThrow("gone");
  expect(workers).toHaveLength(0);
  const during = new AbortController();
  const pixels = thread.rasterize(svg, during.signal);
  during.abort(new Error("left"));
  expect(pixels).rejects.toThrow("left");
  const [worker] = workers as [Fake];
  worker.answer({
    id: draws(worker)[0] ?? 0,
    width: 1,
    height: 1,
    data: new ArrayBuffer(4),
    ms: 0,
  });
  await thread.dispose();
});
