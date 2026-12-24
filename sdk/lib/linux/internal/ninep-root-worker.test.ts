import { describe, expect, test } from "bun:test";
import type { ModuleWorker } from "../../../platform/make-worker.ts";
import type { WorkerScope } from "../../../platform/worker-scope.ts";
import {
  createMemoryByteTree,
  createMemoryMetaStore,
} from "../../../system/files/internal/backends/memory-tree-store.ts";
import { createNinePRootClient } from "./ninep-root-client.ts";
import { serveNinePRootWorker } from "./ninep-root-worker-runtime.ts";
import type { NinePRootWorkerReply, NinePRootWorkerRequest } from "./ninep-root-protocol.ts";
import {
  P9,
  P9_DOTL_O,
  P9_DOTL_VERSION,
  P9_NOFID,
  decodeP9,
  encodeP9,
  type Rread,
} from "./ninep-protocol.ts";

function createInProcessWorkerBridge(openBacking: Parameters<typeof serveNinePRootWorker>[1]): {
  worker: ModuleWorker;
  crash: (message: string) => void;
} {
  const listeners = new Set<(msg: NinePRootWorkerRequest) => void>();
  let terminated = false;

  const worker = {
    onmessage: null as ((event: MessageEvent<NinePRootWorkerReply>) => void) | null,
    onerror: null as ((event: ErrorEvent) => void) | null,
    postMessage(message: NinePRootWorkerRequest) {
      if (terminated) return;
      queueMicrotask(() => {
        if (terminated) return;
        for (const fn of listeners) fn(message);
      });
    },
    terminate() {
      terminated = true;
      listeners.clear();
    },
  } as unknown as ModuleWorker;

  const scope: WorkerScope<NinePRootWorkerRequest, NinePRootWorkerReply> = {
    postMessage(message) {
      if (terminated) return;
      queueMicrotask(() => {
        if (terminated) return;
        worker.onmessage?.({ data: message } as MessageEvent<NinePRootWorkerReply>);
      });
    },
    onMessage(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };

  serveNinePRootWorker(scope, openBacking);

  return {
    worker,
    crash(message: string) {
      worker.onerror?.({ message } as ErrorEvent);
    },
  };
}

describe("9P root worker client & runtime", () => {
  test("serves 9P2000.L frames, cache policy changes, invalidation, and metrics over worker protocol", async () => {
    const tree = createMemoryByteTree();
    const meta = createMemoryMetaStore();
    const { worker } = createInProcessWorkerBridge(() => Promise.resolve({ tree, meta }));

    const client = createNinePRootClient({
      cachePolicy: { defaultMode: "loose" },
      createWorker: () => worker,
    });

    const init = await client.init();
    expect(init.cachePolicy.defaultMode).toBe("loose");

    const ver = decodeP9(
      await client.handle(
        encodeP9({ type: P9.Tversion, tag: 1, msize: 262144, version: P9_DOTL_VERSION }),
      ),
    );
    expect(ver.type).toBe(P9.Rversion);

    const att = decodeP9(
      await client.handle(
        encodeP9({
          type: P9.Tattach,
          tag: 2,
          fid: 0,
          afid: P9_NOFID,
          uname: "root",
          aname: "/",
          n_uname: 0,
        }),
      ),
    );
    expect(att.type).toBe(P9.Rattach);

    // Create + write + read a file across the worker boundary
    await client.handle(encodeP9({ type: P9.Twalk, tag: 3, fid: 0, newfid: 1, wnames: [] }));
    await client.handle(
      encodeP9({
        type: P9.Tlcreate,
        tag: 4,
        fid: 1,
        name: "hello.txt",
        flags: P9_DOTL_O.RDWR | P9_DOTL_O.CREAT,
        mode: 0o644,
        gid: 0,
      }),
    );
    const enc = new TextEncoder();
    const dec = new TextDecoder();
    await client.handle(
      encodeP9({ type: P9.Twrite, tag: 5, fid: 1, offset: 0, data: enc.encode("worker-9p") }),
    );
    const rd = decodeP9(
      await client.handle(encodeP9({ type: P9.Tread, tag: 6, fid: 1, offset: 0, count: 64 })),
    ) as Rread;
    expect(dec.decode(rd.data)).toBe("worker-9p");
    await client.handle(encodeP9({ type: P9.Tclunk, tag: 7, fid: 1 }));

    // Switch cache policy and invalidate
    await client.setCachePolicy({ defaultMode: "none" });
    await client.invalidate("/hello.txt");

    const stats = await client.stats();
    expect(stats.server.requests).toBe(7);
    expect(stats.server.errors).toBe(0);
    expect(stats.server.bytesWritten).toBe(9);
    expect(stats.server.bytesRead).toBe(9);

    await client.dispose();
  });

  test("a dispose lets the frames before it finish and refuses those after it", async () => {
    const tree = createMemoryByteTree();
    const meta = createMemoryMetaStore();
    const { worker } = createInProcessWorkerBridge(() => Promise.resolve({ tree, meta }));
    const client = createNinePRootClient({ createWorker: () => worker });
    await client.init();
    const version = (tag: number) =>
      client.handle(encodeP9({ type: P9.Tversion, tag, msize: 262144, version: P9_DOTL_VERSION }));

    const before = [version(1), version(2), version(3)];
    const disposing = client.dispose();
    const after = version(4).catch((error: unknown) => error);

    for (const reply of await Promise.all(before)) expect(decodeP9(reply).type).toBe(P9.Rversion);
    expect(await after).toBeInstanceOf(Error);
    await disposing;
  });

  test("a purge that still waits does not wait for the frames after it", async () => {
    const opening = Promise.withResolvers<undefined>();
    const { worker } = createInProcessWorkerBridge(async () => {
      await opening.promise;
      return { tree: createMemoryByteTree(), meta: createMemoryMetaStore() };
    });
    const client = createNinePRootClient({ createWorker: () => worker });
    const starting = client.init();
    const purging = client.purge({ subPath: "/debian", deleteRoot: true });
    const after = client.handle(
      encodeP9({ type: P9.Tversion, tag: 1, msize: 262144, version: P9_DOTL_VERSION }),
    );
    // All three are there before the first is through.
    await Bun.sleep(1);
    opening.resolve(undefined);
    await starting;
    await purging;
    expect(decodeP9(await after).type).toBe(P9.Rversion);
    await client.dispose();
  });

  test("rejects in-flight calls cleanly if the worker crashes", async () => {
    let release!: () => void;
    const stall = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { worker, crash } = createInProcessWorkerBridge(async () => {
      await stall;
      return { tree: createMemoryByteTree(), meta: createMemoryMetaStore() };
    });

    const client = createNinePRootClient({ createWorker: () => worker });
    const pending = client.init();
    crash("simulated worker OOM");
    const err = await pending.then(
      () => null,
      (error: unknown) => error,
    );
    expect(String(err)).toMatch(/simulated worker OOM/);
    release();
    await client.dispose();
  });
});
