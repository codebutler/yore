import { expect, test } from "bun:test";
import { bindModuleWorkerFactory } from "../make-worker.ts";
import { SkiaTextRasterThread } from "./skia-text-raster-thread.ts";
const input = {
  text: "word ".repeat(1000),
  style: { size: 14 },
  width: 180,
  color: [0, 0, 0, 1],
  colors: {},
  styled: null,
  wrap: null,
};
const tile = { left: 0, top: 0, width: 180, height: 128, scale: 1 };
function fixture() {
  const workers: {
    onmessage: ((event: unknown) => void) | null;
    onerror: ((event: unknown) => void) | null;
    onmessageerror: (() => void) | null;
    messages: unknown[];
    terminated: boolean;
    postMessage(value: unknown): void;
    terminate(): void;
  }[] = [];
  const unbind = bindModuleWorkerFactory(() => {
    const worker = {
      onmessage: null,
      onerror: null,
      onmessageerror: null,
      messages: [] as unknown[],
      terminated: false,
      postMessage(value: unknown) {
        this.messages.push(value);
      },
      terminate() {
        this.terminated = true;
      },
    };
    workers.push(worker);
    return worker as unknown as Worker;
  });
  const thread = new SkiaTextRasterThread({ faces: {}, stacks: {} }, () => 10);
  return {
    thread,
    workers,
    dispose() {
      thread.dispose();
      unbind();
    },
  };
}
test("raster transport initializes lazily and returns pixels by request ID", async () => {
  const f = fixture();
  try {
    expect(f.workers).toHaveLength(0);
    const pending = f.thread.raster(input, tile, null);
    expect(f.workers[0].messages[0]).toMatchObject({ type: "init" });
    expect(f.workers[0].messages[1]).toMatchObject({ type: "raster", id: 1, input, tile });
    const result = {
      pixels: new Uint8Array(4),
      width: 1,
      height: 1,
      metrics: { width: 1, height: 1 },
      icons: [],
    };
    f.workers[0].onmessage!({ data: { id: 1, result } });
    expect(await pending).toEqual(result);
  } finally {
    f.dispose();
  }
});
for (const failure of ["load", "messageerror", "timeout", "error"] as const)
  test(`raster ${failure} retires the worker; stale events cannot kill its replacement`, async () => {
    const f = fixture();
    try {
      const pending = f.thread.raster(input, tile, null);
      const rejected = expect(pending).rejects.toThrow();
      if (failure === "load")
        f.workers[0].onmessage!({ data: { id: 1, error: "CanvasKit load failed" } });
      if (failure === "messageerror") f.workers[0].onmessageerror!();
      if (failure === "error") f.workers[0].onerror!({ message: "crashed" });
      await rejected;
      expect(f.workers[0].terminated).toBe(true);
      const next = f.thread.raster(input, tile, null);
      f.workers[0].onerror!({ message: "late" });
      expect(f.workers[1].terminated).toBe(false);
      f.thread.dispose();
      await expect(next).rejects.toThrow("disposed");
    } finally {
      f.dispose();
    }
  });
