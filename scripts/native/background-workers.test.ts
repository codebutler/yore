import { expect, test } from "bun:test";
import { bindWorkerHost } from "../../sdk/platform/worker-host.ts";
import { nativeWorkerHost } from "../../sdk/platform/native/worker-host.ts";
import { sha256Hex, verifyBlob } from "../../sdk/system/packages/internal/verify.ts";
import { applyLinuxStateBaseline } from "../../sdk/lib/linux/internal/state-baseline.ts";
import { packDiskOverlay } from "../../sdk/lib/emulator/disk-overlay.ts";

/** Observe real worker replies, so a correct result from an in-thread fallback
 * cannot pass these tests. Use the exact factory bound by startNativeDesktop. */
function observeNativeWorkers() {
  const threads: number[] = [];
  const replies: string[] = [];
  const closed: Promise<void>[] = [];
  const release = bindWorkerHost({
    createModuleWorker(url) {
      const worker = nativeWorkerHost.createModuleWorker(url);
      threads.push(worker.threadId);
      worker.addEventListener("message", (event) => replies.push(event.data.type));
      closed.push(new Promise((resolve) => worker.addEventListener("close", () => resolve())));
      return worker;
    },
  });
  return {
    threads,
    replies,
    async dispose() {
      release();
      await Promise.all(closed);
    },
  };
}

test("native disc verification hashes in a real Bun worker while the host timer runs", async () => {
  expect(typeof document).toBe("undefined");
  const data = new Uint8Array(16 * 1024 * 1024 + 19).fill(0x71);
  const expected = await sha256Hex(data);
  const host = observeNativeWorkers();
  let ticks = 0;
  const timer = setInterval(() => ticks++, 4);
  const progress: number[] = [];
  try {
    expect(
      await verifyBlob(new Blob([data]), expected.toUpperCase(), {
        onProgress: (done, total) => {
          expect(total).toBe(data.length);
          progress.push(done);
        },
      }),
    ).toBe(true);
    expect(host.threads).toHaveLength(1);
    expect(host.threads[0]).toBeGreaterThan(0);
    expect(host.replies).toEqual(["progress", "progress", "progress", "done"]);
    expect(progress).toEqual([8 * 1024 * 1024, 16 * 1024 * 1024, data.length]);
    expect(ticks).toBeGreaterThan(0);
  } finally {
    clearInterval(timer);
    await host.dispose();
  }
});

test("native baseline gunzips and replays sectors in a real Bun worker", async () => {
  const blockSize = 512;
  const packed = packDiskOverlay(
    [
      { index: 1, data: new Uint8Array(blockSize).fill(0x31) },
      { index: 3, data: new Uint8Array(blockSize).fill(0x72) },
    ],
    blockSize,
  );
  const overlay = new Blob([Bun.gzipSync(packed)]);
  const target = new Uint8Array(new SharedArrayBuffer(blockSize * 5));
  const host = observeNativeWorkers();
  const progress: number[] = [];
  try {
    await applyLinuxStateBaseline(target, overlay, blockSize, (written) => progress.push(written));
    expect(host.threads).toHaveLength(1);
    expect(host.threads[0]).toBeGreaterThan(0);
    expect(host.replies).toContain("progress");
    expect(host.replies.at(-1)).toBe("done");
    expect(progress.at(-1)).toBe(2 * blockSize);
    expect(target.slice(blockSize, 2 * blockSize)).toEqual(new Uint8Array(blockSize).fill(0x31));
    expect(target.slice(3 * blockSize, 4 * blockSize)).toEqual(
      new Uint8Array(blockSize).fill(0x72),
    );
    expect(target.slice(0, blockSize)).toEqual(new Uint8Array(blockSize));
    expect(target.slice(4 * blockSize)).toEqual(new Uint8Array(blockSize));
  } finally {
    await host.dispose();
  }
});

test("baseline worker errors reject and its thread exits", async () => {
  const host = observeNativeWorkers();
  try {
    await expect(
      applyLinuxStateBaseline(
        new Uint8Array(new SharedArrayBuffer(1024)),
        new Blob([Bun.gzipSync(new Uint8Array(8))]),
        512,
      ),
    ).rejects.toThrow();
    expect(host.replies).toEqual(["error"]);
  } finally {
    await host.dispose();
  }
});

test("missing or failed worker hosts never fall back to hashing on the caller", async () => {
  const blob = new Blob(["abc"]);
  await expect(verifyBlob(blob, "unused")).rejects.toThrow("not bound");
  const release = bindWorkerHost({
    createModuleWorker() {
      throw new Error("Worker startup failed");
    },
  });
  try {
    await expect(verifyBlob(blob, "unused")).rejects.toThrow("Worker startup failed");
    await expect(
      applyLinuxStateBaseline(new Uint8Array(new SharedArrayBuffer(1024)), blob, 512),
    ).rejects.toThrow("Worker startup failed");
  } finally {
    release();
  }
});
