import { expect, test } from "bun:test";
import { Worker } from "node:worker_threads";

test("CanvasKit rejects a WASM export handoff failure instead of leaving its initializer pending", async () => {
  const worker = new Worker(new URL("./canvaskit-failure.worker.fixture.ts", import.meta.url));
  try {
    const result = await new Promise<{ rejected: boolean; message: string }>((resolve, reject) => {
      worker.on("message", resolve);
      worker.on("error", reject);
    });
    expect(result.rejected).toBe(true);
    expect(result.message.length).toBeGreaterThan(0);
  } finally {
    await worker.terminate();
  }
});
