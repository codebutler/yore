import { expect, test } from "bun:test";
import { Worker } from "node:worker_threads";

test("engine modules import and CanvasKit draws without runtime JavaScript generation", async () => {
  // Use the host constructor directly: parallel SDK tests can replace the
  // global Worker with their own service doubles.
  const worker = new Worker(new URL("./engine-modules.worker.fixture.ts", import.meta.url));
  try {
    const result = await new Promise((resolve, reject) => {
      worker.on("message", resolve);
      worker.on("error", reject);
    });
    expect(result).toEqual({
      factories: true,
      v86: "function",
      ruffle: "function",
      pixel: [12, 34, 56, 255],
      v86Ready: true,
    });
  } finally {
    await worker.terminate();
  }
}, 30_000);
