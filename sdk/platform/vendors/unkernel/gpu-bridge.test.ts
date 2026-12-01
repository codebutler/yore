import { expect, test, mock } from "bun:test";
import { attachGpu } from "./gpu-bridge.ts";
test("worker coalesces changes until draw or skip and transfers the latest scanout", () => {
  const gpu = {
    scanout: { width: 10, height: 20, seq: 1 },
    drawFrame: mock(() => true),
    onFrame: () => {},
  };
  const port = { postMessage: mock(), close: mock(), onmessage: (_: unknown) => {} };
  const bitmap = {};
  const canvas = { getContext: () => ({}), transferToImageBitmap: () => bitmap };
  const make = mock(() => canvas as unknown as OffscreenCanvas);
  const stop = attachGpu(gpu as never, port as unknown as MessagePort, make);
  gpu.onFrame();
  expect(port.postMessage).toHaveBeenCalledTimes(1);
  port.onmessage({ data: { gpu: "skip" } });
  expect(make).not.toHaveBeenCalled();
  gpu.scanout.width = 40;
  gpu.onFrame();
  port.onmessage({ data: { gpu: "draw" } });
  expect(make).toHaveBeenCalledWith(40, 20);
  expect(port.postMessage).toHaveBeenLastCalledWith(
    { gpu: "frame", width: 40, height: 20, bitmap },
    [bitmap],
  );
  stop();
  expect(gpu.onFrame).toBeUndefined();
  expect(port.close).toHaveBeenCalled();
});
