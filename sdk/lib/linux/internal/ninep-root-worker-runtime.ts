// Worker-side runtime for the 9P2000.L Linux root server (#2562).
//
// Runs directly next to OPFS ByteTree + MetaStore inside a worker thread,
// transferring 9P2000.L request/reply ArrayBuffers without bouncing through the
// main-thread VFS API. Dependency-injected so headless tests run the exact
// same message loop over in-memory tree/meta stores.

import type { WorkerScope } from "../../../platform/worker-scope.ts";
import type { ByteTree, MetaStore } from "../../../system/files/internal/backends/tree-store.ts";
import { createLinuxRootFs, type LinuxRootFs } from "./linux-root-fs.ts";
import { createNinePRootServer, type NinePRootServer } from "./ninep-root-server.ts";
import type { NinePRootWorkerReply, NinePRootWorkerRequest } from "./ninep-root-protocol.ts";

export interface NinePRootBacking {
  readonly tree: ByteTree;
  readonly meta: MetaStore;
  dispose?(): Promise<void>;
}

export function serveNinePRootWorker(
  scope: WorkerScope<NinePRootWorkerRequest, NinePRootWorkerReply>,
  openBacking: () => Promise<NinePRootBacking>,
): () => void {
  let backing: NinePRootBacking | null = null;
  let rootFs: LinuxRootFs | null = null;
  let server: NinePRootServer | null = null;
  let queue: Promise<void> = Promise.resolve();

  function requireReady(): { fs: LinuxRootFs; srv: NinePRootServer } {
    if (!rootFs || !server) {
      throw new Error("9P root worker is not initialized");
    }
    return { fs: rootFs, srv: server };
  }

  async function process(req: NinePRootWorkerRequest): Promise<void> {
    try {
      switch (req.op) {
        case "init": {
          if (!server) {
            backing = await openBacking();
            rootFs = createLinuxRootFs({
              tree: backing.tree,
              meta: backing.meta,
              rootSubPath: req.rootSubPath,
              cachePolicy: req.cachePolicy,
            });
            await rootFs.init();
            server = createNinePRootServer({
              fs: rootFs,
              maxMsize: req.maxMsize,
            });
          } else if (req.cachePolicy) {
            rootFs?.setCachePolicy(req.cachePolicy);
          }
          const { fs, srv } = requireReady();
          scope.postMessage({
            id: req.id,
            ok: true,
            op: "init",
            msize: srv.msize,
            cachePolicy: fs.getCachePolicy(),
          });
          return;
        }
        case "frame": {
          const { srv } = requireReady();
          const replyBytes = await srv.handle(new Uint8Array(req.data), req.cid ?? 0);
          const buf = replyBytes.buffer;
          scope.postMessage({ id: req.id, ok: true, op: "frame", data: buf }, [buf]);
          return;
        }
        case "setCachePolicy": {
          const { fs } = requireReady();
          fs.setCachePolicy(req.cachePolicy);
          scope.postMessage({ id: req.id, ok: true, op: "setCachePolicy" });
          return;
        }
        case "invalidate": {
          const { fs } = requireReady();
          fs.invalidate(req.path);
          scope.postMessage({ id: req.id, ok: true, op: "invalidate" });
          return;
        }
        case "stats": {
          const { fs, srv } = requireReady();
          scope.postMessage({
            id: req.id,
            ok: true,
            op: "stats",
            server: srv.stats(),
            fs: fs.metrics(),
          });
          return;
        }
        case "dispose": {
          const srv = server;
          const b = backing;
          server = null;
          rootFs = null;
          backing = null;
          if (srv) await srv.dispose();
          if (b?.dispose) await b.dispose();
          scope.postMessage({ id: req.id, ok: true, op: "dispose" });
          return;
        }
      }
    } catch (error) {
      scope.postMessage({
        id: req.id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return scope.onMessage((msg) => {
    queue = queue.then(
      () => process(msg),
      () => process(msg),
    );
  });
}
