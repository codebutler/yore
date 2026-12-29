import { expect, test, mock } from "bun:test";
import { attachGpuWindow } from "./unkernel-gpu.ts";
import {
  canvasWorkerBitmapSink,
  registerCanvasWorkerBinding,
} from "../../../platform/canvas-worker-bridge.ts";
import type { GpuMessage } from "../../../platform/vendors/unkernel/gpu-bridge.ts";

test("presentation paces draws, resizes frames, and remounts after close", async () => {
  let close = () => {},
    tick = () => {},
    due = () => {};
  const cancel = mock(),
    forwarded = mock(),
    disposed = mock(),
    committed = mock();
  const framePort = {
    postMessage: forwarded,
    close: mock(),
    start: mock(),
    onmessage: (_: unknown) => {},
  };
  const surface = {
    transfer(width: number, height: number, callback: () => void) {
      due = callback;
      const token = { type: "canvas-worker-transfer" as const, width, height, displayPaced: true };
      registerCanvasWorkerBinding(token, {
        surface: {},
        transferables: [],
        framePort: framePort as unknown as MessagePort,
      });
      return token;
    },
    dispose: disposed,
    committed,
    setBacking: mock(),
  };
  const host = {
    mountToplevel: mock(() => Promise.resolve({ surface, window: {} })),
    isPresented: () => true,
    isFrontmostAt: () => false,
    setCloseAction: (_: unknown, action: () => void) => {
      close = action;
    },
    close: mock(),
    setBodySize: mock(),
    presentationFrame: (fn: () => void) => {
      tick = fn;
      return cancel;
    },
  };
  const port = {
    postMessage: mock(),
    close: mock(),
    onmessage: (_: { data: GpuMessage }) => Promise.resolve(),
  };
  const stop = attachGpuWindow(port as unknown as MessagePort, host as never);
  const dirty = (width = 30) => port.onmessage({ data: { gpu: "dirty", width, height: 20 } });
  const bitmap = (width: number) => ({ width, height: 20, close: mock() });
  const frame = (b: ReturnType<typeof bitmap>) =>
    port.onmessage({
      data: { gpu: "frame", bitmap: b as unknown as ImageBitmap, width: b.width, height: b.height },
    });
  await dirty();
  expect(forwarded).not.toHaveBeenCalled();
  tick();
  expect(port.postMessage).toHaveBeenLastCalledWith({ gpu: "draw" });
  const first = bitmap(30);
  await frame(first);
  expect(committed).toHaveBeenCalledTimes(1);
  framePort.onmessage({ data: { type: "ack" } });
  await dirty(40);
  tick();
  expect(port.postMessage).toHaveBeenCalledTimes(1);
  due();
  tick();
  expect(port.postMessage).toHaveBeenCalledTimes(2);
  const resized = bitmap(42);
  await frame(resized);
  expect(host.setBodySize).toHaveBeenLastCalledWith({}, 42, 20);
  expect(forwarded).toHaveBeenLastCalledWith(
    { type: "frame", width: 42, height: 20, bitmap: resized },
    [resized],
  );
  // The renderer still owns the previous transfer. Its unacknowledged
  // successor remains on the page until the window disappears.
  await dirty();
  due();
  tick();
  const waiting = bitmap(30);
  await frame(waiting);
  await dirty();
  close();
  expect(waiting.close).toHaveBeenCalledTimes(1);
  expect(cancel).toHaveBeenCalled();
  expect(port.close).not.toHaveBeenCalled();
  expect(port.postMessage).toHaveBeenLastCalledWith({ gpu: "skip" });
  await dirty();
  expect(host.mountToplevel).toHaveBeenCalledTimes(2);
  tick();
  close();
  const dropped = bitmap(30);
  await frame(dropped);
  expect(dropped.close).toHaveBeenCalledTimes(1);
  await dirty();
  expect(host.mountToplevel).toHaveBeenCalledTimes(3);
  stop();
  expect(disposed).toHaveBeenCalledTimes(3);
  expect(port.close).toHaveBeenCalled();
});

test("due arriving before frame completes is not lost on frame arrival", async () => {
  let tick = () => {};
  let due = () => {};
  const framePort = {
    postMessage: mock(),
    close: mock(),
    start: mock(),
    onmessage: (_: unknown) => {},
  };
  const surface = {
    transfer(width: number, height: number, callback: () => void) {
      due = callback;
      const token = { type: "canvas-worker-transfer" as const, width, height, displayPaced: true };
      registerCanvasWorkerBinding(token, {
        surface: {},
        transferables: [],
        framePort: framePort as unknown as MessagePort,
      });
      return token;
    },
    dispose: mock(),
    committed: mock(),
    setBacking: mock(),
  };
  const host = {
    mountToplevel: mock(() => Promise.resolve({ surface, window: {} })),
    isPresented: () => true,
    isFrontmostAt: () => false,
    setCloseAction: mock(),
    close: mock(),
    setBodySize: mock(),
    presentationFrame: (fn: () => void) => {
      tick = fn;
      return mock();
    },
  };
  const port = {
    postMessage: mock(),
    close: mock(),
    onmessage: (_: { data: GpuMessage }) => Promise.resolve(),
  };
  const stop = attachGpuWindow(port as unknown as MessagePort, host as never);
  try {
    await port.onmessage({ data: { gpu: "dirty", width: 20, height: 10 } });
    tick(); // consumes initial due and sends draw #1
    expect(port.postMessage).toHaveBeenCalledTimes(1);
    // Compositor signals next frame due while draw #1 is still in flight
    due();
    const b1 = { width: 20, height: 10, close: mock() } as unknown as ImageBitmap;
    await port.onmessage({ data: { gpu: "frame", width: 20, height: 10, bitmap: b1 } });
    // Second dirty should immediately draw on next tick because due was preserved
    await port.onmessage({ data: { gpu: "dirty", width: 20, height: 10 } });
    tick();
    expect(port.postMessage).toHaveBeenCalledTimes(2);
  } finally {
    stop();
  }
});

test("OffscreenCanvas fallback sink draws, resizes, closes bitmap even on throw, and rejects missing 2D context", () => {
  const drawImage = mock();
  const canvas = {
    width: 10,
    height: 10,
    getContext: mock((kind: string) => (kind === "2d" ? { drawImage } : null)),
  };
  const token = {
    type: "canvas-worker-transfer" as const,
    width: 10,
    height: 10,
    displayPaced: false,
  };
  registerCanvasWorkerBinding(token, { surface: canvas, transferables: [] });
  const sink = canvasWorkerBitmapSink(token);

  const b1 = { width: 32, height: 24, close: mock() };
  sink.present(b1 as unknown as ImageBitmap);
  expect(canvas.width).toBe(32);
  expect(canvas.height).toBe(24);
  expect(drawImage).toHaveBeenCalledWith(b1, 0, 0);
  expect(b1.close).toHaveBeenCalledTimes(1);

  drawImage.mockImplementationOnce(() => {
    throw new Error("draw failed");
  });
  const b2 = { width: 32, height: 24, close: mock() };
  expect(() => {
    sink.present(b2 as unknown as ImageBitmap);
  }).toThrow("draw failed");
  expect(b2.close).toHaveBeenCalledTimes(1);

  const broken = {
    type: "canvas-worker-transfer" as const,
    width: 10,
    height: 10,
    displayPaced: false,
  };
  registerCanvasWorkerBinding(broken, {
    surface: { width: 10, height: 10, getContext: () => null },
    transferables: [],
  });
  expect(() => canvasWorkerBitmapSink(broken)).toThrow("Missing GPU presentation context");
});
