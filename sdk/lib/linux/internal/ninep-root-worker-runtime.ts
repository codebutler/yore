// Worker-side runtime for the 9P2000.L Linux root server (#2562).
//
// Runs directly next to OPFS ByteTree + MetaStore inside a worker thread,
// transferring 9P2000.L request/reply ArrayBuffers without bouncing through the
// main-thread VFS API. Supports direct worker-to-worker `MessagePort` channels
// attached via `attachPort` (for separate `cache=none` `/` & `/home` and
// `cache=loose` `/nix/store` mounts) and in-worker lazy `/nix/store` NAR
// materialization. Dependency-injected so headless tests run the exact same
// message loop over in-memory tree/meta stores.

import type { WorkerScope } from "../../../platform/worker-scope.ts";
import type { ByteTree, MetaStore } from "../../../system/files/internal/backends/tree-store.ts";
import { createLinuxRootFs, type LinuxRootCachePolicy, type LinuxRootFs } from "./linux-root-fs.ts";
import { createNinePRootServer, type NinePRootServer } from "./ninep-root-server.ts";
import {
  createNixStoreMaterializer,
  type NixStoreMaterializer,
  type NixStoreMaterializerConfig,
  type NixStoreMaterializerOptions,
} from "./nix-store-materializer.ts";
import type {
  NinePRootPortAttachConfig,
  NinePRootPortReply,
  NinePRootPortRequest,
  NinePRootWorkerReply,
  NinePRootWorkerRequest,
} from "./ninep-root-protocol.ts";

export interface NinePRootBacking {
  readonly tree: ByteTree;
  readonly meta: MetaStore;
  readonly fetchImpl?: typeof fetch;
  readonly decompress?: NixStoreMaterializerOptions["decompress"];
  readonly verifyEd25519?: NixStoreMaterializerOptions["verifyEd25519"];
  dispose?(): Promise<void>;
}

interface AttachedPortEntry {
  readonly cid: number;
  readonly port: MessagePort;
  readonly config: NinePRootPortAttachConfig;
  close(): Promise<void>;
}

function mergeCacheRule(
  policy: LinuxRootCachePolicy,
  prefix: string,
  mode: "loose" | "none",
): LinuxRootCachePolicy {
  const clean = prefix.replace(/\/+$/, "") || "/";
  if (clean === "/") {
    return { defaultMode: mode, rules: policy.rules ? [...policy.rules] : undefined };
  }
  const existing = (policy.rules ?? []).filter(
    (r) => (r.prefix.replace(/\/+$/, "") || "/") !== clean,
  );
  return {
    defaultMode: policy.defaultMode,
    rules: [...existing, { prefix: clean, mode }],
  };
}

