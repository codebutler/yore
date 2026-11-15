import { expect, test } from "bun:test";
import { bindWorkerHost, workerHost } from "../../sdk/platform/worker-host.ts";
import { nativeWorkerHost } from "../../sdk/platform/native/worker-host.ts";
import { sha256Hex, verifyBlob } from "../../sdk/system/packages/internal/verify.ts";
import { applyLinuxStateBaseline } from "../../sdk/lib/linux/internal/state-baseline.ts";
import { packDiskOverlay } from "../../sdk/lib/emulator/disk-overlay.ts";

/** Observe real worker replies, so a correct result from an in-thread fallback
 * cannot pass these tests. Use the exact factory bound by startNativeDesktop. */
function observeNativeWorkers() {
  const trace = (...values: unknown[]) => {
    if (Bun.env.YORE_WORKER_TEST_TRACE) console.error(performance.now(), ...values);
  };
  const threads: number[] = [];
  const replies: string[] = [];
  const closed: Promise<void>[] = [];
  const closedThreads: number[] = [];
  const release = bindWorkerHost({
    createModuleWorker(url) {
      const worker = nativeWorkerHost.createModuleWorker(url);
      if (!("threadId" in worker) || typeof worker.threadId !== "number")
        throw new Error("Native worker has no Bun thread id");
      const threadId = worker.threadId;
      threads.push(threadId);
      trace("spawn", threadId);
      worker.addEventListener("message", (event: MessageEvent<unknown>) => {
        const data = event.data;
        if (
          data === null ||
          typeof data !== "object" ||
          !("type" in data) ||
          typeof data.type !== "string"
        )
          throw new TypeError("Native worker reply has no message type");
        trace("reply", threadId, data.type);
        replies.push(data.type);
      });
      closed.push(
        new Promise<void>((resolve) => {
          worker.addEventListener("close", () => {
            closedThreads.push(threadId);
            trace("close", threadId);
            resolve();
          });
        }),
      );
      return worker;
    },
  });
  return {
    threads,
    closedThreads,
    replies,
    release,
    async dispose() {
      trace("release");
      await release();
      await Promise.all(closed);
      trace("released");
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

test("releasing a native host cancels an in-flight hash and awaits thread exit before rebinding", async () => {
  const host = observeNativeWorkers();
  const oldScope = workerHost();
  const chunk = new Uint8Array(1024 * 1024).fill(0x71);
  const blob = new Blob(Array.from({ length: 64 }, () => chunk));
  let started!: () => void;
  const progress = new Promise<void>((resolve) => {
    started = resolve;
  });
  const pending = verifyBlob(blob, "unused", {
    onProgress: () => {
      started();
    },
  });
  const outcome = pending.then(
    () => null,
    (error: unknown) => error,
  );
  try {
    // First progress proves the real SHA-256 worker is already processing data.
    await progress;
    const closing = host.release();
    expect(host.release()).toBe(closing);
    expect(() => bindWorkerHost(nativeWorkerHost)).toThrow("already bound");
    expect(() => oldScope.createModuleWorker(new URL("./unused.ts", import.meta.url))).toThrow(
      "released",
    );
    await closing;
    expect(host.closedThreads).toEqual(host.threads);
    expect(host.replies).not.toContain("done");
    expect(await outcome).toMatchObject({ message: "Desktop worker terminated" });
    expect(() => workerHost()).toThrow("not bound");
    const releaseNext = bindWorkerHost(nativeWorkerHost);
    try {
      // Disposing the retired host again cannot cancel the new session's work.
      const next = verifyBlob(
        new Blob(["abc"]),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      );
      await host.release();
      expect(await next).toBe(true);
    } finally {
      await releaseNext();
    }
  } finally {
    await host.dispose();
  }
});

test("releasing a native host rejects pending baseline expansion and closes its worker", async () => {
  const host = observeNativeWorkers();
  const blockSize = 512;
  const overlay = new Blob([
    Bun.gzipSync(
      packDiskOverlay([{ index: 1, data: new Uint8Array(blockSize).fill(0x31) }], blockSize),
    ),
  ]);
  try {
    const pending = applyLinuxStateBaseline(
      new Uint8Array(new SharedArrayBuffer(blockSize * 2)),
      overlay,
      blockSize,
    );
    const outcome = pending.then(
      () => null,
      (error: unknown) => error,
    );
    await host.release();
    expect(host.closedThreads).toEqual(host.threads);
    expect(await outcome).toMatchObject({ message: "Desktop worker terminated" });
  } finally {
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
    {
      expect(
        applyLinuxStateBaseline(
          new Uint8Array(new SharedArrayBuffer(1024)),
          new Blob([Bun.gzipSync(new Uint8Array(8))]),
          512,
        ),
      ).rejects.toThrow();
      await Promise.resolve();
    }
    expect(host.replies).toEqual(["error"]);
  } finally {
    await host.dispose();
  }
});

test("missing or failed worker hosts never fall back to hashing on the caller", async () => {
  const blob = new Blob(["abc"]);
  {
    expect(verifyBlob(blob, "unused")).rejects.toThrow("not bound");
    await Promise.resolve();
  }
  const release = bindWorkerHost({
    createModuleWorker() {
      throw new Error("Worker startup failed");
    },
  });
  try {
    {
      expect(verifyBlob(blob, "unused")).rejects.toThrow("Worker startup failed");
      await Promise.resolve();
    }
    {
      expect(
        applyLinuxStateBaseline(new Uint8Array(new SharedArrayBuffer(1024)), blob, 512),
      ).rejects.toThrow("Worker startup failed");
      await Promise.resolve();
    }
  } finally {
    await release();
  }
});