export function serveNinePRootWorker(
  scope: WorkerScope<NinePRootWorkerRequest, NinePRootWorkerReply>,
  openBacking: () => Promise<NinePRootBacking>,
): () => void {
  let backing: NinePRootBacking | null = null;
  let rootFs: LinuxRootFs | null = null;
  let server: NinePRootServer | null = null;
  let nixStore: NixStoreMaterializer | null = null;
  let nextPortCid = 10;
  const attachedPorts = new Map<number, AttachedPortEntry>();
  const inFlightFrames = new Set<Promise<void>>();
  let controlQueue: Promise<void> = Promise.resolve();

  function requireReady(): { fs: LinuxRootFs; srv: NinePRootServer } {
    if (!rootFs || !server) {
      throw new Error("9P root worker is not initialized");
    }
    return { fs: rootFs, srv: server };
  }

  function trackFrame(work: Promise<void>): void {
    inFlightFrames.add(work);
    void work.finally(() => {
      inFlightFrames.delete(work);
    });
  }

  function applyNixStoreConfig(config: NixStoreMaterializerConfig | null): void {
    const { fs, srv } = requireReady();
    if (!config) {
      nixStore = null;
      srv.setNixStoreMaterializer(null);
      return;
    }
    nixStore = createNixStoreMaterializer({
      fs,
      config,
      fetchImpl: backing?.fetchImpl,
      decompress: backing?.decompress,
      verifyEd25519: backing?.verifyEd25519,
    });
    srv.setNixStoreMaterializer(nixStore);
  }

  function bindAttachedPort(
    port: MessagePort,
    config: NinePRootPortAttachConfig,
  ): AttachedPortEntry {
    const { fs, srv } = requireReady();
    const cid = config.cid ?? nextPortCid++;
    const readOnly = config.readOnly ?? false;
    const normalizedAname = config.aname.replace(/\/+$/, "") || "/";

    srv.registerConnection(cid, {
      mountTag: config.mountTag,
      anamePrefix: normalizedAname,
      cacheMode: config.cacheMode,
      readOnly,
      autoCreateAttachDir: normalizedAname !== "/",
    });

    // Keep LinuxRootFs's coherence policy aligned with the attached mount.
    fs.setCachePolicy(mergeCacheRule(fs.getCachePolicy(), normalizedAname, config.cacheMode));

    let closed = false;
    const closePort = async (): Promise<void> => {
      if (closed) return;
      closed = true;
      attachedPorts.delete(cid);
      port.onmessage = null;
      port.onmessageerror = null;
      try {
        port.close();
      } catch {
        /* ignore close errors */
      }
      await server?.unregisterConnection(cid).catch(() => undefined);
    };

    const replyOnPort = (msg: NinePRootPortReply, transfer?: Transferable[]): void => {
      if (closed) return;
      try {
        if (transfer && transfer.length > 0) port.postMessage(msg, transfer);
        else port.postMessage(msg);
      } catch {
        /* peer closed */
      }
    };

    port.onmessage = (event: MessageEvent<NinePRootPortRequest>) => {
      const req = event.data;
      const work = (async () => {
        await controlQueue;
        if (closed) return;
        try {
          switch (req.op) {
            case "frame": {
              const { srv: activeSrv } = requireReady();
              const replyBytes = await activeSrv.handle(new Uint8Array(req.data), cid);
              const buf = replyBytes.buffer;
              replyOnPort({ id: req.id, op: "frame", ok: true, data: buf }, [buf]);
              return;
            }
            case "info": {
              const { srv: activeSrv } = requireReady();
              replyOnPort({
                id: req.id,
                op: "info",
                ok: true,
                cid,
                msize: activeSrv.msize,
                mountTag: config.mountTag,
                aname: normalizedAname,
                cacheMode: config.cacheMode,
                readOnly,
              });
              return;
            }
            case "invalidate": {
              const { fs: activeFs } = requireReady();
              activeFs.invalidate(req.path);
              nixStore?.invalidate();
              replyOnPort({ id: req.id, op: "invalidate", ok: true });
              return;
            }
            case "close": {
              replyOnPort({ id: req.id, op: "close", ok: true });
              await closePort();
              return;
            }
          }
        } catch (error) {
          replyOnPort({
            id: req.id,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      })();
      trackFrame(work);
    };
    port.onmessageerror = () => {
      void closePort();
    };
    port.start();

    const entry: AttachedPortEntry = {
      cid,
      port,
      config: { ...config, aname: normalizedAname, readOnly },
      close: closePort,
    };
    attachedPorts.set(cid, entry);
    return entry;
  }

  async function processControl(req: NinePRootWorkerRequest): Promise<void> {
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
          if (req.nixStore !== undefined) {
            applyNixStoreConfig(req.nixStore);
            if (nixStore) await nixStore.ensureStoreDir();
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
        case "attachPort": {
          const entry = bindAttachedPort(req.port, req.config);
          const { srv } = requireReady();
          scope.postMessage({
            id: req.id,
            ok: true,
            op: "attachPort",
            cid: entry.cid,
            msize: srv.msize,
            mountTag: entry.config.mountTag,
            aname: entry.config.aname,
            cacheMode: entry.config.cacheMode,
            readOnly: entry.config.readOnly ?? false,
          });
          return;
        }
        case "configureNixStore": {
          applyNixStoreConfig(req.config);
          if (nixStore) await nixStore.ensureStoreDir();
          scope.postMessage({ id: req.id, ok: true, op: "configureNixStore" });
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
          nixStore?.invalidate();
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
            ...(nixStore ? { nixStore: nixStore.metrics() } : {}),
          });
          return;
        }
        case "dispose": {
          if (inFlightFrames.size > 0) {
            await Promise.allSettled(inFlightFrames);
          }
          for (const entry of Array.from(attachedPorts.values())) {
            await entry.close();
          }
          attachedPorts.clear();
          const srv = server;
          const b = backing;
          server = null;
          rootFs = null;
          nixStore = null;
          backing = null;
          if (srv) await srv.dispose();
          if (b?.dispose) await b.dispose();
          scope.postMessage({ id: req.id, ok: true, op: "dispose" });
          return;
        }
        case "frame":
          // Handled concurrently outside controlQueue below.
          return;
      }
    } catch (error) {
      scope.postMessage({
        id: req.id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async function processFrame(
    req: Extract<NinePRootWorkerRequest, { op: "frame" }>,
  ): Promise<void> {
    await controlQueue;
    try {
      const { srv } = requireReady();
      const replyBytes = await srv.handle(new Uint8Array(req.data), req.cid ?? 0);
      const buf = replyBytes.buffer;
      scope.postMessage({ id: req.id, ok: true, op: "frame", data: buf }, [buf]);
    } catch (error) {
      scope.postMessage({
        id: req.id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return scope.onMessage((msg) => {
    if (msg.op === "frame") {
      trackFrame(processFrame(msg));
      return;
    }
    controlQueue = controlQueue.then(
      () => processControl(msg),
      () => processControl(msg),
    );
  });
}
